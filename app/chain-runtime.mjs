// Public chain data, exact OMA build helpers and a durable submission journal. No private keys.
import fs from 'node:fs';
import {readTokenMetadata,validateTokenMetadata,tokenDisplay} from './token-metadata.mjs';
import {confirmKasTransactions,reconcileTransaction,reconcileKcc20Transfer,reconcileKcc20OpenMakerLock,reconcileKcc20OpenSpend,checkKcc20OpenLivePair,savedTransaction} from './transaction-recovery.mjs';
import {randomUUID} from 'node:crypto';
import * as sdk from './engine/sdk/kaspa.js';
import {resolveMainnetWrpc} from './mainnet-resolver.mjs';
import {normalSendSelectBuildableEntries,applyNormalSendCovenantExclusion,applyKrc20CommitMempoolSpendExclusion,
  walletWhitelistGateForSend,normalSendOutpointKeyFromReference,normalSendCovenantIdFromReference} from './engine/oma-core.mjs';
import {normalSendBuildCandidateSets,NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS} from './engine/funding-candidates.mjs';
import {applyKrc20ToccataFeeRateFloor} from './engine/networks.mjs';
import {makeKrcScript} from './engine/krc-script.mjs';
import {makeReview,makeKcc20UnsignedReview,makeKcc20OpenMakerReview,makeKcc20OpenSpendReview,transactionDigest,canonical,validateCommitEntry} from './transaction-review.mjs';
import {readKnownKcc20Holdings} from './kcc20-native-holdings.mjs';
import {assembleKcc20OneInputTransfer,assembleKcc20OpenMakerLock,assembleKcc20OpenBuyerClaim,
  assembleKcc20OpenMakerRefund,buildKcc20TransferWitness,buildKcc20OpenAuthorityWitness,
  buildKcc20OpenPolicyWitness,kcc20OpenRefundRelayFee} from './kcc20-program.mjs';

let initialized;
export async function initializeSDK(){
  initialized??=sdk.default({module_or_path:fs.readFileSync(new URL('./engine/sdk/kaspa_bg.wasm',import.meta.url))});
  await initialized;return sdk;
}
export function createRpcPool(k=sdk){
  const clients=new Map(),connecting=new Map();let closed=false,closing;
  const mainnetDiscovery=new AbortController();
  // Never surface SDK exception text: resolver replies can contain endpoint data.
  function connectionFailure(error){
    const message=typeof error?.message==='string'?error.message.toLowerCase():'';
    const code=/timed? ?out|deadline/.test(message)?'RPC_TIMEOUT':/resolver|dns|name resolution/.test(message)?'RPC_RESOLVER':/socket|websocket|closed|disconnect|network/.test(message)?'RPC_SOCKET':'RPC_UNCLASSIFIED';
    return Error(`Public blockchain connection unavailable (${code}). Retry shortly.`,{cause:error});
  }
  function get(network){
    if(closed)return Promise.reject(Error('Blockchain connection is closed.'));
    if(!['mainnet','testnet'].includes(network))return Promise.reject(Error('Invalid network.'));
    if(connecting.has(network))return connecting.get(network);
    const networkId=network==='mainnet'?'mainnet':'testnet-10';
    let rpc=clients.get(network);
    if(rpc?.isConnected)return Promise.resolve(rpc);
    const attempt=(async()=>{
      try{
        const url=network==='mainnet'?await resolveMainnetWrpc(mainnetDiscovery.signal):null;
        if(closed)throw Error('Closed');
        if(!rpc){
          rpc=network==='mainnet'?new k.RpcClient({networkId}):new k.RpcClient({url:'ws://tn10.token-depot.co:17210',networkId});
          clients.set(network,rpc);
        }
        // Let the pinned SDK settle its socket callbacks. A JS timeout must not
        // disconnect/drop an in-flight WASM client; later requests reuse it.
        await rpc.connect({strategy:'fallback',timeoutDuration:network==='mainnet'?4000:8000,blockAsyncConnect:true,...(url?{url}:{})});
        if(!rpc.isConnected)throw Error('Disconnected');
        if(closed)throw Error('Closed');
        return rpc;
      }catch(error){throw connectionFailure(error);}
    })();
    const tracked=attempt.finally(()=>{if(connecting.get(network)===tracked)connecting.delete(network);});
    connecting.set(network,tracked);return tracked;
  }
  return {get,close(){
    if(!closing){closed=true;mainnetDiscovery.abort();closing=(async()=>{
      await Promise.allSettled([...connecting.values()]);
      await Promise.allSettled([...clients.values()].map(r=>Promise.resolve().then(()=>r.disconnect())));
      // Retain clients until this pool itself is released, including late close callbacks.
    })();}
    return closing;
  }};
}
export function safeEntry(e){
  return {outpoint:e.outpoint?.toJSON?.()??e.outpoint,amount:String(e.amount),scriptPublicKey:e.scriptPublicKey?.toJSON?.()??e.scriptPublicKey,
    blockDaaScore:String(e.blockDaaScore),isCoinbase:!!e.isCoinbase};
}
function linkedRefunds(parent, child) {
  return Boolean(parent && child && child.replaces === parent.id && !parent.replaces &&
    parent.build?.stage === 'kcc20_open_refund_public_build' &&
    child.build?.stage === 'kcc20_open_refund_public_build' &&
    child.offerId && parent.offerId === child.offerId &&
    ['walletId','address','network','token','amountRaw','kasPriceSompi','authorityCarrierSompi',
      'makerOperationId','makerLockTransactionId'].every(key => parent.intent[key] === child.intent[key]));
}
export function unresolvedWalletOperations(ops) {
  const accepted = ops.filter(op => op.status === 'complete' &&
    op.build?.stage === 'kcc20_open_refund_public_build' &&
    op.phases?.kcc20_open_spend_submit?.status === 'accepted');
  return ops.filter(op => !['complete', 'cancelled'].includes(op.status) &&
    !accepted.some(winner => linkedRefunds(winner, op) || linkedRefunds(op, winner)));
}
function fields(value,required,optional=[]){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>![...required,...optional].includes(k)))throw Error('Invalid wallet operation fields.');
}
export function createChainRuntime({registry,state,k=sdk,rpcPool=createRpcPool(k),approve,now=()=>Date.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms)),helpers={},recoveryFetch=globalThis.fetch,metadata=readTokenMetadata,assertCanSpend=()=>{},kasSpendReservations=intent=>{assertCanSpend(intent.walletId);return new Set();},appJournal=null,kcc20ArtifactBytes=null}){
  const exclude=helpers.exclude||applyNormalSendCovenantExclusion,mempool=helpers.mempool||applyKrc20CommitMempoolSpendExclusion;
  const select=helpers.select||normalSendSelectBuildableEntries;
  const authorized=new Map(),inFlight=new Set(),resumeAllowed=new Set();
  const refundAvailability = new Map();
  function current(network,id){
    const list=registry.list(network),wallet=list.wallets.find(w=>w.id===id);
    if(!wallet||list.activeId!==id)throw Error('Select the matching local wallet first.');return wallet;
  }
  function address(value,network){if(typeof value!=='string'||value.length>100||!k.Address.validate(value)||!value.startsWith(network==='mainnet'?'kaspa:':'kaspatest:'))throw Error('Invalid wallet address or network.');return value;}
  function gate(intent){
    current(intent.network,intent.walletId);
    if(intent.token!=='KAS')assertCanSpend(intent.walletId);
    const result=walletWhitelistGateForSend({active:{network:intent.network,whitelist:state.whitelist(intent.walletId)},to:intent.to,nowMs:now()});
    if(!result.ok)throw Error(result.error);
  }
  function load(id){const op=state.operation(id);if(!op)throw Error('Local operation not found.');
    if(['kcc20_open_refund_public_build','kcc20_open_claim_public_build'].includes(op.build?.stage))makerGate(op.intent);
    else gate(op.intent);return op;}
  function loadKcc20Status(id){
    const op=state.operation(id);if(!op||!op.intent?.token?.startsWith('KCC20:'))throw Error('Final KCC20 operation not found.');
    const wallet=current(op.intent.network,op.intent.walletId),vault=state.vault(op.intent.walletId);
    if(wallet.address!==op.intent.address||vault?.address!==op.intent.address||vault.network!==op.intent.network)
      throw Error('Final KCC20 wallet identity changed.');
    return op;
  }
  function save(op){op.updatedAt=new Date(now()).toISOString();state.putOperation(op);return op;}
  function unresolved(walletId) {
    return unresolvedWalletOperations(state.operations(walletId));
  }
  function knownKcc20Operations(network){return registry.list(network).wallets.flatMap(wallet=>state.operations(wallet.id))
    .filter(op=>op?.intent?.token?.startsWith('KCC20:')&&
      (op.phases?.kcc20_submit||op.phases?.kcc20_open_maker_submit||
        ['claim','refund'].includes(op.phases?.kcc20_open_spend_submit?.branch))).slice(-200);}
  async function checkKasInputs(intent,outpoints){
    const reserved=await kasSpendReservations(intent);
    gate(intent);
    if(outpoints.some(outpoint=>reserved.has(outpoint)))
      throw Error('An input is reserved by a saved offer cancellation. Check its status in Saved app signing requests.');
  }
  async function build(intent){
    const reserved=intent.token==='KAS'?await kasSpendReservations(intent):null;
    const rpc=await rpcPool.get(intent.network),networkId=intent.network==='mainnet'?'mainnet':'testnet-10';
    const fee=await rpc.getFeeEstimate(),feeRate=fee?.estimate?.normalBuckets?.[0]?.feerate;
    if(typeof feeRate!=='number'||!Number.isFinite(feeRate)||feeRate<=0)throw Error('Network fee estimate unavailable.');
    const utxos=await rpc.getUtxosByAddresses({addresses:[intent.address]});
    const result=await exclude({networkId,address:intent.address,entries:utxos.entries||[]});
    if(!result.entries.length)throw Error('No ordinary spendable KAS outputs are available.');
    if(intent.token==='KAS'){
      const amountSompi=k.kaspaToSompi(intent.amount);
      const priorityFee=intent.useMax?{amount:0n,source:k.FeeSource.ReceiverPays}:0n;
      const entries=result.entries.filter(entry=>!reserved.has(normalSendOutpointKeyFromReference(entry)));
      if(!entries.length)throw Error('No ordinary KAS outputs are available after excluding saved offer inputs.');
      const selection=await select({entries,amountSompi,useMax:intent.useMax,
        outputs:[{address:intent.to,amount:amountSompi}],changeAddress:intent.address,feeRate,priorityFee,networkId});
      if(!selection.ok)throw Error('No ordinary UTXO set can build this send within the OMA SDK/mass limits.');
      const estimates=selection.created.transactions.map(p=>({feeSompi:String(p.feeAmount),paymentSompi:String(p.paymentAmount??0)}));
      for(const p of selection.created.transactions)p.free();
      return {ok:true,stage:'build',networkId,feeRate,useMax:intent.useMax,changeAddress:intent.address,to:intent.to,
        amountSompi:amountSompi.toString(),entries:selection.entries.map(safeEntry),estimates,covenant_exclusion:result.exclusion,normal_send_selection:selection.selection};
    }
    if(intent.token.startsWith('KCC20:')){
      const vault=state.vault(intent.walletId);
      if(!vault?.publicKey||vault.address!==intent.address||vault.network!==intent.network||!appJournal||!(kcc20ArtifactBytes instanceof Uint8Array))
        throw Error('Final KCC20 public Send dependencies are unavailable.');
      const holdings=await readKnownKcc20Holdings({k,journal:appJournal,rpcPool,artifactBytes:kcc20ArtifactBytes,
        network:intent.network,walletId:intent.walletId,address:intent.address,publicKey:vault.publicKey,
        operations:knownKcc20Operations(intent.network),now:now(),recoveryFetch});
      const source=holdings.sources.find(item=>item.assetCovenantId===intent.token.slice(6)&&
        BigInt(item.holder.amountRaw)>=BigInt(intent.amount));
      const row=holdings.rows.find(item=>item.assetCovenantId===intent.token.slice(6));
      if(!row||!row.verification.startsWith('live-'))throw Error('Final KCC20 original holder is not currently verified.');
      if(row.amountRaw!==null&&BigInt(intent.amount)>BigInt(row.amountRaw))throw Error('Final KCC20 amount exceeds the verified holder.');
      if(!source)throw Error('No single verified Final KCC20 holder covers this amount.');
      if(intent.tokenDecimals!==undefined&&intent.tokenDecimals!==row.decimals)throw Error('Token decimals changed. Refresh holdings before sending.');
      const filtered=await mempool({rpc,address:intent.address,entries:result.entries});
      const eligible=filtered.entries.filter(entry=>entry?.isCoinbase===false&&!normalSendCovenantIdFromReference(entry)&&
        /^[1-9][0-9]*$/.test(String(entry.amount))&&
        /^(0|[1-9][0-9]*)$/.test(String(entry.blockDaaScore))&&
        /^[0-9a-f]{64}:[0-9]+$/.test(normalSendOutpointKeyFromReference(entry)));
      const successorCount=BigInt(source.holder.amountRaw)>BigInt(intent.amount)?2n:1n;
      const target=BigInt(source.holder.carrierSompi)*(successorCount-1n)+1000000n+1n;
      const candidates=normalSendBuildCandidateSets(eligible,target,false,0n)
        .slice(0,NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS);
      for(const candidate of candidates){
        const fundings=candidate.map(({entry})=>{
          const point=entry.outpoint?.toJSON?.()??entry.outpoint;
          const script=entry.scriptPublicKey?.toJSON?.()??entry.scriptPublicKey;
          if(!point||script?.version!==0||typeof script.script!=='string'||!/^[0-9a-f]+$/.test(script.script))return null;
          return {outpoint:{transactionId:point.transactionId,index:point.index},amountSompi:String(entry.amount),
            scriptPublicKey:'0000'+script.script,covenantId:null,blockDaaScore:String(entry.blockDaaScore),isCoinbase:false};
        });
        if(fundings.some(funding=>!funding))continue;
        try{
          const assembled=await assembleKcc20OneInputTransfer(k,kcc20ArtifactBytes,{network:intent.network,
            assetCovenantId:source.assetCovenantId,holder:source.holder,fundings,senderAddress:intent.address,
            recipientAddress:intent.to,sendRaw:intent.amount,feeRate});
          return {ok:true,stage:'kcc20_public_build',networkId,feeRate,sourceProof:source,fundingProofs:fundings,
            unsignedTransaction:assembled.unsignedTransaction,tokenInput:assembled.tokenInput,tokenOutputs:assembled.tokenOutputs,
            feeSompi:assembled.feeSompi,changeSompi:assembled.changeSompi,mass:assembled.mass,
            computeBudget:assembled.computeBudget,covenant_exclusion:result.exclusion,mempool_spend_exclusion:filtered.exclusion};
        }catch(error){if(!/Invalid Final KCC20 program or transfer plan/.test(error.message))throw error;}
      }
      throw Error('No ordinary KAS candidate set can fund this Final KCC20 transfer.');
    }
    const filtered=await mempool({rpc,address:intent.address,entries:result.entries});
    if(!filtered.entries.length)throw Error('No ordinary KAS outputs remain after covenant and pending-spend exclusion.');
    const payload={p:'krc-20',op:'transfer',...(intent.token.startsWith('CA:')?{ca:intent.token.slice(3)}:{tick:intent.token}),amt:intent.amount,to:intent.to};
    return {ok:true,stage:'krc_commit_build',networkId,feeRate:applyKrc20ToccataFeeRateFloor(intent.network==='mainnet'?'mainnet':'tn10',feeRate),
      fromAddress:intent.address,commitAmountSompi:'30000000',payloadJson:JSON.stringify(payload),entries:filtered.entries.map(safeEntry),
      covenant_exclusion:result.exclusion,mempool_spend_exclusion:filtered.exclusion};
  }
  function requestIntent(query){
    fields(query,['network','id','token','to','amount','useMax'],['tokenDecimals']);
    if(query.tokenDecimals!==undefined&&(!Number.isInteger(query.tokenDecimals)||query.tokenDecimals<0||query.tokenDecimals>18))throw Error('Invalid token decimals.');
    const wallet=current(query.network,query.id),to=address(query.to,query.network);
    if(to===wallet.address)throw Error('Destination must differ from the sending wallet.');
    const token=String(query.token);
    if(token!=='KAS'&&!/^[A-Z0-9]{1,16}$/.test(token)&&!/^CA:[0-9a-f]{64}$/.test(token)&&!/^KCC20:[0-9a-f]{64}$/.test(token))throw Error('Unsupported wallet asset.');
    if(typeof query.amount!=='string'||query.amount.length>80||typeof query.useMax!=='boolean')throw Error('Invalid amount.');
    let amount=query.amount;
    if(token==='KAS'){
      if(amount.startsWith('.'))amount='0'+amount;
      if(!/^\d+(\.\d{1,8})?$/.test(amount)||!(k.kaspaToSompi(amount)>0n))throw Error('Invalid KAS amount.');
    }else if(!/^\d{1,80}$/.test(amount)||BigInt(amount)<=0n||query.useMax)throw Error('Invalid token amount.');
    return {id:'OP_'+randomUUID(),walletId:wallet.id,address:wallet.address,network:wallet.network,token,to,amount,useMax:query.useMax,
      createdAt:new Date(now()).toISOString(),whitelist:state.whitelist(wallet.id),...(query.tokenDecimals===undefined?{}:{tokenDecimals:query.tokenDecimals})};
  }
  async function checkedMetadata(intent){
    const value=validateTokenMetadata(await metadata({network:intent.network,token:intent.token}),intent.network,intent.token);
    if(intent.tokenDecimals!==undefined&&value.decimals!==intent.tokenDecimals)throw Error('Token decimals changed. Refresh holdings before sending.');
    return value;
  }
  async function begin(query,association={}){
    const intent=requestIntent(query);
    if(association.batchId){intent.batchId=association.batchId;intent.batchRow=association.batchRow;}gate(intent);
    if(unresolved(intent.walletId).length)throw Error('A previous operation needs review or resume before another send.');
    const prepared=await build(intent),tokenMetadata=intent.token==='KAS'||intent.token.startsWith('KCC20:')?null:await checkedMetadata(intent);gate(intent);
    if(intent.token==='KAS')await checkKasInputs(intent,prepared.entries.map(normalSendOutpointKeyFromReference));
    // Re-check after the asynchronous chain reads so two windows cannot reserve the wallet together.
    if(unresolved(intent.walletId).length)throw Error('A previous operation already reserved this wallet.');
    save({id:intent.id,intent,build:prepared,tokenMetadata,status:'prepared',phases:{}});return intent;
  }
  async function recheckKcc20PublicPlan(op){
    const intent=op.intent,build=op.build,vault=state.vault(intent.walletId);
    if(!['prepared','signed'].includes(op.status)||build?.stage!=='kcc20_public_build'||!vault?.publicKey||
      vault.address!==intent.address||vault.network!==intent.network||!appJournal||
      !(kcc20ArtifactBytes instanceof Uint8Array))throw Error('Final KCC20 saved public plan is unavailable.');
    const holdings=await readKnownKcc20Holdings({k,journal:appJournal,rpcPool,artifactBytes:kcc20ArtifactBytes,
      network:intent.network,walletId:intent.walletId,address:intent.address,publicKey:vault.publicKey,
      operations:knownKcc20Operations(intent.network),now:now(),recoveryFetch});gate(intent);
    const source=holdings.sources.filter(item=>item.assetCovenantId===intent.token.slice(6));
    if(source.length!==1||canonical(source[0])!==canonical(build.sourceProof))
      throw Error('Final KCC20 original holder changed or is unavailable.');
    const rpc=await rpcPool.get(intent.network);
    const response=await rpc.getUtxosByAddresses({addresses:[intent.address]});gate(intent);
    if(!Array.isArray(response?.entries))throw Error('Final KCC20 funding is unavailable.');
    const networkId=intent.network==='mainnet'?'mainnet':'testnet-10';
    const excluded=await exclude({networkId,address:intent.address,entries:response.entries});gate(intent);
    if(!Array.isArray(excluded?.entries))throw Error('Final KCC20 funding is unavailable.');
    const filtered=await mempool({rpc,address:intent.address,entries:excluded.entries});gate(intent);
    if(!Array.isArray(filtered?.entries))throw Error('Final KCC20 funding is unavailable.');
    const savedFundings=Array.isArray(build.fundingProofs)?build.fundingProofs:[build.fundingProof];
    if(savedFundings.length<1||savedFundings.length>8)throw Error('Final KCC20 funding changed or is unavailable.');
    const seen=new Set();
    for(const saved of savedFundings){
      const key=saved?.outpoint?.transactionId+':'+saved?.outpoint?.index;
      if(seen.has(key))throw Error('Final KCC20 funding changed or is unavailable.');
      seen.add(key);
      const matches=filtered.entries.filter(entry=>normalSendOutpointKeyFromReference(entry)===key);
      if(matches.length!==1||normalSendCovenantIdFromReference(matches[0])!==null||matches[0].isCoinbase!==false)
        throw Error('Final KCC20 funding changed or is unavailable.');
      const entry=matches[0],point=entry.outpoint?.toJSON?.()??entry.outpoint;
      const script=entry.scriptPublicKey?.toJSON?.()??entry.scriptPublicKey;
      if(!point||script?.version!==0||typeof script.script!=='string'||!/^[0-9a-f]+$/.test(script.script))
        throw Error('Final KCC20 funding changed or is unavailable.');
      const funding={outpoint:{transactionId:point.transactionId,index:point.index},amountSompi:String(entry.amount),
        scriptPublicKey:'0000'+script.script,covenantId:null,blockDaaScore:String(entry.blockDaaScore),isCoinbase:false};
      if(canonical(funding)!==canonical(saved))throw Error('Final KCC20 funding changed or is unavailable.');
    }
    const review=await makeKcc20UnsignedReview(k,kcc20ArtifactBytes,intent,build,build.unsignedTransaction);gate(intent);
    return {ok:true,stage:'kcc20_recheck',unsignedTransaction:build.unsignedTransaction,
      build:structuredClone(build),review};
  }
  async function authorizeKcc20(op){
    const checked=await recheckKcc20PublicPlan(op);
    const accepted=await approve(checked.review);gate(op.intent);
    if(state.operation(op.id)?.status!=='prepared')throw Error('Final KCC20 operation changed during approval.');
    if(!accepted){op.status='cancelled';save(op);return {approved:false,reviewHash:checked.review.reviewHash};}
    authorized.set(op.id,{stage:'kcc20_transfer',reviewHash:checked.review.reviewHash,
      expiresAt:now()+5*60*1000});
    return {approved:true,reviewHash:checked.review.reviewHash};
  }
  async function validateKcc20Signature(op,signedText,expectedReviewHash){
    if(typeof signedText!=='string'||signedText.length>2*1024*1024)throw Error('Invalid Final KCC20 signed transfer.');
    const review=await makeKcc20UnsignedReview(k,kcc20ArtifactBytes,op.intent,op.build,op.build.unsignedTransaction);
    if(review.reviewHash!==expectedReviewHash)throw Error('Final KCC20 approved plan changed.');
    let signed,tx;
    try{signed=JSON.parse(signedText);}catch{throw Error('Invalid Final KCC20 signed transfer.');}
    const assetId=op.build.sourceProof.assetCovenantId;
    const ownerScript=signed?.inputs?.[0]?.signatureScript;
    const ownerMatches=typeof ownerScript==='string'?ownerScript.match(/4200([0-9a-f]{128}01)/g):null;
    const fundingCount=Array.isArray(op.build.fundingProofs)?op.build.fundingProofs.length:1;
    if(signed?.id!==review.transactionId||signed.inputs?.length!==fundingCount+1||
      signed.outputs?.length!==op.build.tokenOutputs.length+1||
      signed.inputs[0].utxo?.covenantId!==assetId||
      signed.inputs.slice(1).some(input=>input.utxo?.covenantId!==null||!/^41[0-9a-f]{128}01$/.test(input.signatureScript))||
      !ownerMatches||ownerMatches.length!==1)
      throw Error('Invalid Final KCC20 signed transfer.');
    const ownerSignature='41'+ownerMatches[0].slice(4);
    const witness=await buildKcc20TransferWitness(k,kcc20ArtifactBytes,{assetCovenantId:assetId,
      tokenInputs:[op.build.tokenInput],tokenOutputs:op.build.tokenOutputs,signatureScript:ownerSignature});
    if(ownerScript!==witness.signatureScript||witness.computeBudget!==op.build.computeBudget)
      throw Error('Invalid Final KCC20 signed transfer.');
    const normalized=structuredClone(signed);normalized.inputs[0].utxo.covenantId=null;
    if(await transactionDigest(normalized)!==review.hashes[0])throw Error('Final KCC20 signed transfer differs from approval.');
    try{
      tx=k.Transaction.deserializeFromSafeJSON(signedText);
      if(!k.updateTransactionMass(op.build.networkId,tx,1))throw Error('Invalid Final KCC20 signed transfer.');
      const mass=k.calculateTransactionMass(op.build.networkId,tx,1);
      const minimumFee=k.calculateTransactionFee(op.build.networkId,tx,1);
      if(mass<=0n||mass>BigInt(op.build.mass)||BigInt(signed.storageMass)!==mass||
        minimumFee===undefined||BigInt(review.plannedFeeSompi)<minimumFee||
        (Array.isArray(op.build.fundingProofs)&&BigInt(review.plannedFeeSompi)<mass*100n)||
        tx.serializeToSafeJSON()!==signedText)throw Error('Invalid Final KCC20 signed transfer.');
    }catch{throw Error('Invalid Final KCC20 signed transfer.');}finally{tx?.free();}
    return review;
  }
  async function saveKcc20Signature(op,body){
    const authorization=authorized.get(op.id);
    if(op.status!=='prepared'||!authorization||authorization.stage!=='kcc20_transfer'||
      now()>authorization.expiresAt||body.reviewHash!==authorization.reviewHash)
      throw Error('Final KCC20 approval expired or is missing.');
    const review=await validateKcc20Signature(op,body.signedTransaction,authorization.reviewHash);
    op.phases.kcc20_signed={status:'signed',transaction:body.signedTransaction,reviewHash:review.reviewHash,
      transactionId:review.transactionId,signedAt:new Date(now()).toISOString()};
    op.status='signed';save(op);authorized.delete(op.id);
    return {ok:true,stage:'kcc20_signed',status:'signed',transactionId:review.transactionId};
  }
  async function submitKcc20Once(op){
    if(op.phases.kcc20_submit)throw Error('Final KCC20 submission was already attempted. Check status.');
    const signed=op.phases.kcc20_signed;
    if(op.status!=='signed'||signed?.status!=='signed')throw Error('Final KCC20 signed result is unavailable.');
    await recheckKcc20PublicPlan(op);
    const review=await validateKcc20Signature(op,signed.transaction,signed.reviewHash);
    if(signed.transactionId!==review.transactionId)throw Error('Final KCC20 signed result changed.');
    const phase={status:'submitting',transaction:signed.transaction,reviewHash:signed.reviewHash,
      transactionId:signed.transactionId,txids:[signed.transactionId],attemptedAt:new Date(now()).toISOString()};
    op.phases.kcc20_submit=phase;op.status='submitting';save(op);
    let tx;
    try{
      const rpc=await rpcPool.get(op.intent.network);
      tx=k.Transaction.deserializeFromSafeJSON(phase.transaction);
      const reply=await rpc.submitTransaction({transaction:tx});
      if(reply?.transactionId!==phase.transactionId)throw Error('Final KCC20 submission identity differs.');
      phase.status='submitted';op.status='submitted';save(op);
      return {ok:true,stage:'kcc20_submit_once',status:'submitted',transactionId:phase.transactionId};
    }catch{
      phase.status='unknown';op.status='unknown';save(op);
      return {ok:true,stage:'kcc20_submit_once',status:'unknown',transactionId:phase.transactionId};
    }finally{tx?.free();}
  }
  async function statusKcc20(op){
    const phase=op.phases.kcc20_submit;
    if(!phase)return {ok:true,stage:'kcc20_status',status:op.status,
      transactionId:op.phases.kcc20_signed?.transactionId??null};
    if(phase.status==='accepted')return {ok:true,stage:'kcc20_status',status:'accepted',transactionId:phase.transactionId};
    const signed=op.phases.kcc20_signed;
    if(phase.transaction!==signed?.transaction||phase.transactionId!==signed?.transactionId||
      phase.reviewHash!==signed?.reviewHash)
      throw Error('Final KCC20 saved submission changed.');
    const review=await validateKcc20Signature(op,phase.transaction,phase.reviewHash);
    if(review.transactionId!==phase.transactionId)throw Error('Final KCC20 saved submission changed.');
    const evidence=await reconcileKcc20Transfer({k,network:op.intent.network,text:phase.transaction,
      fetchImpl:recoveryFetch});loadKcc20Status(op.id);
    if(evidence.status==='accepted'&&evidence.transactionId===phase.transactionId){
      phase.status='accepted';phase.acceptedAt=new Date(now()).toISOString();
      op.status='complete';save(op);
      return {ok:true,stage:'kcc20_status',status:'accepted',transactionId:phase.transactionId};
    }
    return {ok:true,stage:'kcc20_status',status:phase.status,transactionId:phase.transactionId};
  }
  function makerGate(intent){
    const wallet=current(intent.network,intent.walletId),vault=state.vault(intent.walletId);
    assertCanSpend(intent.walletId);
    if(wallet.address!==intent.address||vault?.address!==intent.address||vault.network!==intent.network||
      !vault.publicKey||!appJournal||!(kcc20ArtifactBytes instanceof Uint8Array))
      throw Error('Final KCC20 Open wallet identity changed.');
    return vault;
  }
  function loadMaker(id,{statusOnly=false}={}){
    const op=state.operation(id);
    if(op?.build?.stage!=='kcc20_open_maker_public_build')throw Error('Final KCC20 Open operation not found.');
    if(statusOnly){
      const wallet=current(op.intent.network,op.intent.walletId),vault=state.vault(op.intent.walletId);
      if(wallet.address!==op.intent.address||vault?.address!==op.intent.address||vault.network!==op.intent.network)
        throw Error('Final KCC20 Open wallet identity changed.');
    }else makerGate(op.intent);
    return op;
  }
  function makerFunding(entry){
    const point=entry.outpoint?.toJSON?.()??entry.outpoint,script=entry.scriptPublicKey?.toJSON?.()??entry.scriptPublicKey;
    if(!point||script?.version!==0||typeof script.script!=='string'||!/^[0-9a-f]+$/.test(script.script)||
      entry.isCoinbase!==false||normalSendCovenantIdFromReference(entry)!==null||
      !/^[1-9][0-9]*$/.test(String(entry.amount))||!/^(0|[1-9][0-9]*)$/.test(String(entry.blockDaaScore))||
      !/^[0-9a-f]{64}:[0-9]+$/.test(normalSendOutpointKeyFromReference(entry)))return null;
    return {outpoint:{transactionId:point.transactionId,index:point.index},amountSompi:String(entry.amount),
      scriptPublicKey:'0000'+script.script,covenantId:null,blockDaaScore:String(entry.blockDaaScore),isCoinbase:false};
  }
  async function makerSources(intent){
    const vault=makerGate(intent);
    const holdings=await readKnownKcc20Holdings({k,journal:appJournal,rpcPool,artifactBytes:kcc20ArtifactBytes,
      network:intent.network,walletId:intent.walletId,address:intent.address,publicKey:vault.publicKey,
      operations:knownKcc20Operations(intent.network),now:now(),recoveryFetch});makerGate(intent);
    const row=holdings.rows.find(item=>item.assetCovenantId===intent.token.slice(6));
    if(!row?.verification?.startsWith('live-'))throw Error('Final KCC20 Open holder is not live verified.');
    return holdings.sources.filter(item=>item.assetCovenantId===intent.token.slice(6)&&
      item.holder.outpoint.transactionId+':'+item.holder.outpoint.index===intent.holderOutpoint&&
      (intent.amountRaw===undefined||BigInt(item.holder.amountRaw)>=BigInt(intent.amountRaw)));
  }
  async function makerFundingEntries(intent){
    const rpc=await rpcPool.get(intent.network),response=await rpc.getUtxosByAddresses({addresses:[intent.address]});makerGate(intent);
    if(!Array.isArray(response?.entries))throw Error('Final KCC20 Open funding is unavailable.');
    const networkId=intent.network==='mainnet'?'mainnet':'testnet-10';
    const excluded=await exclude({networkId,address:intent.address,entries:response.entries});makerGate(intent);
    if(!Array.isArray(excluded?.entries))throw Error('Final KCC20 Open funding is unavailable.');
    const filtered=await mempool({rpc,address:intent.address,entries:excluded.entries});makerGate(intent);
    if(!Array.isArray(filtered?.entries))throw Error('Final KCC20 Open funding is unavailable.');
    return filtered.entries;
  }
  async function beginKcc20OpenMaker(query){
    fields(query,['network','id','token','holderOutpoint','kasPriceSompi','authorityCarrierSompi'],['amountRaw']);
    const wallet=current(query.network,query.id);
    if(!/^KCC20:[0-9a-f]{64}$/.test(query.token)||
      !/^[0-9a-f]{64}:[0-9]+$/.test(query.holderOutpoint)||
      (query.amountRaw!==undefined&&!/^[1-9][0-9]*$/.test(query.amountRaw))||
      !/^[1-9][0-9]*$/.test(query.kasPriceSompi)||
      !/^[1-9][0-9]*$/.test(query.authorityCarrierSompi))throw Error('Invalid Final KCC20 Open maker terms.');
    const intent={id:'OP_'+randomUUID(),walletId:wallet.id,address:wallet.address,network:wallet.network,
      token:query.token,holderOutpoint:query.holderOutpoint,amountRaw:query.amountRaw,
      kasPriceSompi:query.kasPriceSompi,
      authorityCarrierSompi:query.authorityCarrierSompi,createdAt:new Date(now()).toISOString()};
    makerGate(intent);
    if(unresolved(wallet.id).length)throw Error('A previous operation needs review or resume before another offer.');
    const sources=await makerSources(intent);
    // The public source is selected by its exact outpoint and covers the requested sale.
    const source=sources.length===1?sources[0]:null;
    if(!source||!BigInt(source.holder.amountRaw))throw Error('Final KCC20 Open holder is unavailable.');
    intent.amountRaw=query.amountRaw??source.holder.amountRaw;
    const rpc=await rpcPool.get(intent.network),fee=await rpc.getFeeEstimate();makerGate(intent);
    const feeRate=fee?.estimate?.normalBuckets?.[0]?.feerate;
    if(typeof feeRate!=='number'||!Number.isFinite(feeRate)||feeRate<=0)throw Error('Network fee estimate unavailable.');
    const eligible=(await makerFundingEntries(intent)).filter(entry=>makerFunding(entry));
    const target=BigInt(intent.authorityCarrierSompi)+
      (intent.amountRaw===source.holder.amountRaw?0n:BigInt(source.holder.carrierSompi))+1000000n+1n;
    const candidates=normalSendBuildCandidateSets(eligible,target,false,0n)
      .slice(0,NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS);
    let build;
    for(const candidate of candidates){
      const fundings=candidate.map(({entry})=>makerFunding(entry));
      if(fundings.some(funding=>!funding))continue;
      try{
        const assembled=await assembleKcc20OpenMakerLock(k,kcc20ArtifactBytes,{network:intent.network,
          assetCovenantId:source.assetCovenantId,holder:source.holder,fundings,makerAddress:intent.address,
          kasPriceSompi:intent.kasPriceSompi,authorityCarrierSompi:intent.authorityCarrierSompi,feeRate,
          ...(intent.amountRaw===source.holder.amountRaw?{}:{amountRaw:intent.amountRaw})});
        build={...assembled,stage:'kcc20_open_maker_public_build',feeRate,sourceProof:source,fundingProofs:fundings};break;
      }catch(error){if(!/Invalid Final KCC20 program or transfer plan/.test(error.message))throw error;}
    }
    if(!build)throw Error('No ordinary KAS candidate set can fund this Final KCC20 Open maker lock.');
    await makeKcc20OpenMakerReview(k,kcc20ArtifactBytes,intent,build,build.unsignedTransaction);makerGate(intent);
    if(unresolved(wallet.id).length)throw Error('A previous operation already reserved this wallet.');
    save({id:intent.id,intent,build,status:'prepared',phases:{}});return intent;
  }
  async function recheckMaker(op){
    const {intent,build}=op;
    if(!['prepared','signed'].includes(op.status)||build?.stage!=='kcc20_open_maker_public_build')
      throw Error('Final KCC20 Open saved public plan is unavailable.');
    const sources=await makerSources(intent);
    if(sources.length!==1||canonical(sources[0])!==canonical(build.sourceProof))
      throw Error('Final KCC20 Open holder changed or is unavailable.');
    const entries=await makerFundingEntries(intent),saved=build.fundingProofs;
    if(!Array.isArray(saved)||saved.length<1||saved.length>8||
      new Set(saved.map(item=>item.outpoint.transactionId+':'+item.outpoint.index)).size!==saved.length)
      throw Error('Final KCC20 Open funding changed or is unavailable.');
    for(const funding of saved){
      const key=funding.outpoint.transactionId+':'+funding.outpoint.index;
      const matches=entries.filter(entry=>normalSendOutpointKeyFromReference(entry)===key);
      if(matches.length!==1||canonical(makerFunding(matches[0]))!==canonical(funding))
        throw Error('Final KCC20 Open funding changed or is unavailable.');
    }
    const review=await makeKcc20OpenMakerReview(k,kcc20ArtifactBytes,intent,build,build.unsignedTransaction);
    makerGate(intent);
    return {ok:true,stage:'kcc20_open_maker_recheck',unsignedTransaction:build.unsignedTransaction,
      build:structuredClone(build),review};
  }
  async function authorizeMaker(op){
    const checked=await recheckMaker(op),accepted=await approve(checked.review);makerGate(op.intent);
    if(state.operation(op.id)?.status!=='prepared')throw Error('Final KCC20 Open operation changed during approval.');
    if(!accepted){op.status='cancelled';save(op);return {approved:false,reviewHash:checked.review.reviewHash};}
    authorized.set(op.id,{stage:'kcc20_open_maker_lock',reviewHash:checked.review.reviewHash,expiresAt:now()+5*60*1000});
    return {approved:true,reviewHash:checked.review.reviewHash};
  }
  async function validateMakerSignature(op,text,expectedHash){
    if(typeof text!=='string'||text.length>2*1024*1024)throw Error('Invalid Final KCC20 Open signed maker lock.');
    const review=await makeKcc20OpenMakerReview(k,kcc20ArtifactBytes,op.intent,op.build,op.build.unsignedTransaction);
    if(review.reviewHash!==expectedHash)throw Error('Final KCC20 Open approved plan changed.');
    let signed,tx;try{signed=JSON.parse(text);}catch{throw Error('Invalid Final KCC20 Open signed maker lock.');}
    const unsigned=JSON.parse(op.build.unsignedTransaction),holder=op.build.sourceProof.holder,
      assetId=op.build.sourceProof.assetCovenantId,ownerScript=signed?.inputs?.[0]?.signatureScript,
      matches=typeof ownerScript==='string'?ownerScript.match(/4200([0-9a-f]{128}01)/g):null;
    if(signed?.id!==review.transactionId||signed.inputs?.length!==op.build.fundingProofs.length+1||
      signed.outputs?.length!==unsigned.outputs.length||canonical(signed.outputs)!==canonical(unsigned.outputs)||
      signed.inputs[0].utxo?.covenantId!==assetId||
      signed.inputs.slice(1).some(input=>input.utxo?.covenantId!==null||!/^41[0-9a-f]{128}01$/.test(input.signatureScript))||
      !matches||matches.length!==1)throw Error('Invalid Final KCC20 Open signed maker lock.');
    const witness=await buildKcc20TransferWitness(k,kcc20ArtifactBytes,{assetCovenantId:assetId,
      tokenInputs:[{amountRaw:holder.amountRaw,ownerHex:holder.ownerHex,
        extensionCommitmentHex:holder.extensionCommitmentHex,scriptPublicKey:holder.scriptPublicKey,covenantId:assetId}],
      tokenOutputs:[{amountRaw:op.intent.amountRaw,ownerHex:op.build.authorityOwnerHex,ownerScheme:3,
        extensionCommitmentHex:holder.extensionCommitmentHex,scriptPublicKey:op.build.lockedHolderScriptPublicKey,
        covenantId:assetId,authorizingInput:0},
        ...(op.build.tokenChangeRaw?[{amountRaw:op.build.tokenChangeRaw,ownerHex:holder.ownerHex,
          extensionCommitmentHex:holder.extensionCommitmentHex,
          scriptPublicKey:op.build.tokenChangeScriptPublicKey,covenantId:assetId,authorizingInput:0}]:[])],
      signatureScript:'41'+matches[0].slice(4)});
    if(ownerScript!==witness.signatureScript||witness.computeBudget!==op.build.computeBudget)
      throw Error('Invalid Final KCC20 Open signed maker lock.');
    const normalized=structuredClone(signed);normalized.inputs[0].utxo.covenantId=null;
    if(await transactionDigest(normalized)!==review.hashes[0])throw Error('Final KCC20 Open signed maker lock differs from approval.');
    try{tx=k.Transaction.deserializeFromSafeJSON(text);
      if(!k.updateTransactionMass(op.build.networkId,tx,1))throw Error();
      const mass=k.calculateTransactionMass(op.build.networkId,tx,1),minimum=k.calculateTransactionFee(op.build.networkId,tx,1);
      if(mass<=0n||mass>BigInt(op.build.mass)||BigInt(signed.storageMass)!==mass||minimum===undefined||
        BigInt(review.plannedFeeSompi)<minimum||op.build.fundingProofs.length>1&&BigInt(review.plannedFeeSompi)<mass*100n||
        tx.serializeToSafeJSON()!==text)throw Error();
    }catch{throw Error('Invalid Final KCC20 Open signed maker lock.');}finally{tx?.free();}
    return review;
  }
  async function preflightMakerRefund(op,signedTransaction,transactionId){
    const {intent,build}=op,holder=build.sourceProof.holder;
    // Score 0 is a public sizing placeholder: this lock has not yet been
    // accepted. Rebuild at the saved rate or 100 sompi/gram, whichever is higher.
    const feeRate=Math.max(Number(build.feeRate),100);
    let refund;
    try{refund=await assembleKcc20OpenMakerRefund(k,kcc20ArtifactBytes,{
      network:intent.network,assetCovenantId:build.sourceProof.assetCovenantId,
      makerLockTransaction:signedTransaction,lockBlockDaaScore:'0',
      amountRaw:intent.amountRaw,extensionCommitmentHex:holder.extensionCommitmentHex,
      makerAddress:intent.address,kasPriceSompi:intent.kasPriceSompi,
      authorityCarrierSompi:intent.authorityCarrierSompi,feeRate,relayFee:true,refundWireVersion:1});
    }catch{throw Error('Final KCC20 Open refund carrier cannot fund a valid refund.');}
    if(refund.makerLockTransactionId!==transactionId||
      refund.policySha256!==build.policySha256||
      refund.authorityCarrierSompi!==intent.authorityCarrierSompi||
      BigInt(refund.changeSompi)<=0n)
      throw Error('Final KCC20 Open refund carrier cannot fund a valid refund.');
    return refund;
  }
  async function saveMakerSignature(op,body){
    const approval=authorized.get(op.id);
    if(op.status!=='prepared'||approval?.stage!=='kcc20_open_maker_lock'||now()>approval.expiresAt||
      body.reviewHash!==approval.reviewHash)throw Error('Final KCC20 Open approval expired or is missing.');
    const review=await validateMakerSignature(op,body.signedTransaction,approval.reviewHash);
    await preflightMakerRefund(op,body.signedTransaction,review.transactionId);
    op.phases.kcc20_open_maker_signed={status:'signed',transaction:body.signedTransaction,
      reviewHash:review.reviewHash,transactionId:review.transactionId,signedAt:new Date(now()).toISOString()};
    op.status='signed';save(op);authorized.delete(op.id);
    return {ok:true,stage:'kcc20_open_maker_signed',status:'signed',transactionId:review.transactionId};
  }
  async function submitMakerOnce(op){
    if(op.phases.kcc20_open_maker_submit)throw Error('Final KCC20 Open submission was already attempted. Check status.');
    const signed=op.phases.kcc20_open_maker_signed;
    if(op.status!=='signed'||signed?.status!=='signed')throw Error('Final KCC20 Open signed result is unavailable.');
    await recheckMaker(op);
    const review=await validateMakerSignature(op,signed.transaction,signed.reviewHash);
    await preflightMakerRefund(op,signed.transaction,review.transactionId);
    makerGate(op.intent);
    if(state.operation(op.id)?.status!=='signed')throw Error('Final KCC20 Open signed result changed.');
    if(review.transactionId!==signed.transactionId)throw Error('Final KCC20 Open signed result changed.');
    const phase={status:'submitting',transaction:signed.transaction,reviewHash:signed.reviewHash,
      transactionId:signed.transactionId,txids:[signed.transactionId],attemptedAt:new Date(now()).toISOString()};
    op.phases.kcc20_open_maker_submit=phase;op.status='submitting';save(op);
    let tx;try{const rpc=await rpcPool.get(op.intent.network);
      tx=k.Transaction.deserializeFromSafeJSON(phase.transaction);
      const reply=await rpc.submitTransaction({transaction:tx});
      if(reply?.transactionId!==phase.transactionId)throw Error('Final KCC20 Open submission identity differs.');
      phase.status='submitted';op.status='submitted';save(op);
      return {ok:true,stage:'kcc20_open_maker_submit_once',status:'submitted',transactionId:phase.transactionId};
    }catch{phase.status='unknown';op.status='unknown';save(op);
      return {ok:true,stage:'kcc20_open_maker_submit_once',status:'unknown',transactionId:phase.transactionId};
    }finally{tx?.free();}
  }
  async function statusMaker(op){
    const phase=op.phases.kcc20_open_maker_submit;
    if(!phase)return {ok:true,stage:'kcc20_open_maker_status',status:op.status,
      transactionId:op.phases.kcc20_open_maker_signed?.transactionId??null};
    if(phase.status==='accepted')return {ok:true,stage:'kcc20_open_maker_status',status:'accepted',transactionId:phase.transactionId};
    const signed=op.phases.kcc20_open_maker_signed;
    if(phase.transaction!==signed?.transaction||phase.transactionId!==signed?.transactionId||
      phase.reviewHash!==signed?.reviewHash)throw Error('Final KCC20 Open saved submission changed.');
    const review=await validateMakerSignature(op,phase.transaction,phase.reviewHash);
    if(review.transactionId!==phase.transactionId)throw Error('Final KCC20 Open saved submission changed.');
    const evidence=await reconcileKcc20OpenMakerLock({k,network:op.intent.network,text:phase.transaction,
      fetchImpl:recoveryFetch});loadMaker(op.id,{statusOnly:true});
    if(evidence.status==='accepted'&&evidence.transactionId===phase.transactionId){
      phase.status='accepted';phase.acceptedAt=new Date(now()).toISOString();op.status='complete';save(op);
      return {ok:true,stage:'kcc20_open_maker_status',status:'accepted',transactionId:phase.transactionId};
    }
    return {ok:true,stage:'kcc20_open_maker_status',status:phase.status,transactionId:phase.transactionId};
  }
  function refundChildren(op) {
    return state.operations(op.intent.walletId).filter(child => child.replaces === op.id);
  }
  async function submittedRefund(op) {
    const phase = op.phases.kcc20_open_spend_submit;
    const signed = op.phases.kcc20_open_spend_signed;
    if (!signed?.transaction || !phase || phase.branch !== 'refund' ||
      phase.transaction !== signed.transaction || phase.transactionId !== signed.transactionId ||
      phase.reviewHash !== signed.reviewHash)
      throw Error('Saved Final KCC20 refund submission changed.');
    const review = await validateOpenSpendSignature(op, signed.transaction, signed.reviewHash);
    if (review.transactionId !== signed.transactionId)
      throw Error('Saved Final KCC20 refund identity changed.');
    return {phase, signed, review, fee: signedRefundFee(signed.transaction, review)};
  }
  function signedRefundFee(text, review, rate=100) {
    const tx = k.Transaction.deserializeFromSafeJSON(text);
    try { return {paid:BigInt(review.plannedFeeSompi), minimum:kcc20OpenRefundRelayFee(tx,rate)}; }
    finally { tx.free(); }
  }
  function hasLegacyRefundSigOp(text) {
    const tx = JSON.parse(text);
    return tx.version===1 && tx.inputs?.length===2 &&
      tx.inputs[0].sigOpCount===0 && tx.inputs[1].sigOpCount===1;
  }
  function refundWireTransaction(text, transactionId) {
    const safe = JSON.parse(text);
    if (safe.version!==1 || safe.id!==transactionId || safe.inputs?.length!==2 ||
      safe.inputs[0].sigOpCount!==0 || ![0,1].includes(safe.inputs[1].sigOpCount))
      throw Error('Final KCC20 refund RPC inputs are invalid.');
    // The SDK forwards this legacy field, although v1 signs and commits only
    // its compute budget. Normalize a submission copy, never the journal.
    safe.inputs[1].sigOpCount=0;
    const tx = k.Transaction.deserializeFromSafeJSON(JSON.stringify(safe));
    try {
      tx.finalize();
      if (tx.id!==transactionId || canonical(JSON.parse(tx.serializeToSafeJSON()))!==canonical(safe))
        throw Error('Final KCC20 refund RPC projection changed the transaction.');
      return tx;
    } catch(error) {
      tx.free();
      throw error;
    }
  }
  function refundProof(op, text, rpc) {
    return reconcileKcc20OpenSpend({k,network:op.intent.network,text,branch:'refund',
      fetchImpl:recoveryFetch,rpc});
  }
  async function proveUnderpricedRefund(parent, rpc) {
    const {phase, signed, fee} = await submittedRefund(parent);
    if (parent.replaces || !['unknown','submitted'].includes(phase.status) || fee.paid >= fee.minimum)
      throw Error('A saved refund below the relay fee is required.');
    const evidence = await refundProof(parent, signed.transaction, rpc);
    if (evidence.status !== 'retryable' || evidence.transactionId !== signed.transactionId)
      throw Error('Original refund absence and both unspent lock inputs must be verified.');
    if (canonical(state.operation(parent.id)) !== canonical(parent))
      throw Error('Saved original refund changed during proof.');
    return {transactionId:signed.transactionId, feeSompi:fee.paid.toString()};
  }
  async function replaceKcc20OpenRefund({network,id,operationId}) {
    if (inFlight.has(operationId)) throw Error('This operation is already running.');
    inFlight.add(operationId);
    try {
      const parent = load(operationId);
      if (parent.build?.stage !== 'kcc20_open_refund_public_build' || parent.replaces ||
        parent.intent.network !== network || parent.intent.walletId !== id ||
        !/^[0-9a-f]{24}$/.test(parent.offerId) || refundChildren(parent).length)
        throw Error('One saved original refund is required for replacement.');
      refundAvailability.delete(parent.id);
      return await beginKcc20OpenRefund({network,id,makerOperationId:parent.intent.makerOperationId},parent);
    } finally { inFlight.delete(operationId); }
  }
  async function beginKcc20OpenRefund(query,parent=null){
    fields(query,['network','id','makerOperationId']);
    const wallet=current(query.network,query.id),maker=loadMaker(query.makerOperationId);
    if(maker.intent.walletId!==wallet.id||maker.intent.network!==wallet.network||
      maker.intent.address!==wallet.address||maker.status!=='complete'||
      maker.phases.kcc20_open_maker_submit?.status!=='accepted')
      throw Error('Accepted Final KCC20 Open maker lock is unavailable.');
    const signed=maker.phases.kcc20_open_maker_signed,submitted=maker.phases.kcc20_open_maker_submit;
    if(!signed?.transaction||signed.transaction!==submitted.transaction||
      signed.transactionId!==submitted.transactionId||signed.reviewHash!==submitted.reviewHash)
      throw Error('Accepted Final KCC20 Open maker lock changed.');
    await validateMakerSignature(maker,signed.transaction,signed.reviewHash);makerGate(maker.intent);
    const otherUnresolved = () => unresolved(wallet.id).some(op => op.id !== parent?.id);
    if(otherUnresolved())throw Error('A previous operation needs review or resume before a refund.');
    const rpc=await rpcPool.get(wallet.network);
    const original = parent ? await proveUnderpricedRefund(parent,rpc) : null;
    const pair=await checkKcc20OpenLivePair({k,network:wallet.network,text:signed.transaction,
      rpc,fetchImpl:recoveryFetch});makerGate(maker.intent);
    if(pair.status!=='live'||pair.transactionId!==signed.transactionId||
      pair.outputs[0].blockDaaScore!==pair.outputs[1].blockDaaScore)
      throw Error('Final KCC20 Open lock pair is unavailable for refund.');
    const fee=await rpc.getFeeEstimate();makerGate(maker.intent);
    const currentRate=fee?.estimate?.normalBuckets?.[0]?.feerate;
    if(typeof currentRate!=='number'||!Number.isFinite(currentRate)||currentRate<=0)
      throw Error('Network fee estimate unavailable.');
    const holder=maker.build.sourceProof?.holder,assetId=maker.build.sourceProof?.assetCovenantId;
    if(assetId!==maker.intent.token.slice(6)||!holder||
      !/^[1-9][0-9]*$/.test(holder.amountRaw)||
      BigInt(holder.amountRaw)<BigInt(maker.intent.amountRaw))
      throw Error('Final KCC20 Open maker source changed.');
    const plan={network:wallet.network,assetCovenantId:assetId,
      makerLockTransaction:signed.transaction,lockBlockDaaScore:pair.outputs[0].blockDaaScore,
      amountRaw:maker.intent.amountRaw,extensionCommitmentHex:holder.extensionCommitmentHex,
      makerAddress:wallet.address,kasPriceSompi:maker.intent.kasPriceSompi,
      authorityCarrierSompi:maker.intent.authorityCarrierSompi,
      feeRate:Math.max(Number(maker.build.feeRate),currentRate,100),relayFee:true,refundWireVersion:1};
    const assembled=await assembleKcc20OpenMakerRefund(k,kcc20ArtifactBytes,plan);
    const intent={id:'OP_'+randomUUID(),walletId:wallet.id,address:wallet.address,network:wallet.network,
      token:maker.intent.token,amountRaw:maker.intent.amountRaw,
      kasPriceSompi:maker.intent.kasPriceSompi,authorityCarrierSompi:maker.intent.authorityCarrierSompi,
      makerOperationId:maker.id,makerLockTransactionId:signed.transactionId,
      createdAt:new Date(now()).toISOString()};
    const build={...assembled,stage:'kcc20_open_refund_public_build',plan};
    await makeKcc20OpenSpendReview(k,kcc20ArtifactBytes,intent,build,build.unsignedTransaction);
    makerGate(maker.intent);
    if(canonical(state.operation(maker.id))!==canonical(maker)||otherUnresolved())
      throw Error('Accepted Final KCC20 Open maker lock changed during refund preparation.');
    const op = {id:intent.id,intent,build,status:'prepared',phases:{}};
    if (parent) {
      op.replaces = parent.id;
      op.offerId = parent.offerId;
      verifyRefundReplacement(parent,op,original);
      if (refundChildren(parent).length || canonical(state.operation(parent.id)) !== canonical(parent))
        throw Error('Saved original refund changed during replacement preparation.');
    }
    save(op);return intent;
  }
  async function beginKcc20OpenClaim(query){
    fields(query,['network','id','token','makerLockTransaction','amountRaw',
      'extensionCommitmentHex','makerAddress','kasPriceSompi','authorityCarrierSompi']);
    const wallet=current(query.network,query.id);
    if(!/^KCC20:[0-9a-f]{64}$/.test(query.token)||
      typeof query.makerLockTransaction!=='string'||query.makerLockTransaction.length>2*1024*1024||
      !/^[1-9][0-9]*$/.test(query.amountRaw)||
      !/^[0-9a-f]{64}$/.test(query.extensionCommitmentHex)||
      !/^[1-9][0-9]*$/.test(query.kasPriceSompi)||
      !/^[1-9][0-9]*$/.test(query.authorityCarrierSompi))
      throw Error('Invalid Final KCC20 Open claim terms.');
    address(query.makerAddress,wallet.network);
    const intent={id:'OP_'+randomUUID(),walletId:wallet.id,address:wallet.address,
      network:wallet.network,token:query.token,amountRaw:query.amountRaw,
      kasPriceSompi:query.kasPriceSompi,authorityCarrierSompi:query.authorityCarrierSompi,
      recipientAddress:wallet.address,createdAt:new Date(now()).toISOString()};
    makerGate(intent);
    if(unresolved(wallet.id).length)throw Error('A previous operation needs review or resume before a claim.');
    const rpc=await rpcPool.get(wallet.network);
    const pair=await checkKcc20OpenLivePair({k,network:wallet.network,text:query.makerLockTransaction,
      rpc,fetchImpl:recoveryFetch});makerGate(intent);
    if(pair.status!=='live'||pair.outputs[0].covenantId!==query.token.slice(6)||
      pair.outputs[0].blockDaaScore!==pair.outputs[1].blockDaaScore)
      throw Error('Final KCC20 Open lock pair is unavailable for claim.');
    const fee=await rpc.getFeeEstimate();makerGate(intent);
    const currentRate=fee?.estimate?.normalBuckets?.[0]?.feerate;
    if(typeof currentRate!=='number'||!Number.isFinite(currentRate)||currentRate<=0)
      throw Error('Network fee estimate unavailable.');
    const eligible=(await makerFundingEntries(intent)).filter(entry=>makerFunding(entry));
    const target=BigInt(intent.kasPriceSompi)+1000000n+1n;
    const candidates=normalSendBuildCandidateSets(eligible,target,false,0n)
      .slice(0,NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS);
    let build;
    for(const candidate of candidates){
      const fundings=candidate.map(({entry})=>makerFunding(entry));
      if(fundings.some(funding=>!funding))continue;
      const plan={network:wallet.network,assetCovenantId:intent.token.slice(6),
        makerLockTransaction:query.makerLockTransaction,
        lockBlockDaaScore:pair.outputs[0].blockDaaScore,amountRaw:intent.amountRaw,
        extensionCommitmentHex:query.extensionCommitmentHex,makerAddress:query.makerAddress,
        kasPriceSompi:intent.kasPriceSompi,authorityCarrierSompi:intent.authorityCarrierSompi,
        feeRate:Math.max(currentRate,100),buyerAddress:wallet.address,
        recipientAddress:wallet.address,fundings};
      try{const assembled=await assembleKcc20OpenBuyerClaim(k,kcc20ArtifactBytes,plan);
        build={...assembled,stage:'kcc20_open_claim_public_build',plan};break;
      }catch(error){if(!/Invalid Final KCC20 program or transfer plan/.test(error.message))throw error;}
    }
    if(!build)throw Error('No ordinary KAS candidate set can fund this Final KCC20 Open claim.');
    intent.makerLockTransactionId=build.makerLockTransactionId;
    await makeKcc20OpenSpendReview(k,kcc20ArtifactBytes,intent,build,build.unsignedTransaction);
    const later=await checkKcc20OpenLivePair({k,network:wallet.network,text:build.plan.makerLockTransaction,
      rpc,fetchImpl:recoveryFetch});makerGate(intent);
    if(later.status!=='live'||canonical(later)!==canonical(pair))
      throw Error('Final KCC20 Open lock pair changed during claim preparation.');
    const liveFunding=await makerFundingEntries(intent);
    for(const funding of build.plan.fundings){
      const key=funding.outpoint.transactionId+':'+funding.outpoint.index;
      const matches=liveFunding.filter(entry=>normalSendOutpointKeyFromReference(entry)===key);
      if(matches.length!==1||canonical(makerFunding(matches[0]))!==canonical(funding))
        throw Error('Final KCC20 Open buyer funding changed during claim preparation.');
    }
    makerGate(intent);
    if(unresolved(wallet.id).length)throw Error('A previous operation already reserved this wallet.');
    save({id:intent.id,intent,build,status:'prepared',phases:{}});return intent;
  }
  function verifyRefundReplacement(parent, child, original) {
    const oldTx = JSON.parse(parent.build.unsignedTransaction);
    const newTx = JSON.parse(child.build.unsignedTransaction);
    const consensusInputs = tx => tx.inputs.map(({sigOpCount,...input})=>input);
    if (!linkedRefunds(parent,child) || child.build.plan.relayFee !== true ||
      oldTx.id !== original.transactionId || oldTx.id === newTx.id ||
      BigInt(child.build.feeSompi) <= BigInt(original.feeSompi) ||
      parent.build.plan.makerLockTransaction !== child.build.plan.makerLockTransaction ||
      canonical(consensusInputs(oldTx)) !== canonical(consensusInputs(newTx)) ||
      canonical(oldTx.outputs[0]) !== canonical(newTx.outputs[0]) ||
      oldTx.outputs[1].scriptPublicKey !== newTx.outputs[1].scriptPublicKey)
      throw Error('Replacement refund differs from the saved lock or token terms.');
  }
  async function recheckRefundReplacement(op, rpc) {
    const parent = loadKcc20Status(op.replaces);
    if (!linkedRefunds(parent,op) || refundChildren(parent).length !== 1)
      throw Error('Linked original refund is unavailable.');
    const original = await proveUnderpricedRefund(parent,rpc);
    verifyRefundReplacement(parent,op,original);
    return original;
  }
  function canRecoverRefundWire(op,phase) {
    return op.replaces && ['mainnet','testnet'].includes(op.intent.network) && !op.build.plan.refundWireVersion &&
      !op.phases.kcc20_open_refund_wire_attempt && !phase.wireVersion &&
      ['unknown','submitted'].includes(phase.status) && hasLegacyRefundSigOp(phase.transaction);
  }
  async function verifyRefundWireRecovery(op, saved, rpc, childEvidence) {
    if (!canRecoverRefundWire(op,saved.phase)) throw Error('Saved refund submission is unavailable.');
    await recheckRefundReplacement(op,rpc);
    const {intent,build}=op;
    const maker=loadMaker(intent.makerOperationId,{statusOnly:true});
    if (maker.status!=='complete' || maker.phases.kcc20_open_maker_submit?.status!=='accepted' ||
      maker.phases.kcc20_open_maker_submit.transactionId!==intent.makerLockTransactionId ||
      maker.phases.kcc20_open_maker_signed?.transaction!==build.plan.makerLockTransaction ||
      maker.phases.kcc20_open_maker_submit.transaction!==build.plan.makerLockTransaction)
      throw Error('Accepted Final KCC20 maker lock changed.');
    const fee = await rpc.getFeeEstimate();
    const rate = fee?.estimate?.normalBuckets?.[0]?.feerate;
    if (typeof rate!=='number' || !Number.isFinite(rate) || rate<=0)
      throw Error('Network fee estimate unavailable.');
    const {paid,minimum}=signedRefundFee(saved.signed.transaction,saved.review,rate);
    if (paid<minimum) throw Error('Saved refund fee is below the current relay requirement.');
    const evidence=childEvidence??await refundProof(op,saved.signed.transaction,rpc);
    if (evidence.status!=='retryable' || evidence.transactionId!==saved.signed.transactionId)
      throw Error('Replacement refund absence and both unspent lock inputs must be verified.');
    const pair=await checkKcc20OpenLivePair({k,network:intent.network,text:build.plan.makerLockTransaction,
      rpc,fetchImpl:recoveryFetch});
    if (pair.status!=='live' || pair.transactionId!==intent.makerLockTransactionId ||
      pair.outputs.some(output=>output.blockDaaScore!==build.plan.lockBlockDaaScore))
      throw Error('Final KCC20 Open lock pair changed or is unavailable.');
  }
  async function recheckOpenSpend(op){
    const {intent,build}=op,branch=build?.stage==='kcc20_open_claim_public_build'?'claim':
      build?.stage==='kcc20_open_refund_public_build'?'refund':null;
    if(!branch||!['prepared','signed'].includes(op.status)||!build?.plan)
      throw Error('Final KCC20 Open saved spend is unavailable.');
    makerGate(intent);
    const plan=build.plan,rpc=await rpcPool.get(intent.network);
    const pair=await checkKcc20OpenLivePair({k,network:intent.network,text:plan.makerLockTransaction,
      rpc,fetchImpl:recoveryFetch});makerGate(intent);
    if(pair.status!=='live'||pair.transactionId!==intent.makerLockTransactionId||
      pair.outputs[0].covenantId!==intent.token.slice(6)||
      pair.outputs[0].blockDaaScore!==plan.lockBlockDaaScore||
      pair.outputs[1].blockDaaScore!==plan.lockBlockDaaScore)
      throw Error('Final KCC20 Open lock pair changed or is unavailable.');
    const fee=await rpc.getFeeEstimate();makerGate(intent);
    const rate=fee?.estimate?.normalBuckets?.[0]?.feerate;
    if(typeof rate!=='number'||!Number.isFinite(rate)||rate<=0||rate>Number(plan.feeRate))
      throw Error('Final KCC20 Open fee rate changed. Prepare a new spend.');
    if(branch==='claim'){
      const entries=await makerFundingEntries(intent);
      for(const funding of plan.fundings){
        const key=funding.outpoint.transactionId+':'+funding.outpoint.index;
        const matches=entries.filter(entry=>normalSendOutpointKeyFromReference(entry)===key);
        if(matches.length!==1||canonical(makerFunding(matches[0]))!==canonical(funding))
          throw Error('Final KCC20 Open buyer funding changed or is unavailable.');
      }
    }else{
      const maker=loadMaker(intent.makerOperationId);
      const signed=maker.phases.kcc20_open_maker_signed,submitted=maker.phases.kcc20_open_maker_submit;
      if(maker.status!=='complete'||submitted?.status!=='accepted'||
        signed?.transaction!==plan.makerLockTransaction||submitted.transaction!==signed.transaction||
        signed.transactionId!==intent.makerLockTransactionId||
        maker.intent.token!==intent.token||maker.intent.amountRaw!==intent.amountRaw||
        maker.intent.kasPriceSompi!==intent.kasPriceSompi||
        maker.intent.authorityCarrierSompi!==intent.authorityCarrierSompi||
        maker.build.sourceProof?.holder?.extensionCommitmentHex!==plan.extensionCommitmentHex)
        throw Error('Final KCC20 Open maker source changed or is unavailable.');
    }
    const review=await makeKcc20OpenSpendReview(k,kcc20ArtifactBytes,intent,build,build.unsignedTransaction);
    const originalRefund = op.replaces ? await recheckRefundReplacement(op,rpc) : null;
    makerGate(intent);
    if(canonical(state.operation(op.id))!==canonical(op))
      throw Error('Final KCC20 Open saved spend changed during recheck.');
    return {ok:true,stage:`kcc20_open_${branch}_recheck`,
      unsignedTransaction:build.unsignedTransaction,build:structuredClone(build),review,
      ...(originalRefund ? {originalRefund} : {})};
  }
  async function authorizeOpenSpend(op){
    const checked=await recheckOpenSpend(op);
    const accepted=await approve(checked.originalRefund ?
      {...checked.review,originalRefund:checked.originalRefund} : checked.review);
    makerGate(op.intent);
    if(state.operation(op.id)?.status!=='prepared')
      throw Error('Final KCC20 Open spend changed during approval.');
    if(!accepted){
      if (!op.replaces) {op.status='cancelled';save(op);}
      return {approved:false,reviewHash:checked.review.reviewHash};
    }
    authorized.set(op.id,{stage:checked.review.stage,reviewHash:checked.review.reviewHash,
      expiresAt:now()+5*60*1000});
    return {approved:true,reviewHash:checked.review.reviewHash};
  }
  async function validateOpenSpendSignature(op,text,expectedHash){
    const fail=()=>{throw Error('Invalid Final KCC20 Open signed spend.');};
    if(typeof text!=='string'||text.length>2*1024*1024)fail();
    const {intent,build}=op,branch=build.stage==='kcc20_open_claim_public_build'?'claim':'refund';
    const review=await makeKcc20OpenSpendReview(k,kcc20ArtifactBytes,intent,build,build.unsignedTransaction);
    if(review.reviewHash!==expectedHash)fail();
    let signed,tx;
    try{signed=JSON.parse(text);}catch{fail();}
    const unsigned=JSON.parse(build.unsignedTransaction),count=branch==='claim'?build.plan.fundings.length+2:2;
    if(signed?.id!==review.transactionId||signed.inputs?.length!==count||
      signed.outputs?.length!==(branch==='claim'?4:2)||
      canonical(signed.outputs)!==canonical(unsigned.outputs)||
      signed.inputs[0].utxo?.covenantId!==build.assetCovenantId||
      signed.inputs.slice(1).some(input=>input.utxo?.covenantId!==null))fail();
    const witness=await buildKcc20OpenAuthorityWitness(k,kcc20ArtifactBytes,{
      assetCovenantId:build.assetCovenantId,amountRaw:build.amountRaw,
      extensionCommitmentHex:build.plan.extensionCommitmentHex,
      authorityOwnerHex:build.authorityOwnerHex,
      lockedHolderScriptPublicKey:build.lockedHolderScriptPublicKey,
      recipientOwnerHex:build.recipientOwnerHex,
      recipientHolderScriptPublicKey:build.recipientHolderScriptPublicKey});
    if(signed.inputs[0].signatureScript!==witness.signatureScript||
      witness.computeBudget!==build.tokenComputeBudget)fail();
    let authority;
    if(branch==='claim'){
      authority=buildKcc20OpenPolicyWitness(k,{redeemScriptHex:build.policyRedeemScriptHex,
        branch,recipientHolderScriptPublicKey:build.recipientHolderScriptPublicKey});
      if(signed.inputs.slice(2).some(input=>!/^41[0-9a-f]{128}01$/.test(input.signatureScript)))fail();
    }else{
      const matches=typeof signed.inputs[1].signatureScript==='string'?
        signed.inputs[1].signatureScript.match(/41[0-9a-f]{128}01/g):null;
      if(!matches||matches.length!==1)fail();
      authority=buildKcc20OpenPolicyWitness(k,{redeemScriptHex:build.policyRedeemScriptHex,
        branch,signatureScript:matches[0]});
    }
    if(signed.inputs[1].signatureScript!==authority)fail();
    const normalized=structuredClone(signed);normalized.inputs[0].utxo.covenantId=null;
    if(await transactionDigest(normalized)!==review.hashes[0])fail();
    try{tx=k.Transaction.deserializeFromSafeJSON(text);
      if(!k.updateTransactionMass(build.networkId,tx,1))fail();
      const mass=k.calculateTransactionMass(build.networkId,tx,1),minimum=k.calculateTransactionFee(build.networkId,tx,1);
      if(mass<=0n||mass>BigInt(build.mass)||BigInt(signed.storageMass)!==mass||minimum===undefined||
        BigInt(review.plannedFeeSompi)<minimum||
        branch==='claim'&&build.plan.fundings.length>1&&BigInt(review.plannedFeeSompi)<mass*100n||
        tx.serializeToSafeJSON()!==text)fail();
    }catch{fail();}finally{tx?.free();}
    return review;
  }
  async function saveOpenSpendSignature(op,body){
    const approval=authorized.get(op.id);
    if(op.status!=='prepared'||approval?.stage!==`kcc20_open_${op.build.stage.includes('claim')?'claim':'refund'}`||
      now()>approval.expiresAt||body.reviewHash!==approval.reviewHash)
      throw Error('Final KCC20 Open approval expired or is missing.');
    const checked=await recheckOpenSpend(op);
    if(checked.review.reviewHash!==approval.reviewHash)
      throw Error('Final KCC20 Open approved plan changed.');
    const review=await validateOpenSpendSignature(op,body.signedTransaction,approval.reviewHash);
    if (op.build.stage === 'kcc20_open_refund_public_build') {
      const fee = signedRefundFee(body.signedTransaction,review);
      if (fee.paid < fee.minimum) throw Error('Signed refund fee is below the relay minimum.');
    }
    makerGate(op.intent);
    op.phases.kcc20_open_spend_signed={status:'signed',transaction:body.signedTransaction,
      reviewHash:review.reviewHash,transactionId:review.transactionId,
      signedAt:new Date(now()).toISOString()};
    op.status='signed';save(op);authorized.delete(op.id);
    return {ok:true,stage:'kcc20_open_spend_signed',status:'signed',transactionId:review.transactionId};
  }
  async function submitOpenSpendOnce(op){
    const branch=op.build.stage==='kcc20_open_claim_public_build'?'claim':'refund';
    if(op.phases.kcc20_open_spend_submit)
      throw Error('Final KCC20 Open spend submission was already attempted. Check status.');
    const signed=op.phases.kcc20_open_spend_signed;
    if(op.status!=='signed'||signed?.status!=='signed')
      throw Error('Final KCC20 Open signed spend is unavailable.');
    await recheckOpenSpend(op);
    const review=await validateOpenSpendSignature(op,signed.transaction,signed.reviewHash);
    let refundRpc;
    if (branch === 'refund') {
      refundRpc = await rpcPool.get(op.intent.network);
      const estimate = await refundRpc.getFeeEstimate();
      const rate = estimate?.estimate?.normalBuckets?.[0]?.feerate;
      if (typeof rate!=='number' || !Number.isFinite(rate) || rate<=0)
        throw Error('Network fee estimate unavailable.');
      const fee = signedRefundFee(signed.transaction,review,op.build.plan.refundWireVersion ? rate : 100);
      if (fee.paid < fee.minimum) throw Error('Signed refund fee is below the relay minimum.');
      if (op.replaces) {
        const evidence = await refundProof(op,signed.transaction,refundRpc);
        if (evidence.status !== 'retryable' || evidence.transactionId !== signed.transactionId)
          throw Error('Replacement refund absence and both unspent lock inputs must be verified.');
      }
    }
    makerGate(op.intent);
    if(canonical(state.operation(op.id))!==canonical(op)||signed.transactionId!==review.transactionId)
      throw Error('Final KCC20 Open signed spend changed.');
    const phase={status:'submitting',transaction:signed.transaction,reviewHash:signed.reviewHash,
      transactionId:signed.transactionId,branch,txids:[signed.transactionId],
      attemptedAt:new Date(now()).toISOString(),...(branch==='refund'?{wireVersion:1}:{})};
    op.phases.kcc20_open_spend_submit=phase;op.status='submitting';save(op);
    let tx;try{
      const rpc=refundRpc??await rpcPool.get(op.intent.network);
      tx=branch==='refund'?refundWireTransaction(phase.transaction,phase.transactionId):
        k.Transaction.deserializeFromSafeJSON(phase.transaction);
      const reply=await rpc.submitTransaction({transaction:tx});
      if(reply?.transactionId!==phase.transactionId)
        throw Error('Final KCC20 Open spend submission identity differs.');
      phase.status='submitted';op.status='submitted';save(op);
      return {ok:true,stage:`kcc20_open_${branch}_submit_once`,status:'submitted',
        transactionId:phase.transactionId};
    }catch(error){
      phase.errorCode=openSpendSubmitErrorCode(error);
      phase.status='unknown';op.status='unknown';save(op);
      return {ok:true,stage:`kcc20_open_${branch}_submit_once`,status:'unknown',
        transactionId:phase.transactionId,errorCode:phase.errorCode};
    }finally{tx?.free();}
  }
  function openSpendSubmitErrorCode(error){
    const message=(typeof error==='string'?error:typeof error?.message==='string'?error.message:'')
      .slice(0,1024).toLowerCase();
    if(message==='final kcc20 open spend submission identity differs.')return 'RPC_ID_MISMATCH';
    if(/rpctransactioninput\.sig_op_count is inconsistent with transaction version 1/.test(message))return 'RPC_INPUT_VERSION';
    if(/script units exceeded|exceeded.*script.*budget/.test(message))return 'RPC_SCRIPT_BUDGET';
    if(/insufficient.*fee|fee.*(?:too low|below|minimum)|(?:transient|compute).*fee/.test(message))return 'RPC_FEE';
    if(/timed? out|deadline/.test(message))return 'RPC_TIMEOUT';
    if(/socket|websocket|disconnect|network|resolver|dns/.test(message))return 'RPC_UNAVAILABLE';
    if(/reject|orphan|missing|fee|invalid|not found|already spent/.test(message))return 'RPC_REJECTED';
    return 'RPC_UNKNOWN';
  }
  async function retryOpenRefund(op,approvedRefundId){
    if(op.build.stage!=='kcc20_open_refund_public_build')
      throw Error('Only a saved Final KCC20 refund can be retried.');
    if (refundChildren(op).length)
      throw Error('This refund is linked to a replacement.');
    refundAvailability.delete(op.id);
    const saved = await submittedRefund(op);
    const {phase, fee} = saved;
    if (op.replaces) {
      if (approvedRefundId!==saved.signed.transactionId)
        throw Error('Native approval for this saved refund is required.');
      return submitRefundWireRecovery(op,saved);
    }
    if (!['unknown','submitted'].includes(phase.status) ||
      (phase.wireVersion && hasLegacyRefundSigOp(phase.transaction)))
      throw Error('Saved Final KCC20 refund is unavailable for retry.');
    if (fee.paid >= fee.minimum) {
      const rpc = await rpcPool.get(op.intent.network);
      const evidence = await refundProof(op,phase.transaction,rpc);
      if (evidence.status === 'retryable' && evidence.transactionId === phase.transactionId &&
        canonical(state.operation(op.id)) === canonical(op) && !refundChildren(op).length) {
        makerGate(op.intent);
        return submitSavedRefundRetry(op,phase,rpc);
      }
      refundAvailability.delete(op.id);
      throw Error('Signed refund retry proof is unavailable. Check Refund Status.');
    }
    throw Error('Saved refund fee is below the relay minimum.');
  }
  async function submitRefundWireRecovery(op,saved) {
    const rpc=await rpcPool.get(op.intent.network);
    await verifyRefundWireRecovery(op,saved,rpc);
    makerGate(op.intent);
    if (canonical(state.operation(op.id))!==canonical(op))
      throw Error('Saved refund changed during recovery checks.');
    const {transactionId,transaction}=saved.signed;
    const tx=refundWireTransaction(transaction,transactionId);
    try {
      const attempt={status:'submitting',transactionId,wireVersion:1,attemptedAt:new Date(now()).toISOString()};
      op.phases.kcc20_open_refund_wire_attempt=attempt;
      op.status='submitting';
      save(op);
      try {
        const reply=await rpc.submitTransaction({transaction:tx});
        if (reply?.transactionId!==transactionId) throw Error('Final KCC20 Open spend submission identity differs.');
        attempt.status='submitted';
      } catch(error) {
        attempt.errorCode=openSpendSubmitErrorCode(error);
        attempt.status='unknown';
      }
      op.status=attempt.status;
      save(op);
      return {ok:true,stage:'kcc20_open_refund_retry_signed',status:attempt.status,
        transactionId,errorCode:attempt.errorCode??null};
    } finally {tx.free();}
  }
  async function submitSavedRefundRetry(op,phase,rpc) {
    refundAvailability.delete(op.id);
    phase.wireVersion=1;
    phase.retryCount=(phase.retryCount??0)+1;
    phase.retryAttemptedAt=new Date(now()).toISOString();
    phase.status='submitting';op.status='submitting';save(op);
    let tx;try{
      tx=refundWireTransaction(phase.transaction,phase.transactionId);
      const reply=await rpc.submitTransaction({transaction:tx});
      if(reply?.transactionId!==phase.transactionId)
        throw Error('Final KCC20 Open spend submission identity differs.');
      phase.status='submitted';op.status='submitted';phase.errorCode=null;save(op);
      return {ok:true,stage:'kcc20_open_refund_retry_signed',status:'submitted',
        transactionId:phase.transactionId};
    }catch(error){
      phase.errorCode=openSpendSubmitErrorCode(error);
      phase.status='unknown';op.status='unknown';save(op);
      return {ok:true,stage:'kcc20_open_refund_retry_signed',status:'unknown',
        transactionId:phase.transactionId,errorCode:phase.errorCode};
    }finally{tx?.free();}
  }
  async function statusOpenSpend(op){
    const branch=op.build.stage==='kcc20_open_claim_public_build'?'claim':'refund';
    if (op.replaces) {
      const parent = loadKcc20Status(op.replaces);
      if (!linkedRefunds(parent,op) || refundChildren(parent).length !== 1)
        throw Error('Linked original refund is unavailable.');
      const original = await statusOpenSpend(parent);
      if (original.status === 'accepted') return original;
    }
    const phase=op.phases.kcc20_open_spend_submit;
    if(!phase)return {ok:true,stage:`kcc20_open_${branch}_status`,status:op.status,
      transactionId:op.phases.kcc20_open_spend_signed?.transactionId??null};
    if(phase.status==='accepted')return {ok:true,stage:`kcc20_open_${branch}_status`,
      status:'accepted',transactionId:phase.transactionId};
    const signed=op.phases.kcc20_open_spend_signed;
    if(phase.transaction!==signed?.transaction||phase.reviewHash!==signed?.reviewHash||
      phase.transactionId!==signed?.transactionId||phase.branch!==branch)
      throw Error('Final KCC20 Open saved spend submission changed.');
    const review=await validateOpenSpendSignature(op,phase.transaction,phase.reviewHash);
    if(review.transactionId!==phase.transactionId)
      throw Error('Final KCC20 Open saved spend submission changed.');
    let rpc;
    if(branch==='refund')try{rpc=await rpcPool.get(op.intent.network);}catch{}
    const evidence=await reconcileKcc20OpenSpend({k,network:op.intent.network,
      text:phase.transaction,branch,fetchImpl:recoveryFetch,rpc});
    loadKcc20Status(op.id);
    if(evidence.status==='accepted'&&evidence.transactionId===phase.transactionId){
      phase.status='accepted';phase.acceptedAt=new Date(now()).toISOString();
      op.status='complete';save(op);
      return {ok:true,stage:`kcc20_open_${branch}_status`,status:'accepted',
        transactionId:phase.transactionId};
    }
    if(branch==='refund'){
      const wireAttempt=op.phases.kcc20_open_refund_wire_attempt;
      const lastAttempt=wireAttempt??phase;
      let status = evidence.status === 'pending' ? 'pending' : lastAttempt.status;
      let feeDetail;
      refundAvailability.delete(op.id);
      if (evidence.status === 'retryable' && ['unknown','submitted'].includes(phase.status) &&
        !op.replaces && !refundChildren(op).length &&
        !(phase.wireVersion && hasLegacyRefundSigOp(phase.transaction))) {
        const fee = signedRefundFee(phase.transaction,review);
        status = fee.paid < fee.minimum ? 'replacement_required' : 'retryable';
        refundAvailability.set(op.id,status);
        if (status === 'replacement_required')
          feeDetail = {feeSompi:fee.paid.toString(),minimumFeeSompi:fee.minimum.toString()};
      }
      if (evidence.status==='retryable' && canRecoverRefundWire(op,phase)) {
        try {
          await verifyRefundWireRecovery(op,{phase,signed,review},rpc,evidence);
          status='wire_retryable';
          refundAvailability.set(op.id,status);
          feeDetail={feeSompi:review.plannedFeeSompi};
        } catch {}
      }
      return {ok:true,stage:'kcc20_open_refund_status',status,
        transactionId:phase.transactionId,errorCode:lastAttempt.errorCode??null,...feeDetail};
    }
    return {ok:true,stage:`kcc20_open_${branch}_status`,status:phase.status,
      transactionId:phase.transactionId};
  }
  async function review(review,transactions){
    fields(review,['operationId','walletId','network','stage','source','to','token','requestedAmount','useMax','paymentSompi','changeSompi','feeSompi','depositSompi','p2shAddress','transactions','outpoints','hashes','reviewHash']);
    const op=load(review.operationId);
    if(op.intent.token.startsWith('KCC20:'))throw Error('Final KCC20 signing review is not enabled.');
    if(['complete','cancelled'].includes(op.status))throw Error('Operation is already closed.');
    if(!Array.isArray(transactions)||transactions.some(t=>typeof t!=='string'||t.length>2*1024*1024))throw Error('Invalid transaction review.');
    if(op.intent.token==='KAS'&&review.stage!=='kas')throw Error('Unexpected review stage.');
    if(op.intent.token!=='KAS'){
      if(!['krc_commit','krc_reveal'].includes(review.stage))throw Error('Unexpected review stage.');
      const vault=state.vault(op.intent.walletId);if(!vault)throw Error('Import and unlock the matching encrypted keyfile first.');
      const script=makeKrcScript(k,vault.publicKey,op.build.payloadJson,op.build.networkId);
      try{if(script.p2shAddress!==review.p2shAddress)throw Error('KRC20 deposit address does not match the wallet payload.');}finally{script.script.free();}
      if(review.stage==='krc_reveal'&&!op.phases.krc_commit_submit?.result)throw Error('KRC20 commit has not been submitted.');
    }
    const expected=await makeReview(k,transactions,op.intent,{stage:review.stage,p2shAddress:review.p2shAddress});
    if(review.stage==='krc_reveal'){
      validateCommitEntry(k,op.commitEntry,op.phases.krc_commit_submit.transactions);
      const point=op.commitEntry.outpoint;
      if(expected.outpoints.length!==1||expected.outpoints[0]!==point.transactionId+':'+point.index)throw Error('Unexpected KRC20 commit output.');
    }
    if(canonical(expected)!==canonical(review))throw Error('Displayed transaction review differs from the actual transactions.');
    const completedCommit=review.stage==='krc_commit'?op.phases.krc_commit_submit:null;
    const reuseCommit=completedCommit?.status==='submitted'&&completedCommit.result?.ok===true;
    if(reuseCommit){
      const savedHashes=await Promise.all(completedCommit.transactions.map(transactionDigest));
      if(canonical(savedHashes)!==canonical(expected.hashes))throw Error('Saved commit differs from the resumed plan.');
    }
    let displayed=expected;
    if(op.intent.token!=='KAS'){
      if(!op.tokenMetadata){op.tokenMetadata=await checkedMetadata(op.intent);save(op);}
      const display=tokenDisplay(op.tokenMetadata,op.intent.network,op.intent.token,op.intent.amount);
      if(op.intent.tokenDecimals!==undefined&&display.decimals!==op.intent.tokenDecimals)throw Error('Token decimals changed. Refresh holdings before sending.');
      displayed={...expected,tokenDisplay:display};
    }
    if(op.intent.token==='KAS')await checkKasInputs(op.intent,expected.outpoints);
    const accepted=reuseCommit||await approve(displayed);gate(op.intent);
    if(accepted&&op.intent.token==='KAS')await checkKasInputs(op.intent,expected.outpoints);
    if(['complete','cancelled'].includes(state.operation(op.id)?.status))throw Error('Operation is already closed.');
    if(!accepted){op.status=Object.keys(op.phases).length?'interrupted':'cancelled';save(op);return {approved:false,reviewHash:review.reviewHash};}
    authorized.set(op.id,{hashes:review.hashes,stage:review.stage,expiresAt:now()+5*60*1000,reviewHash:review.reviewHash});
    return {approved:true,reviewHash:review.reviewHash};
  }
  async function submit(op,stage,txs){
    const approval=authorized.get(op.id),expectedStage=stage==='submit'?'kas':stage==='krc_commit_submit'?'krc_commit':'krc_reveal';
    if(!approval||approval.stage!==expectedStage||now()>approval.expiresAt)throw Error('Transaction approval expired or is missing.');
    if(!Array.isArray(txs)||txs.length!==approval.hashes.length||txs.some(t=>typeof t!=='string'||t.length>2*1024*1024))throw Error('Invalid signed transaction batch.');
    const hashes=await Promise.all(txs.map(transactionDigest));
    if(canonical(hashes)!==canonical(approval.hashes))throw Error('Signed transaction differs from the reviewed plan.');
    for(const text of txs){
      const parsed=JSON.parse(text);if(parsed.inputs.some(i=>!i.signatureScript))throw Error('Unsigned input cannot be submitted.');
      const tx=k.Transaction.deserializeFromSafeJSON(text);try{if(!k.updateTransactionMass(op.build.networkId,tx))throw Error('Signed transaction exceeds standard mass.');}finally{tx.free();}
    }
    const previous=op.phases[stage];
    if(previous?.result)return previous.result;
    if(previous&&!resumeAllowed.has(op.id))throw Error('Submission status is uncertain. Use Resume to retry the saved transaction only.');
    if(previous&&canonical(previous.hashes)!==canonical(hashes))throw Error('Cannot replace an uncertain transaction.');
    const phase=previous||{status:'prepared',transactions:txs,hashes,txids:[],next:0};
    if(!Number.isInteger(phase.next)||phase.next<0||phase.next>phase.transactions.length)throw Error('Saved transaction progress is invalid.');
    if(canonical(await Promise.all(phase.transactions.map(transactionDigest)))!==canonical(hashes))throw Error('Saved transaction differs from the reviewed plan.');
    const expectedIds=phase.transactions.map(text=>savedTransaction(k,text,op.intent.network).safe.id);
    if(!Array.isArray(phase.txids)||canonical(phase.txids)!==canonical(expectedIds.slice(0,phase.next)))throw Error('Saved transaction progress is invalid.');
    if(phase.expectedIds&&canonical(phase.expectedIds)!==canonical(expectedIds))throw Error('Saved transaction identity changed.');
    phase.expectedIds=expectedIds;phase.evidence??={};
    const kasOutpoints=expectedStage==='kas' ? phase.transactions.map(text=>
      JSON.parse(text).inputs.map(input=>input.transactionId+':'+input.index)) : null;
    if(kasOutpoints)await checkKasInputs(op.intent,kasOutpoints.slice(phase.next).flat());
    op.phases[stage]=phase;op.status='submitting';save(op); // Persist exact bytes before any network submission.
    const rpc=await rpcPool.get(op.intent.network);
    for(let index=phase.next;index<phase.transactions.length;index++){
      phase.status='submitting';phase.next=index;save(op);gate(op.intent);
      if(previous){
        const evidence=await reconcileTransaction({k,rpc,network:op.intent.network,text:phase.transactions[index],fetchImpl:recoveryFetch});
        phase.evidence[index]={...evidence,checkedAt:new Date(now()).toISOString()};gate(op.intent);
        if(['accepted','pending'].includes(evidence.status)){
          phase.txids[index]=expectedIds[index];phase.next=index+1;save(op);continue;
        }
        if(evidence.status!=='retryable'){
          phase.status='unknown';op.status='unknown';save(op);
          throw Error('Submission result is uncertain. Saved transaction retained; do not start another payment.');
        }
      }
      if(kasOutpoints)await checkKasInputs(op.intent,kasOutpoints[index]);
      const tx=k.Transaction.deserializeFromSafeJSON(phase.transactions[index]);
      try{
        const result=await rpc.submitTransaction({transaction:tx});
        if(!/^[0-9a-f]{64}$/.test(result?.transactionId)||result.transactionId!==JSON.parse(phase.transactions[index]).id)throw Error('Submission response did not identify the transaction.');
        phase.txids[index]=result.transactionId;phase.next=index+1;save(op);
      }catch{
        phase.status='unknown';op.status='unknown';save(op);
        throw Error('Submission result is uncertain. Saved transaction retained; do not start another payment.');
      }finally{tx.free();}
    }
    phase.status='submitted';phase.result={ok:true,stage,txid:phase.txids.at(-1),txids:phase.txids,
      ...(stage==='krc_commit_submit'?{commitTxids:phase.txids}:stage==='krc_reveal_submit'?{revealTxids:phase.txids}:{})};
    op.status=stage==='krc_commit_submit'?'commit_submitted':'complete';save(op);authorized.delete(op.id);return phase.result;
  }
  async function statusKas(id){
    const op=state.operation(id),phase=op?.phases?.submit;
    if(op?.intent?.token!=='KAS'||op.build?.stage!=='build'||op.status!=='complete'||
       !['submitted','accepted'].includes(phase?.status)||phase.result?.stage!=='submit'||
       !Array.isArray(phase.transactions)||!phase.transactions.length||!Array.isArray(phase.txids)||
       phase.transactions.length!==phase.txids.length||phase.next!==phase.txids.length)
      throw Error('No saved KAS submission to check.');
    const {network,walletId,address}=op.intent;
    if(current(network,walletId).address!==address)throw Error('The saved KAS wallet identity changed.');
    if(phase.status==='accepted')return {status:'accepted'};
    const accepted=await confirmKasTransactions({k,rpcPool,network,transactions:phase.transactions,
      txids:phase.txids,fetchImpl:recoveryFetch});
    if(!accepted)return {status:'pending'};
    phase.status='accepted';
    phase.acceptedAt=new Date(now()).toISOString();
    save(op);
    return {status:'accepted'};
  }
  async function stage(id,body,approvedRefundId){
    const lockId = state.operation(id)?.replaces ?? id;
    if(inFlight.has(lockId))throw Error('This operation is already running.');
    inFlight.add(lockId);
    try{
      if(body?.stage==='kas_status'){
        fields(body,['stage']);
        return await statusKas(id);
      }
      const spendBuild=state.operation(id)?.build?.stage;
      if(['kcc20_open_refund_public_build','kcc20_open_claim_public_build'].includes(spendBuild)){
        const branch=spendBuild==='kcc20_open_claim_public_build'?'claim':'refund';
        if(!body||![`kcc20_open_${branch}_recheck`,`kcc20_open_${branch}_authorize`,
          `kcc20_open_${branch}_save_signed`,`kcc20_open_${branch}_submit_once`,
          `kcc20_open_${branch}_status`,...(branch==='refund'?['kcc20_open_refund_retry_signed']:[])].includes(body.stage))
          throw Error('Final KCC20 Open spend stage is unavailable.');
        const op=body.stage.endsWith('status')?loadKcc20Status(id):load(id);
        fields(body,['stage','token','amountRaw','kasPriceSompi','authorityCarrierSompi','makerLockTransactionId'],
          body.stage.endsWith('save_signed')?['signedTransaction','reviewHash']:[]);
        if(['token','amountRaw','kasPriceSompi','authorityCarrierSompi','makerLockTransactionId']
          .some(key=>body[key]!==op.intent[key]))throw Error('Final KCC20 Open spend request changed.');
        if(body.stage.endsWith('recheck'))return await recheckOpenSpend(op);
        if(body.stage.endsWith('authorize'))return await authorizeOpenSpend(op);
        if(body.stage.endsWith('submit_once'))return await submitOpenSpendOnce(op);
        if(body.stage.endsWith('status'))return await statusOpenSpend(op);
        if(body.stage==='kcc20_open_refund_retry_signed')return await retryOpenRefund(op,approvedRefundId);
        return await saveOpenSpendSignature(op,body);
      }
      if(state.operation(id)?.build?.stage==='kcc20_open_maker_public_build'){
        if(!body||!['kcc20_open_maker_recheck','kcc20_open_maker_authorize',
          'kcc20_open_maker_save_signed','kcc20_open_maker_submit_once','kcc20_open_maker_status'].includes(body.stage))
          throw Error('Final KCC20 Open stage is unavailable.');
        const op=loadMaker(id,{statusOnly:body.stage==='kcc20_open_maker_status'});
        fields(body,['stage','token','holderOutpoint','amountRaw','kasPriceSompi','authorityCarrierSompi'],
          body.stage==='kcc20_open_maker_save_signed'?['signedTransaction','reviewHash']:[]);
        if(['token','holderOutpoint','amountRaw','kasPriceSompi','authorityCarrierSompi'].some(key=>body[key]!==op.intent[key]))
          throw Error('Final KCC20 Open request changed.');
        if(body.stage==='kcc20_open_maker_recheck')return await recheckMaker(op);
        if(body.stage==='kcc20_open_maker_authorize')return await authorizeMaker(op);
        if(body.stage==='kcc20_open_maker_save_signed')return await saveMakerSignature(op,body);
        if(body.stage==='kcc20_open_maker_submit_once')return await submitMakerOnce(op);
        return await statusMaker(op);
      }
      const op=body?.stage==='kcc20_status'?loadKcc20Status(id):load(id);
      if(op.intent.token.startsWith('KCC20:')){
        if(!body||!['kcc20_recheck','kcc20_authorize','kcc20_save_signed','kcc20_submit_once','kcc20_status'].includes(body.stage))
          throw Error('Final KCC20 signing and submission are not enabled.');
        fields(body,['stage','token','to','amount'],body.stage==='kcc20_save_signed'?['signedTransaction','reviewHash']:[]);
        if(body.token!==op.intent.token||body.to!==op.intent.to||body.amount!==op.intent.amount)
          throw Error('Operation request changed.');
        if(body.stage==='kcc20_recheck')return await recheckKcc20PublicPlan(op);
        if(body.stage==='kcc20_authorize')return await authorizeKcc20(op);
        if(body.stage==='kcc20_save_signed')return await saveKcc20Signature(op,body);
        if(body.stage==='kcc20_submit_once')return await submitKcc20Once(op);
        return await statusKcc20(op);
      }
      if(['complete','cancelled'].includes(op.status))throw Error('Operation is already closed.');
      const required=['stage','token','to','amount'];
      const allowed={build:['use_max'],krc_commit_build:[],submit:['signed_txs'],krc_commit_submit:['signed_txs'],
        krc_reveal_submit:['signed_txs'],krc_reveal_wait:['p2shAddress','commitTxids']};
      if(!body||!Object.hasOwn(allowed,body.stage))throw Error('Unsupported wallet stage.');fields(body,required,allowed[body.stage]);
      if(body.token!==op.intent.token||body.to!==op.intent.to||body.amount!==op.intent.amount)throw Error('Operation request changed.');
      if(['build','krc_commit_build'].includes(body.stage)){
        if(body.stage!==op.build.stage||!!body.use_max!==op.intent.useMax)throw Error('Build request changed.');
        if(op.intent.token==='KAS')await checkKasInputs(op.intent,op.build.entries.map(normalSendOutpointKeyFromReference));
        return op.build;
      }
      if(['submit','krc_commit_submit','krc_reveal_submit'].includes(body.stage))return await submit(op,body.stage,body.signed_txs);
      if(op.intent.token==='KAS'||!op.phases.krc_commit_submit?.result)throw Error('No submitted KRC20 commit.');
      const expected=op.phases.krc_commit_submit.result.commitTxids;
      if(canonical(body.commitTxids)!==canonical(expected))throw Error('Commit identity changed.');
      const vault=state.vault(op.intent.walletId),script=makeKrcScript(k,vault.publicKey,op.build.payloadJson,op.build.networkId);
      try{if(script.p2shAddress!==body.p2shAddress)throw Error('Commit destination changed.');}finally{script.script.free();}
      const commitTransactions=op.phases.krc_commit_submit.transactions;
      if(op.commitEntry){validateCommitEntry(k,op.commitEntry,commitTransactions);return {ok:true,stage:'krc_reveal_wait',commitEntry:op.commitEntry};}
      const rpc=await rpcPool.get(op.intent.network);
      for(let attempt=0;attempt<30;attempt++){
        const utxos=await rpc.getUtxosByAddresses({addresses:[body.p2shAddress]});
        const match=(utxos.entries||[]).find(e=>expected.includes(e.outpoint.transactionId)&&String(e.amount)==='30000000');
        if(match){validateCommitEntry(k,safeEntry(match),commitTransactions);op.commitEntry=safeEntry(match);save(op);return {ok:true,stage:'krc_reveal_wait',commitEntry:op.commitEntry};}
        await sleep(1000);
      }
      op.status='interrupted';save(op);throw Error('Commit output is not available yet. Resume this saved operation later.');
    }finally{inFlight.delete(lockId);}
  }
  // These are existing check-only stages. They can record chain acceptance
  // for an exact saved transaction, and do not submit it.
  async function recheckUnresolved(walletId) {
    for (const op of unresolved(walletId)) {
      const {token, to, amount, amountRaw, kasPriceSompi, authorityCarrierSompi,
        holderOutpoint, makerLockTransactionId} = op.intent;
      const phases = op.phases ?? {};
      try {
        if (phases.kcc20_open_maker_submit)
          await stage(op.id,{stage:'kcc20_open_maker_status',token,holderOutpoint,amountRaw,kasPriceSompi,authorityCarrierSompi});
        else if (phases.kcc20_open_spend_submit) {
          const branch = op.build.stage === 'kcc20_open_claim_public_build' ? 'claim' : 'refund';
          await stage(op.id,{stage:'kcc20_open_'+branch+'_status',token,amountRaw,kasPriceSompi,authorityCarrierSompi,makerLockTransactionId});
        } else if (phases.kcc20_submit)
          await stage(op.id,{stage:'kcc20_status',token,to,amount});
      } catch { /* Unknown evidence keeps the saved operation reserved. */ }
    }
  }
  function openRecovery(walletId) {
    return unresolved(walletId).filter(op => /^kcc20_open_(maker|claim|refund)_public_build$/.test(op.build?.stage))
      .map(op => ({
        type: op.build.stage.split('_')[2], status: op.status,
        canCheck: Boolean(op.phases?.kcc20_open_maker_submit || op.phases?.kcc20_open_spend_submit)
      }));
  }
  return Object.freeze({begin,beginKcc20OpenMaker,beginKcc20OpenRefund:query=>beginKcc20OpenRefund(query),replaceKcc20OpenRefund,beginKcc20OpenClaim,review,stage,
    recheckUnresolved,openRecovery,
    async kcc20OpenSources(network,id,token){
      const wallet=current(network,id),vault=state.vault(id);
      if(!/^KCC20:[0-9a-f]{64}$/.test(token)||!vault?.publicKey||
        vault.address!==wallet.address||vault.network!==network||!appJournal||
        !(kcc20ArtifactBytes instanceof Uint8Array))
        throw Error('Final KCC20 Open public holder sources are unavailable.');
      const holdings=await readKnownKcc20Holdings({k,journal:appJournal,rpcPool,
        artifactBytes:kcc20ArtifactBytes,network,walletId:id,address:wallet.address,
        publicKey:vault.publicKey,operations:knownKcc20Operations(network),now:now(),recoveryFetch});
      current(network,id);
      const row=holdings.rows.find(item=>item.assetCovenantId===token.slice(6));
      if(!row?.verification?.startsWith('live-')||row.amountRaw===null)
        throw Error('Final KCC20 Open holder is not live verified.');
      const sources=holdings.sources.filter(item=>item.assetCovenantId===token.slice(6))
        .map(item=>({holderOutpoint:item.holder.outpoint.transactionId+':'+item.holder.outpoint.index,
          amountRaw:item.holder.amountRaw})).sort((a,b)=>a.holderOutpoint.localeCompare(b.holderOutpoint));
      if(!sources.length)throw Error('Final KCC20 Open holder source is unavailable.');
      return {row:{id:row.id,assetCovenantId:row.assetCovenantId,symbol:row.symbol,
        name:row.name,decimals:row.decimals,verification:row.verification},sources};
    },
    async tokenMetadata(network,id,token){current(network,id);if(String(token).startsWith('KCC20:'))throw Error('Final KCC20 metadata is read from the accepted Deploy.');const result=await checkedMetadata({network,token});current(network,id);return result;},
    async balance(network,addr){address(addr,network);const rpc=await rpcPool.get(network);const r=await rpc.getBalanceByAddress({address:addr});return String(r.balance);},
    async estimate(query){const intent=requestIntent(query);gate(intent);if(intent.token.startsWith('KCC20:')){const result=await build(intent);gate(intent);return {kind:'estimated',feeSompi:result.feeSompi,useMax:false};}if(intent.token!=='KAS')return {kind:'minimum_kas_required',minimumKasRequiredKas:'0.33'};
      const result=await build(intent);
      await checkKasInputs(intent,result.entries.map(normalSendOutpointKeyFromReference));
      return {kind:'estimated',feeSompi:result.estimates.reduce((sum,r)=>sum+BigInt(r.feeSompi),0n).toString(),useMax:intent.useMax};},
    async kcc20Max(network,id,token){
      const wallet=current(network,id),vault=state.vault(id);
      if(typeof token!=='string'||!/^KCC20:[0-9a-f]{64}$/.test(token)||!vault?.publicKey||vault.address!==wallet.address||vault.network!==network||!appJournal||!(kcc20ArtifactBytes instanceof Uint8Array))
        throw Error('Final KCC20 public MAX is unavailable.');
      const holdings=await readKnownKcc20Holdings({k,journal:appJournal,rpcPool,artifactBytes:kcc20ArtifactBytes,network,walletId:id,address:wallet.address,publicKey:vault.publicKey,operations:knownKcc20Operations(network),now:now(),recoveryFetch});
      current(network,id);
      const row=holdings.rows.find(item=>item.assetCovenantId===token.slice(6));
      if(!row||!row.verification?.startsWith('live-')||row.amountRaw===null)throw Error('Final KCC20 holder is not currently verified.');
      const amounts=holdings.sources.filter(item=>item.assetCovenantId===token.slice(6)).map(item=>BigInt(item.holder.amountRaw));
      const largest=amounts.reduce((a,b)=>a>b?a:b,0n);
      if(largest<=0n||largest>BigInt(row.amountRaw))throw Error('Final KCC20 holder is not currently verified.');
      return largest.toString();
    },
    async max(network,id){const wallet=current(network,id),rpc=await rpcPool.get(network),networkId=network==='mainnet'?'mainnet':'testnet-10';
      const entries=(await rpc.getUtxosByAddresses({addresses:[wallet.address]})).entries||[];
      const filtered=await exclude({networkId,address:wallet.address,entries});return filtered.entries.reduce((sum,e)=>sum+BigInt(e.amount),0n).toString();},
    resume(id){const op=load(id);if(['complete','cancelled'].includes(op.status))throw Error('Operation is already closed.');
      if(op.intent.token.startsWith('KCC20:')){
        if(op.status!=='prepared'||Object.keys(op.phases).length)throw Error('Final KCC20 signed operation must use Submit Once or Check Status.');
        return op.intent;
      }
      op.intent.whitelist=state.whitelist(op.intent.walletId);op.intent.createdAt=new Date(now()).toISOString();resumeAllowed.add(id);save(op);return op.intent;},
    cancel(id){const op=load(id);if(Object.keys(op.phases).length)throw Error('Submitted or uncertain transactions must be resumed, not discarded.');op.status='cancelled';save(op);authorized.delete(id);},
    status(walletId){return state.operations(walletId).filter(op=>!['kcc20_open_maker_public_build','kcc20_open_claim_public_build','kcc20_open_refund_public_build'].includes(op.build?.stage)).map(op=>({id:op.id,status:op.status,token:op.intent.token,to:op.intent.to,amount:op.intent.amount,
      phases:Object.fromEntries(Object.entries(op.phases).map(([stage,p])=>[stage,{status:p.status,txids:p.txids}]))}));},
    makerStatus(walletId){return state.operations(walletId).filter(op=>op.build?.stage==='kcc20_open_maker_public_build')
      .map(op=>({id:op.id,status:op.status,token:op.intent.token,holderOutpoint:op.intent.holderOutpoint,
        amountRaw:op.intent.amountRaw,transactionId:op.phases.kcc20_open_maker_signed?.transactionId??null}));},
    openSpendStatus(walletId){return state.operations(walletId).filter(op=>
      ['kcc20_open_claim_public_build','kcc20_open_refund_public_build'].includes(op.build?.stage))
      .map(op=>({id:op.id,status:['unknown','submitted','retryable'].includes(op.status) ?
        (refundAvailability.get(op.id) ?? op.phases.kcc20_open_refund_wire_attempt?.status ??
          op.phases.kcc20_open_spend_submit?.status ?? op.status) : op.status,
        ...(op.replaces ? {replaces:op.replaces} : {}),
        branch:op.build.stage==='kcc20_open_claim_public_build'?'claim':'refund',
        token:op.intent.token,amountRaw:op.intent.amountRaw,
        makerLockTransactionId:op.intent.makerLockTransactionId,
        transactionId:op.phases.kcc20_open_spend_signed?.transactionId??null}));},
    cancelMaker(id){const op=loadMaker(id);if(Object.keys(op.phases).length)throw Error('Signed Final KCC20 Open maker lock cannot be discarded.');
      op.status='cancelled';save(op);authorized.delete(id);},
    dispose:()=>rpcPool.close?.()
  });
}
