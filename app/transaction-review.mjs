// Decode the actual SDK transactions before approval. This module never holds keys.
import {assembleKcc20OneInputTransfer,assembleKcc20OpenMakerLock,
  assembleKcc20OpenBuyerClaim,assembleKcc20OpenMakerRefund} from './kcc20-program.mjs';
export function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
export function unsignedMeaning(safe){
  const tx=typeof safe==='string'?JSON.parse(safe):structuredClone(safe);
  delete tx.id;delete tx.storageMass; // SDK-derived values; fee and standard mass are checked separately.
  for(const input of tx.inputs||[])delete input.signatureScript;
  return tx;
}
export async function digest(value){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(typeof value==='string'?value:canonical(value)));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
}
export const transactionDigest=safe=>digest(unsignedMeaning(safe));
const raw=value=>{if(!/^\d{1,40}$/.test(String(value)))throw Error('Invalid transaction amount.');return BigInt(value);};
export function inspectTransactions(k,transactions,intent,{stage,p2shAddress=''}){
  if(!Array.isArray(transactions)||!transactions.length||transactions.length>100)throw Error('Invalid transaction batch.');
  const source=intent.address,networkId=intent.network==='mainnet'?'mainnet':'testnet-10';
  const payTo=stage==='krc_commit'?p2shAddress:stage==='krc_reveal'?source:intent.to;
  if(!k.Address.validate(source)||!k.Address.validate(payTo))throw Error('Invalid review address.');
  if(source===intent.to)throw Error('Destination must differ from the sending wallet.');
  let fees=0n,payment=0n,change=0n;const seen=new Set(),outpoints=[],items=[];
  const parsedTransactions=transactions.map(t=>typeof t==='string'?JSON.parse(t):t);
  const spentInBatch=new Set(parsedTransactions.flatMap(tx=>tx.inputs.map(i=>i.transactionId+':'+i.index)));
  for(const tx of parsedTransactions){
    if(tx.version!==0||!/^0+$/.test(tx.subnetworkId)||String(tx.lockTime)!=='0'||String(tx.gas)!=='0'||tx.payload)
      throw Error('Unexpected transaction type or payload.');
    if(!Array.isArray(tx.inputs)||!tx.inputs.length||!Array.isArray(tx.outputs)||!tx.outputs.length)throw Error('Incomplete transaction.');
    let inputTotal=0n,outputTotal=0n;
    for(const input of tx.inputs){
      const key=input.transactionId+':'+input.index;
      if(!/^[0-9a-f]{64}$/.test(input.transactionId)||!Number.isInteger(input.index)||input.index<0||seen.has(key))throw Error('Invalid or repeated transaction input.');
      seen.add(key);outpoints.push(key);
      if(!input.utxo||input.utxo.covenantId)throw Error('Covenant inputs are not ordinary wallet inputs.');
      const address=k.addressFromScriptPublicKey(input.utxo.scriptPublicKey,networkId);
      try{if(address?.toString()!==(stage==='krc_reveal'?p2shAddress:source))throw Error('Transaction input does not belong to this wallet operation.');}
      finally{address?.free();}
      inputTotal+=raw(input.utxo.amount);
    }
    for(const [outputIndex,output] of tx.outputs.entries()){
      if(output.covenant)throw Error('Unexpected covenant output.');
      const address=k.addressFromScriptPublicKey(output.scriptPublicKey,networkId);let to;
      try{to=address?.toString();}finally{address?.free();}
      const value=raw(output.value);outputTotal+=value;
      if(spentInBatch.has(tx.id+':'+outputIndex)){if(to!==source)throw Error('Unexpected intermediate destination.');}
      else if(to===payTo)payment+=value;
      else if(to===source)change+=value;
      else throw Error('Unexpected transaction destination.');
    }
    const fee=inputTotal-outputTotal;if(fee<0n)throw Error('Transaction spends more than its inputs.');
    fees+=fee;items.push({feeSompi:fee.toString(),inputs:tx.inputs.length,outputs:tx.outputs.length});
  }
  if(stage==='kas'){
    const expected=k.kaspaToSompi(intent.amount);
    if(expected===undefined||expected<=0n)throw Error('Invalid send amount.');
    if(intent.useMax){if(payment+fees!==expected||change!==0n)throw Error('MAX payment does not match the approved input total.');}
    else if(payment!==expected)throw Error('Recipient amount differs from the requested amount.');
  }else if(stage==='krc_commit'){
    if(payment!==30000000n)throw Error('KRC20 deposit differs from the OMA transfer amount.');
  }else if(stage==='krc_reveal'){
    if(transactions.length!==1||payment+fees!==30000000n)throw Error('KRC20 reveal does not return the expected deposit.');
  }else throw Error('Unsupported signing stage.');
  return {operationId:intent.id,walletId:intent.walletId,network:intent.network,stage,source,to:intent.to,
    token:intent.token,requestedAmount:intent.amount,useMax:intent.useMax===true,paymentSompi:payment.toString(),
    changeSompi:change.toString(),feeSompi:fees.toString(),depositSompi:stage==='krc_commit'?'30000000':null,
    p2shAddress,transactions:items,outpoints};
}
// A reveal may spend only the exact output retained from this operation's signed commit.
export function validateCommitEntry(k,entry,transactions){
  const outpoint=entry?.outpoint;
  if(!outpoint||!Number.isInteger(outpoint.index)||outpoint.index<0||!Array.isArray(transactions))throw Error('Unexpected KRC20 commit output.');
  const tx=transactions.map(t=>typeof t==='string'?JSON.parse(t):t).find(t=>t.id===outpoint.transactionId);
  const output=tx?.outputs?.[outpoint.index];
  if(!output||String(output.value)!=='30000000'||String(entry.amount)!==String(output.value)||entry.isCoinbase)throw Error('Unexpected KRC20 commit output.');
  // RPC returns {version,script}; safe transaction JSON encodes both as hex.
  // Decode the saved output with the pinned SDK; compare the actual version and script bytes.
  const actual=entry.scriptPublicKey;
  if(typeof actual==='string'){
    if(typeof output.scriptPublicKey!=='string'||actual.toLowerCase()!==output.scriptPublicKey.toLowerCase())throw Error('Unexpected KRC20 commit output.');
  }else{
    let decoded,outputs,expected;
    try{
      decoded=k.Transaction.deserializeFromSafeJSON(JSON.stringify(tx));outputs=decoded.outputs;expected=outputs[outpoint.index].scriptPublicKey;
      if(!actual||actual.version!==expected.version||typeof actual.script!=='string'||actual.script.toLowerCase()!==expected.script.toLowerCase())throw Error('Unexpected KRC20 commit output.');
    }finally{expected?.free();outputs?.forEach(o=>o.free());decoded?.free();}
  }
}
export async function makeReview(k,transactions,intent,context){
  const summary=inspectTransactions(k,transactions,intent,context);
  const hashes=await Promise.all(transactions.map(transactionDigest));
  return {...summary,hashes,reviewHash:await digest({summary,hashes})};
}

// Final KCC20 has a covenant input and version-1 successor outputs. It cannot
// use the ordinary KAS/KRC20 inspector above. This is an unsigned, public-only
// qualifier; a later signer must recheck live outpoints and signed mass/fee.
export async function makeKcc20UnsignedReview(k,artifactBytes,intent,build,candidateText){
  const fail=()=>{throw Error('Final KCC20 review differs from the saved public plan.');};
  const source=build?.sourceProof,holder=source?.holder,funding=build?.fundingProof;
  const multiFunding=Array.isArray(build?.fundingProofs),fundings=multiFunding?build.fundingProofs:[funding];
  if(!k||!(artifactBytes instanceof Uint8Array)||!intent||!build||build.stage!=='kcc20_public_build'||
    typeof intent.token!=='string'||!/^KCC20:[0-9a-f]{64}$/.test(intent.token)||intent.useMax!==false||
    source?.assetCovenantId!==intent.token.slice(6)||source?.network!==intent.network||
    source?.walletId!==intent.walletId||source?.address!==intent.address||
    typeof source?.publicKey!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(source.publicKey)||
    source.publicKey.slice(2)!==holder?.ownerHex||
    build.networkId!==(intent.network==='mainnet'?'mainnet':'testnet-10')||
    typeof build.unsignedTransaction!=='string'||build.unsignedTransaction.length>2*1024*1024||
    typeof candidateText!=='string'||candidateText.length>2*1024*1024)fail();
  let publicKey,xonly;
  try{
    publicKey=new k.PublicKey(source.publicKey);xonly=publicKey.toXOnlyPublicKey();
    if(xonly.toString().toLowerCase()!==holder.ownerHex)fail();
  }catch{fail();}finally{xonly?.free();publicKey?.free();}
  const rebuilt=await assembleKcc20OneInputTransfer(k,artifactBytes,{
    network:intent.network,assetCovenantId:source.assetCovenantId,holder,
    ...(multiFunding?{fundings}:{funding}),
    senderAddress:intent.address,recipientAddress:intent.to,sendRaw:intent.amount,feeRate:build.feeRate});
  let saved,actual,expected;
  try{saved=JSON.parse(build.unsignedTransaction);actual=JSON.parse(candidateText);expected=JSON.parse(rebuilt.unsignedTransaction);}
  catch{fail();}
  if(canonical(saved)!==canonical(expected)||canonical(unsignedMeaning(actual))!==canonical(unsignedMeaning(expected))||
    actual.id!==expected.id||actual.storageMass!==expected.storageMass||
    !Array.isArray(actual.inputs)||actual.inputs.some(input=>input.signatureScript!=='')||
    canonical(build.tokenInput)!==canonical(rebuilt.tokenInput)||
    canonical(build.tokenOutputs)!==canonical(rebuilt.tokenOutputs)||
    build.feeSompi!==rebuilt.feeSompi||build.changeSompi!==rebuilt.changeSompi||
    build.mass!==rebuilt.mass||build.computeBudget!==rebuilt.computeBudget)fail();
  const fundingSompi=fundings.reduce((sum,item)=>sum+BigInt(item.amountSompi),0n).toString();
  const inputKas=BigInt(holder.carrierSompi)+BigInt(fundingSompi);
  const outputKas=actual.outputs.reduce((sum,output)=>sum+BigInt(output.value),0n);
  const fee=inputKas-outputKas;
  if(fee<=0n||fee.toString()!==rebuilt.feeSompi)fail();
  const holderOutputs=rebuilt.tokenOutputs.length;
  const summary={operationId:intent.id,walletId:intent.walletId,network:intent.network,stage:'kcc20_transfer',
    source:intent.address,to:intent.to,token:intent.token,assetCovenantId:source.assetCovenantId,
    requestedRaw:intent.amount,sourceRaw:holder.amountRaw,
    recipientRaw:rebuilt.tokenOutputs[0].amountRaw,
    holderChangeRaw:holderOutputs===2?rebuilt.tokenOutputs[1].amountRaw:'0',
    sourceCarrierSompi:holder.carrierSompi,fundingSompi,
    recipientCarrierSompi:String(actual.outputs[0].value),
    holderChangeCarrierSompi:holderOutputs===2?String(actual.outputs[1].value):'0',
    successorCarrierSompi:actual.outputs.slice(0,holderOutputs).reduce((sum,output)=>sum+BigInt(output.value),0n).toString(),
    walletKasChangeSompi:String(actual.outputs.at(-1).value),plannedFeeSompi:fee.toString(),
    transactionId:actual.id,inputs:actual.inputs.length,outputs:actual.outputs.length,
    outpoints:actual.inputs.map(input=>input.transactionId+':'+input.index),
    ...(multiFunding?{fundingCount:fundings.length}: {})};
  const hashes=[await transactionDigest(candidateText)];
  return {...summary,hashes,reviewHash:await digest({summary,hashes})};
}

// Public maker-lock review. The signing worker receives the same exact plan;
// live holder and funding checks are the responsibility of its future caller.
export async function makeKcc20OpenMakerReview(k,artifactBytes,intent,build,candidateText){
  const fail=()=>{throw Error('Final KCC20 Open maker lock differs from the reviewed public plan.');};
  const source=build?.sourceProof,holder=source?.holder,fundings=build?.fundingProofs;
  if(!k||!(artifactBytes instanceof Uint8Array)||!intent||!build||build.stage!=='kcc20_open_maker_public_build'||
    typeof intent.id!=='string'||!intent.id||typeof intent.walletId!=='string'||!intent.walletId||
    !['mainnet','testnet'].includes(intent.network)||!/^KCC20:[0-9a-f]{64}$/.test(intent.token)||
    source?.assetCovenantId!==intent.token.slice(6)||source?.network!==intent.network||
    source?.walletId!==intent.walletId||source?.address!==intent.address||
    typeof source?.publicKey!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(source.publicKey)||
    !Array.isArray(fundings)||fundings.length<1||fundings.length>8||
    build.networkId!==(intent.network==='mainnet'?'mainnet':'testnet-10')||
    !/^[1-9][0-9]*$/.test(intent.amountRaw)||!/^[1-9][0-9]*$/.test(holder?.amountRaw)||
    BigInt(intent.amountRaw)>BigInt(holder.amountRaw)||
    intent.kasPriceSompi!==build.kasPriceSompi||
    intent.authorityCarrierSompi!==build.authorityCarrierSompi||
    typeof build.unsignedTransaction!=='string'||build.unsignedTransaction.length>2*1024*1024||
    typeof candidateText!=='string'||candidateText.length>2*1024*1024)fail();
  let publicKey,xonly;
  try{
    publicKey=new k.PublicKey(source.publicKey);xonly=publicKey.toXOnlyPublicKey();
    if(xonly.toString().toLowerCase()!==holder.ownerHex)fail();
  }catch{fail();}finally{xonly?.free();publicKey?.free();}
  let rebuilt,saved,actual,expected;
  try{
    rebuilt=await assembleKcc20OpenMakerLock(k,artifactBytes,{
      network:intent.network,assetCovenantId:source.assetCovenantId,holder,
      fundings,makerAddress:intent.address,kasPriceSompi:intent.kasPriceSompi,
      authorityCarrierSompi:intent.authorityCarrierSompi,feeRate:build.feeRate,
      ...(intent.amountRaw===holder.amountRaw?{}:{amountRaw:intent.amountRaw})});
    saved=JSON.parse(build.unsignedTransaction);actual=JSON.parse(candidateText);
    expected=JSON.parse(rebuilt.unsignedTransaction);
  }catch{fail();}
  if(canonical(saved)!==canonical(expected)||canonical(unsignedMeaning(actual))!==canonical(unsignedMeaning(expected))||
    actual.id!==expected.id||actual.storageMass!==expected.storageMass||
    !Array.isArray(actual.inputs)||actual.inputs.some(input=>input.signatureScript!=='')||
    actual.inputs.length!==fundings.length+1||actual.outputs?.length!==(build.tokenChangeRaw?4:3)||
    ['assetCovenantId','amountRaw','holderOutpoint','lockedHolderScriptPublicKey',
      'authorityScriptPublicKey','authorityOwnerHex','authorityCarrierSompi',
      'policyRedeemScriptHex','policySha256','kasPriceSompi','feeSompi','changeSompi',
      'mass','computeBudget',...(build.tokenChangeRaw?['tokenChangeRaw','tokenChangeScriptPublicKey']:[])].some(
        key=>canonical(build[key])!==canonical(rebuilt[key]))||
    Boolean(build.tokenChangeRaw)!==Boolean(rebuilt.tokenChangeRaw))fail();
  const fundingSompi=fundings.reduce((sum,item)=>sum+BigInt(item.amountSompi),0n);
  const inputKas=BigInt(holder.carrierSompi)+fundingSompi;
  const outputKas=actual.outputs.reduce((sum,output)=>sum+BigInt(output.value),0n);
  const fee=inputKas-outputKas;
  if(fee<=0n||fee.toString()!==rebuilt.feeSompi)fail();
  const summary={operationId:intent.id,walletId:intent.walletId,network:intent.network,
    stage:'kcc20_open_maker_lock',source:intent.address,token:intent.token,
    assetCovenantId:source.assetCovenantId,amountRaw:intent.amountRaw,
    ...(build.tokenChangeRaw?{sourceAmountRaw:holder.amountRaw,holderChangeRaw:build.tokenChangeRaw}:{}),
    kasPriceSompi:rebuilt.kasPriceSompi,authorityCarrierSompi:rebuilt.authorityCarrierSompi,
    authorityOwnerHex:rebuilt.authorityOwnerHex,policySha256:rebuilt.policySha256,
    holderCarrierSompi:holder.carrierSompi,fundingSompi:fundingSompi.toString(),
    makerKasChangeSompi:rebuilt.changeSompi,plannedFeeSompi:fee.toString(),
    transactionId:actual.id,inputs:actual.inputs.length,outputs:actual.outputs.length,
    outpoints:actual.inputs.map(input=>input.transactionId+':'+input.index)};
  const hashes=[await transactionDigest(candidateText)];
  return {...summary,hashes,reviewHash:await digest({summary,hashes})};
}

// Public-only qualification for the two mutually exclusive spends of one
// maker lock. Live acceptance and UTXO freshness belong to the later runtime.
export async function makeKcc20OpenSpendReview(k,artifactBytes,intent,build,candidateText){
  const fail=()=>{throw Error('Final KCC20 Open spend differs from the reviewed public plan.');};
  const branch=build?.stage==='kcc20_open_claim_public_build'?'claim':
    build?.stage==='kcc20_open_refund_public_build'?'refund':null;
  const plan=build?.plan;
  if(!k||!(artifactBytes instanceof Uint8Array)||!branch||!intent||!build||!plan||
    typeof intent.id!=='string'||!intent.id||typeof intent.walletId!=='string'||!intent.walletId||
    !['mainnet','testnet'].includes(intent.network)||!/^KCC20:[0-9a-f]{64}$/.test(intent.token)||
    intent.network!==plan.network||intent.token.slice(6)!==plan.assetCovenantId||
    intent.amountRaw!==plan.amountRaw||intent.kasPriceSompi!==plan.kasPriceSompi||
    intent.authorityCarrierSompi!==plan.authorityCarrierSompi||
    intent.address!==(branch==='claim'?plan.buyerAddress:plan.makerAddress)||
    branch==='claim'&&intent.recipientAddress!==plan.recipientAddress||
    typeof candidateText!=='string'||candidateText.length>2*1024*1024||
    typeof build.unsignedTransaction!=='string'||build.unsignedTransaction.length>2*1024*1024)fail();
  let rebuilt,saved,actual,expected;
  try{
    rebuilt=await (branch==='claim'?assembleKcc20OpenBuyerClaim:assembleKcc20OpenMakerRefund)(
      k,artifactBytes,plan);
    if(canonical(Object.keys(build).sort())!==canonical([...Object.keys(rebuilt),'stage','plan'].sort())||
      Object.keys(rebuilt).some(key=>canonical(build[key])!==canonical(rebuilt[key])))fail();
    saved=JSON.parse(build.unsignedTransaction);actual=JSON.parse(candidateText);
    expected=JSON.parse(rebuilt.unsignedTransaction);
  }catch{fail();}
  if(canonical(saved)!==canonical(expected)||
    canonical(unsignedMeaning(actual))!==canonical(unsignedMeaning(expected))||
    actual.id!==expected.id||actual.storageMass!==expected.storageMass||
    !Array.isArray(actual.inputs)||actual.inputs.some(input=>input.signatureScript!=='')||
    actual.inputs.length!==(branch==='claim'?plan.fundings.length+2:2)||
    actual.outputs?.length!==(branch==='claim'?4:2))fail();
  const inputs=branch==='claim'?plan.fundings.reduce((sum,item)=>sum+BigInt(item.amountSompi),
    BigInt(rebuilt.holderCarrierSompi)+BigInt(rebuilt.authorityCarrierSompi)):
    BigInt(rebuilt.holderCarrierSompi)+BigInt(rebuilt.authorityCarrierSompi);
  const outputs=actual.outputs.reduce((sum,item)=>sum+BigInt(item.value),0n),fee=inputs-outputs;
  if(fee<=0n||fee.toString()!==rebuilt.feeSompi)fail();
  const summary={operationId:intent.id,walletId:intent.walletId,network:intent.network,
    stage:branch==='claim'?'kcc20_open_claim':'kcc20_open_refund',source:intent.address,
    makerAddress:plan.makerAddress,recipientAddress:branch==='claim'?plan.recipientAddress:plan.makerAddress,
    token:intent.token,assetCovenantId:plan.assetCovenantId,amountRaw:plan.amountRaw,
    makerLockTransactionId:rebuilt.makerLockTransactionId,policySha256:rebuilt.policySha256,
    kasPriceSompi:rebuilt.kasPriceSompi,authorityCarrierSompi:rebuilt.authorityCarrierSompi,
    holderCarrierSompi:rebuilt.holderCarrierSompi,plannedFeeSompi:fee.toString(),
    changeSompi:rebuilt.changeSompi,transactionId:actual.id,
    inputs:actual.inputs.length,outputs:actual.outputs.length,
    outpoints:actual.inputs.map(input=>input.transactionId+':'+input.index)};
  const hashes=[await transactionDigest(candidateText)];
  return {...summary,hashes,reviewHash:await digest({summary,hashes})};
}
