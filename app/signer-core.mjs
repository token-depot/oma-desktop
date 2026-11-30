import {D_STABLECOINS_PROFILE,signDStablecoin} from './d-stablecoins-request.mjs';
import {kcc20RelayFeeFloor} from './engine/kcc20-relay-fee.mjs';
import {offerWhitelist} from './offer-policy.mjs';
import {OFFER_PROFILE,offerSignatureScript} from './offer-request.mjs';
import {inspectAppRequest,verifyAppResult,resultMessage,exact} from './app-request.mjs';
import {KCC20_DEPLOY_PROFILE} from './kcc20-deploy-request.mjs';
import {KCC20_ISSUE_PROFILE} from './kcc20-issue-request.mjs';
import {KCC20_BURN_PROFILE} from './kcc20-burn-request.mjs';
import {KCC20_OWNERSHIP_PROFILE} from './kcc20-ownership-request.mjs';
import {PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY,PROGRAMMABLE_KAS_PROFILE,PROGRAMMABLE_KAS_WITNESS_PLACEHOLDER,
 programmableKasHasAllowedDestination,programmableKasHasRoleTimedRelease,
 programmableKasWitness} from './programmable-kas-request.mjs';
import {makeKrcScript} from './engine/krc-script.mjs';
import {deriveSelfCustody} from './engine/key-derivation.mjs';
import engine from './engine/send-engine.mjs';
import {walletWhitelistGateForSend} from './engine/oma-core.mjs';
import {makeReview,transactionDigest,validateCommitEntry,makeKcc20UnsignedReview,
  makeKcc20OpenMakerReview,makeKcc20OpenSpendReview,canonical} from './transaction-review.mjs';
import {buildKcc20TransferWitness,buildKcc20MintWitness,buildKcc20BurnWitness,
  buildKcc20RotateOwnerWitness,buildKcc20OpenAuthorityWitness,
  buildKcc20OpenPolicyWitness} from './kcc20-program.mjs';

export function cleanEnvelope(outer){
  if(!outer||Object.getPrototypeOf(outer)!==Object.prototype)throw Error('Invalid encrypted keyfile.');
  const allowed=['kind','v','created_at','wallet_id','wallet_type','network','cipher','ciphertext','custody_model'];
  if(Object.keys(outer).some(key=>!allowed.includes(key)))throw Error('Keyfile contains unsupported fields.');
  if((outer.kind!==undefined&&outer.kind!=='td-wallet-keyfile')||(outer.v!==undefined&&outer.v!==1)||(outer.cipher!==undefined&&outer.cipher!=='xchacha20poly1305-pw')||
    typeof outer.ciphertext!=='string'||!outer.ciphertext||outer.ciphertext.length>262144)throw Error('Unsupported encrypted keyfile format.');
  if(outer.wallet_type==='compliance'||outer.custody_model)throw Error('This keyfile requires the existing compliance/custody workflow.');
  for(const field of ['wallet_id','wallet_type','network'])if(outer[field]!==undefined&&(typeof outer[field]!=='string'||outer[field].length>160))throw Error('Invalid keyfile metadata.');
  if(outer.created_at!==undefined&&(typeof outer.created_at!=='string'||outer.created_at.length>64))throw Error('Invalid keyfile date.');
  if(outer.wallet_type!==undefined&&outer.wallet_type!=='standard')throw Error('Only existing self-custody keyfiles are supported.');
  return structuredClone(outer);
}

// Worker-local Final KCC20 signature qualifier. No approval, journal or submit
// path calls this yet. The caller must supply a fresh public recheck twice:
// before review and again after native approval in a later budget.
export async function signKcc20Prepared(k,artifactBytes,privateKey,intent,build,recheck){
  const fail=()=>{throw Error('Invalid Final KCC20 signed transfer.');};
  if(!k||!(artifactBytes instanceof Uint8Array)||!privateKey||!intent||!build||
    recheck?.ok!==true||recheck.stage!=='kcc20_recheck'||
    typeof recheck.unsignedTransaction!=='string'||recheck.unsignedTransaction!==build.unsignedTransaction)fail();
  const expected=await makeKcc20UnsignedReview(k,artifactBytes,intent,build,recheck.unsignedTransaction);
  if(canonical(recheck.review)!==canonical(expected)||expected.hashes.length!==1)fail();
  let publicKey,xonly,tx;
  try{
    publicKey=privateKey.toPublicKey();xonly=publicKey.toXOnlyPublicKey();
    if(xonly.toString().toLowerCase()!==build.sourceProof.holder.ownerHex||
      publicKey.toString().toLowerCase()!==build.sourceProof.publicKey.toLowerCase())fail();
    const safe=JSON.parse(recheck.unsignedTransaction),assetId=build.sourceProof.assetCovenantId;
    const fundingCount=Array.isArray(build.fundingProofs)?build.fundingProofs.length:1;
    if(safe.inputs?.length!==fundingCount+1||safe.outputs?.length!==build.tokenOutputs.length+1||
      safe.inputs.some(input=>input.utxo?.covenantId!==null))fail();
    safe.inputs[0].utxo.covenantId=assetId;
    tx=k.Transaction.deserializeFromSafeJSON(JSON.stringify(safe));
    const inputs=tx.inputs;
    try{
      const reference=inputs[0].utxo,entry=reference?.entry;
      try{if(String(entry?.covenantId)!==assetId)fail();}
      finally{entry?.free?.();reference?.free?.();}
    }finally{inputs.forEach(input=>input.free());}
    const fill=(index,signature)=>{const current=tx.inputs;try{current[index].signatureScript=signature;tx.inputs=current;}
      finally{current.forEach(input=>input.free());}};
    const witnessPlan=signatureScript=>({assetCovenantId:assetId,tokenInputs:[build.tokenInput],
      tokenOutputs:build.tokenOutputs,signatureScript});
    const dummy=await buildKcc20TransferWitness(k,artifactBytes,witnessPlan('41'+'00'.repeat(64)+'01'));
    if(dummy.computeBudget!==build.computeBudget)fail();
    fill(0,dummy.signatureScript);
    const ownerSignature=String(k.createInputSignature(tx,0,privateKey,k.SighashType.All));
    if(!/^41[0-9a-f]{128}01$/.test(ownerSignature))fail();
    const witness=await buildKcc20TransferWitness(k,artifactBytes,witnessPlan(ownerSignature));
    fill(0,witness.signatureScript);
    for(let index=1;index<=fundingCount;index++){
      const fundingSignature=String(k.createInputSignature(tx,index,privateKey,k.SighashType.All));
      if(!/^41[0-9a-f]{128}01$/.test(fundingSignature))fail();
      fill(index,fundingSignature);
    }
    const networkId=intent.network==='mainnet'?'mainnet':'testnet-10';
    if(!k.updateTransactionMass(networkId,tx,1))fail();
    tx.finalize();
    const mass=k.calculateTransactionMass(networkId,tx,1),minimumFee=k.calculateTransactionFee(networkId,tx,1);
    const fee=BigInt(expected.plannedFeeSompi);
    if(mass<=0n||mass>BigInt(build.mass)||minimumFee===undefined||fee<minimumFee||
      (Array.isArray(build.fundingProofs)&&fee<mass*100n))fail();
    const signedTransaction=tx.serializeToSafeJSON(),signed=JSON.parse(signedTransaction);
    // Safe JSON drops the covenant ID during public assembly but retains it
    // after rehydration. Keep it in the signed bytes and normalize a copy only
    // for the already-approved unsigned-meaning digest.
    const compared=structuredClone(signed);
    if(signed.id!==safe.id||BigInt(signed.storageMass)!==mass||
      signed.inputs?.length!==fundingCount+1||signed.outputs?.length!==safe.outputs.length||
      signed.inputs[0].utxo?.covenantId!==assetId||
      signed.inputs.slice(1).some(input=>input.utxo?.covenantId!==null||!/^41[0-9a-f]{128}01$/.test(input.signatureScript)))fail();
    compared.inputs[0].utxo.covenantId=null;
    if(await transactionDigest(compared)!==expected.hashes[0])fail();
    return {signedTransaction,transactionId:signed.id,signedMass:mass.toString(),
      feeSompi:fee.toString(),minimumFeeSompi:minimumFee.toString(),reviewHash:expected.reviewHash};
  }finally{tx?.free();xonly?.free();publicKey?.free();}
}

// Worker-local Final KCC20 maker-lock signer. No wallet dispatch or submit path
// calls this yet; the future caller must prove live holder and funding twice.
export async function signKcc20OpenMakerPrepared(k,artifactBytes,privateKey,intent,build,recheck){
  const fail=()=>{throw Error('Invalid Final KCC20 Open maker-lock signature.');};
  if(!k||!(artifactBytes instanceof Uint8Array)||!privateKey||!intent||!build||
    recheck?.ok!==true||recheck.stage!=='kcc20_open_maker_recheck'||
    recheck.unsignedTransaction!==build.unsignedTransaction)fail();
  const expected=await makeKcc20OpenMakerReview(k,artifactBytes,intent,build,recheck.unsignedTransaction);
  if(canonical(recheck.review)!==canonical(expected)||expected.hashes.length!==1)fail();
  let publicKey,xonly,tx;
  try{
    publicKey=privateKey.toPublicKey();xonly=publicKey.toXOnlyPublicKey();
    if(xonly.toString().toLowerCase()!==build.sourceProof.holder.ownerHex||
      publicKey.toString().toLowerCase()!==build.sourceProof.publicKey.toLowerCase())fail();
    const safe=JSON.parse(recheck.unsignedTransaction),assetId=build.sourceProof.assetCovenantId;
    const fundingCount=build.fundingProofs.length;
    if(safe.inputs?.length!==fundingCount+1||safe.outputs?.length!==(build.tokenChangeRaw?4:3)||
      safe.inputs.some(input=>input.utxo?.covenantId!==null))fail();
    safe.inputs[0].utxo.covenantId=assetId;
    tx=k.Transaction.deserializeFromSafeJSON(JSON.stringify(safe));
    const fill=(index,signature)=>{const current=tx.inputs;try{current[index].signatureScript=signature;tx.inputs=current;}
      finally{current.forEach(input=>input.free());}};
    const holder=build.sourceProof.holder;
    const tokenInput={amountRaw:holder.amountRaw,ownerHex:holder.ownerHex,
      extensionCommitmentHex:holder.extensionCommitmentHex,
      scriptPublicKey:holder.scriptPublicKey,covenantId:assetId};
    const tokenOutput={amountRaw:build.amountRaw,ownerHex:build.authorityOwnerHex,
      ownerScheme:3,extensionCommitmentHex:holder.extensionCommitmentHex,
      scriptPublicKey:build.lockedHolderScriptPublicKey,covenantId:assetId,authorizingInput:0};
    const witnessPlan=signatureScript=>({assetCovenantId:assetId,tokenInputs:[tokenInput],
      tokenOutputs:[tokenOutput,...(build.tokenChangeRaw?[{amountRaw:build.tokenChangeRaw,
        ownerHex:holder.ownerHex,extensionCommitmentHex:holder.extensionCommitmentHex,
        scriptPublicKey:build.tokenChangeScriptPublicKey,covenantId:assetId,authorizingInput:0}]:[])],
      signatureScript});
    const dummy=await buildKcc20TransferWitness(k,artifactBytes,witnessPlan('41'+'00'.repeat(64)+'01'));
    if(dummy.computeBudget!==build.computeBudget)fail();
    fill(0,dummy.signatureScript);
    const ownerSignature=String(k.createInputSignature(tx,0,privateKey,k.SighashType.All));
    if(!/^41[0-9a-f]{128}01$/.test(ownerSignature))fail();
    const witness=await buildKcc20TransferWitness(k,artifactBytes,witnessPlan(ownerSignature));
    fill(0,witness.signatureScript);
    for(let index=1;index<=fundingCount;index++){
      const signature=String(k.createInputSignature(tx,index,privateKey,k.SighashType.All));
      if(!/^41[0-9a-f]{128}01$/.test(signature))fail();
      fill(index,signature);
    }
    if(!k.updateTransactionMass(build.networkId,tx,1))fail();
    tx.finalize();
    const mass=k.calculateTransactionMass(build.networkId,tx,1);
    const minimumFee=k.calculateTransactionFee(build.networkId,tx,1);
    const fee=BigInt(expected.plannedFeeSompi);
    if(mass<=0n||mass>BigInt(build.mass)||minimumFee===undefined||fee<minimumFee||
      fundingCount>1&&fee<mass*100n)fail();
    const signedTransaction=tx.serializeToSafeJSON(),signed=JSON.parse(signedTransaction);
    if(signed.id!==safe.id||BigInt(signed.storageMass)!==mass||
      signed.inputs?.length!==fundingCount+1||signed.outputs?.length!==safe.outputs.length||
      signed.inputs[0].utxo?.covenantId!==assetId||
      signed.inputs[0].signatureScript!==witness.signatureScript||
      signed.inputs.slice(1).some(input=>input.utxo?.covenantId!==null||
        !/^41[0-9a-f]{128}01$/.test(input.signatureScript))||
      canonical(signed.outputs)!==canonical(safe.outputs))fail();
    const compared=structuredClone(signed);compared.inputs[0].utxo.covenantId=null;
    if(await transactionDigest(compared)!==expected.hashes[0])fail();
    return {signedTransaction,transactionId:signed.id,signedMass:mass.toString(),
      feeSompi:fee.toString(),minimumFeeSompi:minimumFee.toString(),reviewHash:expected.reviewHash};
  }finally{tx?.free();xonly?.free();publicKey?.free();}
}

// Dormant worker-local claim/refund qualifier. A later runtime must prove the
// maker lock accepted and all inputs remain live before and after approval.
export async function signKcc20OpenSpendPrepared(k,artifactBytes,privateKey,intent,build,recheck){
  const fail=()=>{throw Error('Invalid Final KCC20 Open signed spend.');};
  const branch=build?.stage==='kcc20_open_claim_public_build'?'claim':
    build?.stage==='kcc20_open_refund_public_build'?'refund':null;
  if(!k||!(artifactBytes instanceof Uint8Array)||!privateKey||!intent||!build||!branch||
    recheck?.ok!==true||recheck.stage!==`kcc20_open_${branch}_recheck`||
    recheck.unsignedTransaction!==build.unsignedTransaction)fail();
  const expected=await makeKcc20OpenSpendReview(k,artifactBytes,intent,build,recheck.unsignedTransaction);
  if(canonical(recheck.review)!==canonical(expected)||expected.hashes.length!==1)fail();
  let publicKey,address,tx;
  try{
    publicKey=privateKey.toPublicKey();address=publicKey.toAddress(build.networkId);
    if(address.toString()!==intent.address)fail();
    const safe=JSON.parse(recheck.unsignedTransaction),assetId=build.assetCovenantId;
    const count=branch==='claim'?build.plan.fundings.length+2:2;
    if(safe.inputs?.length!==count||safe.outputs?.length!==(branch==='claim'?4:2)||
      safe.inputs.some(input=>input.utxo?.covenantId!==null||input.signatureScript!==''))fail();
    safe.inputs[0].utxo.covenantId=assetId;
    tx=k.Transaction.deserializeFromSafeJSON(JSON.stringify(safe));
    const fill=(index,script)=>{const inputs=tx.inputs;try{inputs[index].signatureScript=script;tx.inputs=inputs;}
      finally{inputs.forEach(input=>input.free());}};
    const holderWitness=await buildKcc20OpenAuthorityWitness(k,artifactBytes,{
      assetCovenantId:assetId,amountRaw:build.amountRaw,
      extensionCommitmentHex:build.plan.extensionCommitmentHex,
      authorityOwnerHex:build.authorityOwnerHex,
      lockedHolderScriptPublicKey:build.lockedHolderScriptPublicKey,
      recipientOwnerHex:build.recipientOwnerHex,
      recipientHolderScriptPublicKey:build.recipientHolderScriptPublicKey});
    if(holderWitness.computeBudget!==build.tokenComputeBudget||build.authorityComputeBudget!==10)fail();
    fill(0,holderWitness.signatureScript);
    let authorityWitness;
    if(branch==='claim'){
      authorityWitness=buildKcc20OpenPolicyWitness(k,{redeemScriptHex:build.policyRedeemScriptHex,
        branch,recipientHolderScriptPublicKey:build.recipientHolderScriptPublicKey});
      fill(1,authorityWitness);
      for(let index=2;index<count;index++){
        const signature=String(k.createInputSignature(tx,index,privateKey,k.SighashType.All));
        if(!/^41[0-9a-f]{128}01$/.test(signature))fail();
        fill(index,signature);
      }
    }else{
      const signature=String(k.createInputSignature(tx,1,privateKey,k.SighashType.All));
      if(!/^41[0-9a-f]{128}01$/.test(signature))fail();
      authorityWitness=buildKcc20OpenPolicyWitness(k,{redeemScriptHex:build.policyRedeemScriptHex,
        branch,signatureScript:signature});
      fill(1,authorityWitness);
    }
    if(!k.updateTransactionMass(build.networkId,tx,1))fail();
    tx.finalize();
    const mass=k.calculateTransactionMass(build.networkId,tx,1);
    const minimumFee=k.calculateTransactionFee(build.networkId,tx,1);
    const fee=BigInt(expected.plannedFeeSompi);
    if(mass<=0n||mass>BigInt(build.mass)||minimumFee===undefined||fee<minimumFee||
      branch==='claim'&&build.plan.fundings.length>1&&fee<mass*100n||
      branch==='refund'&&fee<kcc20RelayFeeFloor(tx).feeSompi)fail();
    const signedTransaction=tx.serializeToSafeJSON(),signed=JSON.parse(signedTransaction);
    if(signed.id!==safe.id||BigInt(signed.storageMass)!==mass||
      signed.inputs?.length!==count||signed.outputs?.length!==safe.outputs.length||
      signed.inputs[0].utxo?.covenantId!==assetId||
      signed.inputs[0].signatureScript!==holderWitness.signatureScript||
      signed.inputs[1].utxo?.covenantId!==null||
      signed.inputs[1].signatureScript!==authorityWitness||
      branch==='claim'&&signed.inputs.slice(2).some(input=>input.utxo?.covenantId!==null||
        !/^41[0-9a-f]{128}01$/.test(input.signatureScript))||
      canonical(signed.outputs)!==canonical(safe.outputs))fail();
    const compared=structuredClone(signed);compared.inputs[0].utxo.covenantId=null;
    if(await transactionDigest(compared)!==expected.hashes[0])fail();
    return {signedTransaction,transactionId:signed.id,signedMass:mass.toString(),
      feeSompi:fee.toString(),minimumFeeSompi:minimumFee.toString(),reviewHash:expected.reviewHash};
  }finally{tx?.free();address?.free();publicKey?.free();}
}
export function createSigner(k,{publicStage,approve,approveApp,artifactBytes=null,now=()=>Date.now()}={}){
  let keyring=null,identity=null,busy=false,unlockedAt=0,session=0;
  function lock(){session++;try{keyring?.priv0.free();}catch{}keyring=null;identity=null;unlockedAt=0;}
  function requireUnlocked(){if(!keyring||now()-unlockedAt>15*60*1000){lock();throw Error('Wallet is locked.');}return keyring;}
  async function unlock({envelope,passphrase,expectedAddress=null,expectedNetwork=null}){
    if(busy)throw Error('A wallet operation is already running.');lock();
    const outer=cleanEnvelope(envelope);
    if(typeof passphrase!=='string'||!passphrase.trim()||passphrase.length>4096)throw Error('Enter the keyfile passphrase.');
    let inner;
    try{inner=JSON.parse(k.decryptXChaCha20Poly1305(outer.ciphertext,passphrase));}
    catch{throw Error('Keyfile could not be unlocked. Check the passphrase and file.');}
    if(inner.wallet_type!=='standard'||inner.custody_model||inner.auth_secret)throw Error('This keyfile requires the existing custody workflow.');
    const network=inner.network==='mainnet'?'mainnet':['testnet','testnet-10','tn10'].includes(inner.network)?'testnet':null;
    if(!network||typeof inner.wallet_id!=='string'||!inner.wallet_id||inner.wallet_id.length>160||['wallet_id','wallet_type','network'].some(field=>outer[field]!==undefined&&inner[field]!==outer[field]))
      throw Error('Encrypted keyfile identity does not match its metadata.');
    let derived;
    try{derived=deriveSelfCustody(inner,passphrase,k);}catch{throw Error('Keyfile recovery data or derivation is invalid.');}
    if((expectedAddress&&derived.address0!==expectedAddress)||(expectedNetwork&&network!==expectedNetwork)){
      derived.priv0.free();throw Error('Keyfile does not match the selected wallet and network.');
    }
    keyring=derived;unlockedAt=now();
    const pub=derived.priv0.toPublicKey();
    identity={sourceWalletId:inner.wallet_id,network,address:derived.address0,publicKey:pub.toString()};pub.free();
    inner=null;passphrase='';return {...identity};
  }
  async function send(intent){
    requireUnlocked();if(busy)throw Error('A wallet operation is already running.');
    if(!intent||intent.address!==identity.address||intent.network!==identity.network)throw Error('Selected wallet differs from the unlocked keyfile.');
    if(typeof intent.id!=='string'||!/^OP_[0-9a-f-]{36}$/.test(intent.id)||typeof intent.walletId!=='string')throw Error('Invalid local operation.');
    if(!k.Address.validate(intent.to)||!intent.to.startsWith(intent.network==='mainnet'?'kaspa:':'kaspatest:'))throw Error('Invalid recipient network/address.');
    const gate=()=>{
      requireUnlocked();
      const result=walletWhitelistGateForSend({active:{network:intent.network,whitelist:intent.whitelist},to:intent.to,nowMs:now()});
      if(!result.ok)throw Error(result.error);
    };
    gate();busy=true;const currentSession=session,approved=new Set();let commitAddress='',commitTransactions=[];
    const ensureCurrent=()=>{if(session!==currentSession)throw Error('Wallet session changed.');gate();};
    try{
      return await engine.sendSingleTransfer({token:intent.token,to:intent.to,amountRaw:intent.amount,useMax:intent.useMax,keyring}, {
        kaspaReadyOrThrow:async()=>k,
        jpost:async(url,body)=>{
          ensureCurrent();if(url!=='/api/wallet/send')throw Error('Unsupported wallet route.');
          if(body.to!==intent.to||body.token!==intent.token||body.amount!==intent.amount)throw Error('Transaction request changed.');
          const response=await publicStage(intent.id,body);ensureCurrent();
          if(body.stage==='build'||body.stage==='krc_commit_build'){
            if(response.networkId!==(intent.network==='mainnet'?'mainnet':'testnet-10'))throw Error('Build network changed.');
            if((response.changeAddress||response.fromAddress)!==identity.address)throw Error('Build source changed.');
            if(body.stage==='krc_commit_build'){
              const payload=JSON.parse(response.payloadJson);
              const expected={p:'krc-20',op:'transfer',...(intent.token.startsWith('CA:')?{ca:intent.token.slice(3)}:{tick:intent.token}),amt:intent.amount,to:intent.to};
              if(JSON.stringify(payload)!==JSON.stringify(expected)||response.commitAmountSompi!=='30000000')throw Error('KRC20 transfer payload changed.');
            }
          }
          if(body.stage==='krc_commit_submit')commitTransactions=body.signed_txs.slice();
          if(body.stage==='krc_reveal_wait'){
            const entry=response.commitEntry;
            validateCommitEntry(k,entry,commitTransactions);
            if(!entry||!body.commitTxids.includes(entry.outpoint?.transactionId)||entry.amount!=='30000000')throw Error('Unexpected KRC20 commit output.');
          }
          return response;
        },
        beforeSign:async(context)=>{
          ensureCurrent();
          if(context.p2shAddress)commitAddress=context.p2shAddress;
          const serialized=context.batch.map(tx=>tx.serializeToSafeJSON());
          const review=await makeReview(k,serialized,intent,{stage:context.stage,p2shAddress:commitAddress});
          if(!approved.has(review.reviewHash)){
            const reply=await approve(review,serialized);ensureCurrent();
            if(reply?.approved!==true||reply.reviewHash!==review.reviewHash)throw Error('Transaction cancelled before signing.');
            approved.add(review.reviewHash);
          }
          const index=context.batch.indexOf(context.transaction);
          if(await transactionDigest(context.transaction.serializeToSafeJSON())!==review.hashes[index])throw Error('Reviewed transaction changed.');
          ensureCurrent();
        }
      });
    }finally{busy=false;}
  }
  async function signKcc20Send(intent){
    requireUnlocked();if(busy)throw Error('A wallet operation is already running.');
    if(!intent||!/^KCC20:[0-9a-f]{64}$/.test(intent.token)||
      intent.address!==identity.address||intent.network!==identity.network||
      typeof intent.id!=='string'||!/^OP_[0-9a-f-]{36}$/.test(intent.id)||
      typeof intent.walletId!=='string'||!k.Address.validate(intent.to)||
      !intent.to.startsWith(intent.network==='mainnet'?'kaspa:':'kaspatest:'))
      throw Error('Selected wallet differs from the Final KCC20 operation.');
    if(!(artifactBytes instanceof Uint8Array)||typeof publicStage!=='function')
      throw Error('Final KCC20 signing capability is unavailable.');
    const sessionAtStart=session;
    const gate=()=>{
      requireUnlocked();if(session!==sessionAtStart)throw Error('Wallet session changed.');
      const allowed=walletWhitelistGateForSend({active:{network:intent.network,whitelist:intent.whitelist},
        to:intent.to,nowMs:now()});
      if(!allowed.ok)throw Error(allowed.error);
    };
    const body=stage=>({stage,token:intent.token,to:intent.to,amount:intent.amount});
    gate();busy=true;
    try{
      const before=await publicStage(intent.id,body('kcc20_recheck'));gate();
      if(before?.ok!==true||before.stage!=='kcc20_recheck'||before.review?.operationId!==intent.id)
        throw Error('Final KCC20 public review is unavailable.');
      const approval=await publicStage(intent.id,body('kcc20_authorize'));gate();
      if(approval?.approved!==true||approval.reviewHash!==before.review.reviewHash)
        throw Error('Transaction cancelled before signing.');
      const after=await publicStage(intent.id,body('kcc20_recheck'));gate();
      if(after?.ok!==true||canonical(after)!==canonical(before))
        throw Error('Final KCC20 public plan changed after approval.');
      const signed=await signKcc20Prepared(k,artifactBytes,keyring.priv0,intent,after.build,after);gate();
      if(signed.reviewHash!==approval.reviewHash)throw Error('Final KCC20 signed review changed.');
      const saved=await publicStage(intent.id,{...body('kcc20_save_signed'),
        reviewHash:signed.reviewHash,signedTransaction:signed.signedTransaction});gate();
      if(saved?.ok!==true||saved.stage!=='kcc20_signed'||saved.status!=='signed'||
        saved.transactionId!==signed.transactionId)throw Error('Final KCC20 signed result was not saved.');
      return {status:'signed',transactionId:saved.transactionId};
    }finally{busy=false;}
  }
  async function signKcc20OpenMaker(intent){
    requireUnlocked();if(busy)throw Error('A wallet operation is already running.');
    if(!intent||!/^KCC20:[0-9a-f]{64}$/.test(intent.token)||
      intent.address!==identity.address||intent.network!==identity.network||
      typeof intent.id!=='string'||!/^OP_[0-9a-f-]{36}$/.test(intent.id)||
      typeof intent.walletId!=='string'||!/^[0-9a-f]{64}:[0-9]+$/.test(intent.holderOutpoint)||
      !/^[1-9][0-9]*$/.test(intent.amountRaw)||
      !/^[1-9][0-9]*$/.test(intent.kasPriceSompi)||
      !/^[1-9][0-9]*$/.test(intent.authorityCarrierSompi))
      throw Error('Selected wallet differs from the Final KCC20 Open maker operation.');
    if(!(artifactBytes instanceof Uint8Array)||typeof publicStage!=='function')
      throw Error('Final KCC20 Open signing capability is unavailable.');
    const currentSession=session;
    const gate=()=>{requireUnlocked();if(session!==currentSession)throw Error('Wallet session changed.');};
    const body=stage=>({stage,token:intent.token,holderOutpoint:intent.holderOutpoint,
      amountRaw:intent.amountRaw,kasPriceSompi:intent.kasPriceSompi,
      authorityCarrierSompi:intent.authorityCarrierSompi});
    gate();busy=true;
    try{
      const before=await publicStage(intent.id,body('kcc20_open_maker_recheck'));gate();
      if(before?.ok!==true||before.stage!=='kcc20_open_maker_recheck'||before.review?.operationId!==intent.id)
        throw Error('Final KCC20 Open public review is unavailable.');
      const approval=await publicStage(intent.id,body('kcc20_open_maker_authorize'));gate();
      if(approval?.approved!==true||approval.reviewHash!==before.review.reviewHash)
        throw Error('Transaction cancelled before signing.');
      const after=await publicStage(intent.id,body('kcc20_open_maker_recheck'));gate();
      if(after?.ok!==true||canonical(after)!==canonical(before))
        throw Error('Final KCC20 Open public plan changed after approval.');
      const signed=await signKcc20OpenMakerPrepared(k,artifactBytes,keyring.priv0,intent,after.build,after);gate();
      if(signed.reviewHash!==approval.reviewHash)throw Error('Final KCC20 Open signed review changed.');
      const saved=await publicStage(intent.id,{...body('kcc20_open_maker_save_signed'),
        reviewHash:signed.reviewHash,signedTransaction:signed.signedTransaction});gate();
      if(saved?.ok!==true||saved.stage!=='kcc20_open_maker_signed'||saved.status!=='signed'||
        saved.transactionId!==signed.transactionId)throw Error('Final KCC20 Open signed result was not saved.');
      return {status:'signed',transactionId:saved.transactionId};
    }finally{busy=false;}
  }
  async function signKcc20OpenSpend(intent){
    requireUnlocked();if(busy)throw Error('A wallet operation is already running.');
    const branch=intent?.makerOperationId?'refund':'claim';
    if(!intent||!/^KCC20:[0-9a-f]{64}$/.test(intent.token)||
      intent.address!==identity.address||intent.network!==identity.network||
      typeof intent.id!=='string'||!/^OP_[0-9a-f-]{36}$/.test(intent.id)||
      typeof intent.walletId!=='string'||
      !/^[1-9][0-9]*$/.test(intent.amountRaw)||
      !/^[1-9][0-9]*$/.test(intent.kasPriceSompi)||
      !/^[1-9][0-9]*$/.test(intent.authorityCarrierSompi)||
      !/^[0-9a-f]{64}$/.test(intent.makerLockTransactionId)||
      branch==='claim'&&intent.recipientAddress!==identity.address||
      branch==='refund'&&typeof intent.makerOperationId!=='string')
      throw Error('Selected wallet differs from the Final KCC20 Open spend.');
    if(!(artifactBytes instanceof Uint8Array)||typeof publicStage!=='function')
      throw Error('Final KCC20 Open signing capability is unavailable.');
    const currentSession=session;
    const gate=()=>{requireUnlocked();if(session!==currentSession)throw Error('Wallet session changed.');};
    const body=stage=>({stage,token:intent.token,amountRaw:intent.amountRaw,
      kasPriceSompi:intent.kasPriceSompi,authorityCarrierSompi:intent.authorityCarrierSompi,
      makerLockTransactionId:intent.makerLockTransactionId});
    gate();busy=true;
    try{
      const before=await publicStage(intent.id,body(`kcc20_open_${branch}_recheck`));gate();
      if(before?.ok!==true||before.stage!==`kcc20_open_${branch}_recheck`||
        before.review?.operationId!==intent.id)
        throw Error('Final KCC20 Open public spend review is unavailable.');
      const approval=await publicStage(intent.id,body(`kcc20_open_${branch}_authorize`));gate();
      if(approval?.approved!==true||approval.reviewHash!==before.review.reviewHash)
        throw Error('Transaction cancelled before signing.');
      const after=await publicStage(intent.id,body(`kcc20_open_${branch}_recheck`));gate();
      if(after?.ok!==true||canonical(after)!==canonical(before))
        throw Error('Final KCC20 Open spend changed after approval.');
      const signed=await signKcc20OpenSpendPrepared(k,artifactBytes,keyring.priv0,intent,after.build,after);gate();
      if(signed.reviewHash!==approval.reviewHash)
        throw Error('Final KCC20 Open signed spend review changed.');
      const saved=await publicStage(intent.id,{...body(`kcc20_open_${branch}_save_signed`),
        reviewHash:signed.reviewHash,signedTransaction:signed.signedTransaction});gate();
      if(saved?.ok!==true||saved.stage!=='kcc20_open_spend_signed'||saved.status!=='signed'||
        saved.transactionId!==signed.transactionId)
        throw Error('Final KCC20 Open signed spend was not saved.');
      return {status:'signed',transactionId:saved.transactionId};
    }finally{busy=false;}
  }
  async function signApp(input){
    exact(input,['request','parentResult','whitelist']);requireUnlocked();if(busy)throw Error('A wallet operation is already running.');
    const request=structuredClone(input.request),parentResult=structuredClone(input.parentResult),whitelist=structuredClone(input.whitelist);
    if(request.source!==identity.address||request.network!==identity.network||request.publicKey!==identity.publicKey)throw Error('Selected wallet differs from the app request.');
    const programmableKas=request.profile===PROGRAMMABLE_KAS_PROFILE;
    const dStablecoin=request.profile===D_STABLECOINS_PROFILE;
    if(dStablecoin&&parentResult)throw Error('Invalid D-Stablecoin parent request.');
    if(programmableKas&&parentResult)throw Error('Invalid Programmable KAS parent request.');
    const kcc20Deploy=request.profile===KCC20_DEPLOY_PROFILE,kcc20Issue=request.profile===KCC20_ISSUE_PROFILE,kcc20Burn=request.profile===KCC20_BURN_PROFILE,kcc20Ownership=request.profile===KCC20_OWNERSHIP_PROFILE;
    if(kcc20Ownership&&parentResult)throw Error('Invalid KCC20 ownership request.');
    if(kcc20Burn&&parentResult)throw Error('Invalid KCC20 Burn request.');
    if(kcc20Issue&&parentResult)throw Error('Invalid KCC20 Issue request.');
    if(kcc20Deploy&&parentResult)throw Error('Invalid KCC20 Deploy request.');
    const currentSession=session;busy=true;let script,tx;
    const gate=()=>{requireUnlocked();if(session!==currentSession)throw Error('Wallet session changed.');
      if((programmableKas||dStablecoin)&&request.expiresAt<=now())throw Error('App approval timed out. No signature saved.');
      if(kcc20Issue&&request.expiresAt<=now())throw Error('Invalid KCC20 Issue request.');
      if(kcc20Burn&&request.expiresAt<=now())throw Error('Invalid KCC20 Burn request.');
      if(kcc20Ownership&&request.expiresAt<=now())throw Error('Invalid KCC20 ownership request.');};
    try{
      if(parentResult)await verifyAppResult(k,parentResult.request,parentResult.result);
      const review=await inspectAppRequest(k,request,{now:now(),parentResult,allowSavedRevealRecovery:true,artifactBytes});gate();offerWhitelist(request,whitelist,now());
      let destination;
      if(!programmableKas)destination=review.payload.to;
      else if(programmableKasHasAllowedDestination(review.policy))destination=review.destinationAddress;
      else if(review.stage==='release'&&(review.policy===PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY||
       programmableKasHasRoleTimedRelease(review.policy)))destination=review.source;
      else destination=review.ownerAddress;
      if(destination&&!(request.profile==='oma-krc20-direct-offer-v1'&&request.stage==='direct_buy')){
        const result=walletWhitelistGateForSend({active:{network:request.network,whitelist},to:destination,nowMs:now()});
        if(!result.ok)throw Error(result.error);
      }
      if(typeof approveApp!=='function')throw Error('Unsupported app signing capability.');
      const reply=await approveApp(request,review.requestHash);gate();
      if(reply?.approved!==true||reply.requestHash!==review.requestHash)throw Error('Transaction cancelled before signing.');
      await inspectAppRequest(k,request,{now:now(),parentResult,allowSavedRevealRecovery:true,artifactBytes});gate();
      if(dStablecoin){
        const transactions=[await signDStablecoin(k,request,review,keyring.priv0)];gate();
        const message=await resultMessage(review.requestHash,transactions);gate();
        const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,
          transactions,attestation:k.signMessage({message,privateKey:keyring.priv0})};
        await verifyAppResult(k,request,result,{now:now()});gate();
        return result;
      }
      if(programmableKas){
        tx=k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
        const inputs=tx.inputs;
        try{
          for(const input of inputs){
            const reference=input.utxo,entry=reference.entry;
            let covenant;
            try{
              covenant=entry.covenantId;
              if(request.stage==='release'?String(covenant)!==review.covenantId:covenant!==undefined)
                throw Error('Invalid Programmable KAS input binding.');
            }finally{covenant?.free();entry.free();reference.free();}
          }
        }finally{inputs.forEach(input=>input.free());}
        const fill=(index,witness)=>{
          const current=tx.inputs;
          try{current[index].signatureScript=witness;tx.inputs=current;}
          finally{current.forEach(input=>input.free());}
        };
        if(request.stage==='release'&&review.redeemScript)
          fill(0,programmableKasWitness(k,review,PROGRAMMABLE_KAS_WITNESS_PLACEHOLDER));
        for(const index of review.signIndexes){
          gate();
          const signature=k.createInputSignature(tx,index,keyring.priv0,k.SighashType.All);
          fill(index,programmableKasWitness(k,review,signature));
        }
        tx.finalize();
        const transactions=[tx.serializeToSafeJSON()];
        const message=await resultMessage(review.requestHash,transactions);gate();
        const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,
          transactions,attestation:k.signMessage({message,privateKey:keyring.priv0})};
        gate();await verifyAppResult(k,request,result,{artifactBytes,now:now()});gate();
        return result;
      }
      if(kcc20Ownership){
        tx=k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
        const inputs=tx.inputs;
        try{for(const [index,input] of inputs.entries()){
          const reference=input.utxo,entry=reference.entry;let covenant;
          try{covenant=entry.covenantId;
            if(index===0?String(covenant)!==request.assetCovenantId:covenant!==undefined)
              throw Error('Invalid KCC20 ownership input binding.');
          }finally{covenant?.free();entry.free();reference.free();}
        }}finally{inputs.forEach(input=>input.free());}
        const fill=(index,signature)=>{const current=tx.inputs;
          try{current[index].signatureScript=signature;tx.inputs=current;}finally{current.forEach(input=>input.free());}};
        const dummy=await buildKcc20RotateOwnerWitness(k,artifactBytes,{...review.rotatePlan,signatureScript:'41'+'00'.repeat(64)+'01'});gate();
        fill(0,dummy.signatureScript);
        for(let index=0;index<review.inputCount;index++){
          gate();const signature=String(k.createInputSignature(tx,index,keyring.priv0,k.SighashType.All));
          if(!/^41[0-9a-f]{128}01$/.test(signature))throw Error('Invalid KCC20 ownership signature.');
          if(index===0){const witness=await buildKcc20RotateOwnerWitness(k,artifactBytes,{...review.rotatePlan,signatureScript:signature});gate();fill(0,witness.signatureScript);}
          else fill(index,signature);
        }
        tx.finalize();const transactions=[tx.serializeToSafeJSON()];gate();
        const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,transactions,
          attestation:k.signMessage({message:await resultMessage(review.requestHash,transactions),privateKey:keyring.priv0})};
        gate();await verifyAppResult(k,request,result,{artifactBytes,now:now()});gate();return result;
      }
      if(kcc20Burn){
        tx=k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
        const inputs=tx.inputs;
        try{for(const [index,input] of inputs.entries()){
          const reference=input.utxo,entry=reference.entry;let covenant;
          try{covenant=entry.covenantId;
            if(index<review.holderInputCount?String(covenant)!==request.assetCovenantId:covenant!==undefined)
              throw Error('Invalid KCC20 Burn input binding.');
          }finally{covenant?.free();entry.free();reference.free();}
        }}finally{inputs.forEach(input=>input.free());}
        const fill=(index,signature)=>{const current=tx.inputs;
          try{current[index].signatureScript=signature;tx.inputs=current;}finally{current.forEach(input=>input.free());}};
        const witness=async(index,signature)=>review.cancellation?
          buildKcc20TransferWitness(k,artifactBytes,{...review.transferPlan,signatureScript:signature}):
          buildKcc20BurnWitness(k,artifactBytes,{...review.burnPlan,inputIndex:index,signatureScript:signature});
        // Populate every holder redeem script before computing any signature.
        for(let index=0;index<review.holderInputCount;index++){
          const dummy=await witness(index,'41'+'00'.repeat(64)+'01');gate();fill(index,dummy.signatureScript);
        }
        for(let index=0;index<review.inputCount;index++){
          gate();const signature=String(k.createInputSignature(tx,index,keyring.priv0,k.SighashType.All));
          if(!/^41[0-9a-f]{128}01$/.test(signature))throw Error('Invalid KCC20 Burn signature.');
          if(index<review.holderInputCount){const signed=await witness(index,signature);gate();fill(index,signed.signatureScript);}
          else fill(index,signature);
        }
        tx.finalize();const transactions=[tx.serializeToSafeJSON()];gate();
        const message=await resultMessage(review.requestHash,transactions);gate();
        const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,transactions,
          attestation:k.signMessage({message,privateKey:keyring.priv0})};
        gate();await verifyAppResult(k,request,result,{artifactBytes,now:now()});gate();return result;
      }
      if(kcc20Issue){
        tx=k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
        const inputs=tx.inputs;
        try{for(const [index,input] of inputs.entries()){
          const reference=input.utxo,entry=reference.entry;let covenant;
          try{covenant=entry.covenantId;
            if(index===0?String(covenant)!==request.assetCovenantId:covenant!==undefined)
              throw Error('Invalid KCC20 Issue input binding.');
          }finally{covenant?.free();entry.free();reference.free();}
        }}finally{inputs.forEach(input=>input.free());}
        const fill=(index,signature)=>{const current=tx.inputs;
          try{current[index].signatureScript=signature;tx.inputs=current;}finally{current.forEach(input=>input.free());}};
        const dummy=await buildKcc20MintWitness(k,artifactBytes,{...review.mintPlan,signatureScript:'41'+'00'.repeat(64)+'01'});gate();
        fill(0,dummy.signatureScript);
        const signature=String(k.createInputSignature(tx,0,keyring.priv0,k.SighashType.All));
        const witness=await buildKcc20MintWitness(k,artifactBytes,{...review.mintPlan,signatureScript:signature});gate();
        fill(0,witness.signatureScript);
        for(let index=1;index<review.inputCount;index++){
          gate();fill(index,k.createInputSignature(tx,index,keyring.priv0,k.SighashType.All));
        }
        tx.finalize();const transactions=[tx.serializeToSafeJSON()];gate();
        const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,transactions,
          attestation:k.signMessage({message:await resultMessage(review.requestHash,transactions),privateKey:keyring.priv0})};
        gate();await verifyAppResult(k,request,result,{artifactBytes,now:now()});gate();return result;
      }
      if(kcc20Deploy){
        tx=k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
        const inputCount=JSON.parse(request.transactions[0]).inputs.length;
        for(let index=0;index<inputCount;index++){
          gate();const signature=k.createInputSignature(tx,index,keyring.priv0,k.SighashType.All);
          const inputs=tx.inputs;
          try{inputs[index].signatureScript=signature;tx.inputs=inputs;}
          finally{inputs.forEach(input=>input.free());}
        }
        tx.finalize();const transactions=[tx.serializeToSafeJSON()];gate();
        const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,transactions,
          attestation:k.signMessage({message:await resultMessage(review.requestHash,transactions),privateKey:keyring.priv0})};
        gate();await verifyAppResult(k,request,result,{artifactBytes,now:now()});return result;
      }
      if(request.profile==='oma-krc20-direct-offer-v1'){
        const transactions=[];
        for(const plan of review.plans){
          gate();const current=k.Transaction.deserializeFromSafeJSON(request.transactions[plan.transactionIndex]);
          const fillDirect=(index,value)=>{const inputs=current.inputs;try{inputs[index].signatureScript=value;current.inputs=inputs;}finally{inputs.forEach(i=>i.free());}};
          try{
            if(plan.partial)fillDirect(0,offerSignatureScript(k,'00'.repeat(64),review.redeemScript));
            for(const index of plan.signIndexes){gate();const sig=k.createInputSignature(current,index,keyring.priv0,plan.partial?k.SighashType.SingleAnyOneCanPay:null);fillDirect(index,plan.partial?offerSignatureScript(k,sig,review.redeemScript):sig);}
            current.finalize();transactions.push(current.serializeToSafeJSON());
          }finally{current.free();}
        }
        gate();const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,transactions,attestation:k.signMessage({message:await resultMessage(review.requestHash,transactions),privateKey:keyring.priv0})};
        gate();await verifyAppResult(k,request,result);return result;
      }
      ({script}=makeKrcScript(k,request.publicKey,request.payloadJson,request.network==='mainnet'?'mainnet':'testnet-10'));
      tx=k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
      const fill=(index,value)=>{const inputs=tx.inputs;try{inputs[index].signatureScript=value;tx.inputs=inputs;}finally{inputs.forEach(i=>i.free());}};
      const offer=request.profile===OFFER_PROFILE;
      if(request.stage==='reveal')fill(0,script.encodePayToScriptHashSignatureScript(new Uint8Array(65)));
      if(offer&&review.redeemScript)fill(0,offerSignatureScript(k,'00'.repeat(64),review.redeemScript));
      for(let i=0;i<JSON.parse(request.transactions[0]).inputs.length;i++){
        if(offer&&!review.signIndexes.includes(i))continue;
        gate();const sig=k.createInputSignature(tx,i,keyring.priv0,offer&&review.redeemScript?k.SighashType.SingleAnyOneCanPay:null);
        fill(i,offer&&review.redeemScript?offerSignatureScript(k,sig,review.redeemScript):request.stage==='reveal'&&i===0?script.encodePayToScriptHashSignatureScript(sig):sig);
      }
      tx.finalize();const transactions=[tx.serializeToSafeJSON()];gate();
      const result={kind:'oma-app-result',version:1,requestId:request.requestId,requestHash:review.requestHash,transactions,attestation:k.signMessage({message:await resultMessage(review.requestHash,transactions),privateKey:keyring.priv0})};
      gate();await verifyAppResult(k,request,result);return result;
    }finally{tx?.free();script?.free();busy=false;}
  }
  return Object.freeze({unlock,lock,send,signKcc20Send,signKcc20OpenMaker,signKcc20OpenSpend,signApp,
    status:()=>{if(identity&&now()-unlockedAt>15*60*1000)lock();return identity?{...identity}:null;}});
}
