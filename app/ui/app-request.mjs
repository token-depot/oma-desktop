// Public, versioned KRC20 app protocol. No key material or arbitrary signing API.
import {canonical,digest} from './transaction-review.mjs';
import {D_STABLECOINS_PROFILE,inspectDStablecoinRequest,verifyDStablecoinResult} from './d-stablecoins-request.mjs';
import {inspectOfferRequest,OFFER_PROFILE,offerSignatureScript} from './offer-request.mjs';
import {makeKrcScript} from './engine/krc-script.mjs';
import {KCC20_DEPLOY_PROFILE,inspectKcc20DeployRequest,verifyKcc20DeployResult} from './kcc20-deploy-request.mjs';
import {KCC20_ISSUE_PROFILE,inspectKcc20IssueRequest,verifyKcc20IssueResult} from './kcc20-issue-request.mjs';
import {KCC20_BURN_PROFILE,inspectKcc20BurnRequest,verifyKcc20BurnResult} from './kcc20-burn-request.mjs';
import {KCC20_OWNERSHIP_PROFILE,inspectKcc20OwnershipRequest,verifyKcc20OwnershipResult} from './kcc20-ownership-request.mjs';
import {PROGRAMMABLE_KAS_PROFILE,inspectProgrammableKasRequest,verifyProgrammableKasResult} from './programmable-kas-request.mjs';
export const PROFILE='oma-krc20-inscription-v1';
const fail=()=>{throw Error('Invalid app signing request.');};
export function exact(v,keys){if(!v||Object.getPrototypeOf(v)!==Object.prototype||Object.keys(v).sort().join(',')!==[...keys].sort().join(','))fail();}
const amount=(s,zero=false)=>{if(typeof s!=='string'||!(/^(0|[1-9][0-9]{0,38})$/).test(s)||(!zero&&s==='0'))fail();return BigInt(s);};
const hash=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const net=r=>r.network==='mainnet'?'mainnet':'testnet-10';
function address(k,s,n){if(typeof s!=='string'||s.length>100||!s.startsWith(n==='mainnet'?'kaspa:':'kaspatest:')||!k.Address.validate(s))fail();}
export function appPayload(k,r){
 if(typeof r.payloadJson!=='string'||r.payloadJson.length>2048)fail();let a;try{a=JSON.parse(r.payloadJson);}catch{fail();}
 if(!a||a.p!=='krc-20')fail();
 if(a.op==='issue'||a.op==='burn'){
  exact(a,a.op==='issue'?['p','op','ca','amt','to']:['p','op','ca','amt']);if(!hash(a.ca))fail();amount(a.amt);if(a.to)address(k,a.to,r.network);
 }else if(a.op==='chown'){
  exact(a,['p','op','ca','to']);if(!hash(a.ca))fail();address(k,a.to,r.network);
 }else if(a.op==='deploy'){
  const optional=['pre','to'].filter(n=>Object.hasOwn(a,n));exact(a,['p','op','mod','name','max','dec',...optional]);
  if(a.mod!=='issue'||typeof a.name!=='string'||!/^[A-Z]{4,6}$/.test(a.name)||typeof a.dec!=='string'||!/^(0|[1-9]|1[0-8])$/.test(a.dec))fail();
  const max=amount(a.max,true),pre=a.pre===undefined?0n:amount(a.pre,true);if(max>0n&&pre>max||pre>0n&&!a.to)fail();if(a.to)address(k,a.to,r.network);
 }else throw Error('Unsupported app signing operation.');
 return a;
}
export function transaction(k,text,allowNoOutputs=false,allowMakerSignature=false){
 if(typeof text!=='string'||text.length>262144)fail();let tx;try{tx=JSON.parse(text);}catch{fail();}
 exact(tx,['id','version','inputs','outputs','subnetworkId','lockTime','gas','storageMass','payload']);
 if(!hash(tx.id)||tx.version!==0||tx.subnetworkId!=='0'.repeat(40)||tx.lockTime!=='0'||tx.gas!=='0'||tx.payload!=='')fail();
 amount(tx.storageMass,true);
 if(!Array.isArray(tx.inputs)||!tx.inputs.length||tx.inputs.length>64||!Array.isArray(tx.outputs)||!allowNoOutputs&&!tx.outputs.length||tx.outputs.length>64)fail();
 for(const [index,i] of tx.inputs.entries()){
  exact(i,['transactionId','index','sequence','sigOpCount','computeBudget','signatureScript','utxo']);
  if(!hash(i.transactionId)||!Number.isSafeInteger(i.index)||i.index<0||i.index>65535||i.sequence!=='0'||i.sigOpCount!==1||i.computeBudget!==0||(!(allowMakerSignature&&index===0)&&i.signatureScript!==''||allowMakerSignature&&index===0&&(typeof i.signatureScript!=='string'||!/^[0-9a-f]{130,20000}$/.test(i.signatureScript))))fail();
  exact(i.utxo,['address','amount','scriptPublicKey','blockDaaScore','isCoinbase','covenantId']);
  if(i.utxo.address!==null||i.utxo.covenantId!==null||typeof i.utxo.isCoinbase!=='boolean'||typeof i.utxo.scriptPublicKey!=='string'||!/^[0-9a-f]{4,20000}$/.test(i.utxo.scriptPublicKey))fail();
  amount(i.utxo.amount);amount(i.utxo.blockDaaScore,true);
 }
 for(const o of tx.outputs){exact(o,['value','scriptPublicKey','covenant']);amount(o.value);if(o.covenant!==null||typeof o.scriptPublicKey!=='string'||!/^[0-9a-f]{4,20000}$/.test(o.scriptPublicKey))fail();}
 const decoded=k.Transaction.deserializeFromSafeJSON(text);try{decoded.finalize();if(decoded.id!==tx.id)fail();}finally{decoded.free();}return tx;
}
export async function inspectAppRequest(k,r,{now=Date.now(),allowExpired=false,parentResult=null,allowSavedRevealRecovery=false,artifactBytes=null}={}){
 if(r?.profile===D_STABLECOINS_PROFILE){
  if(parentResult)fail();
  return inspectDStablecoinRequest(k,r,{now,allowExpired});
 }
 if(r?.profile===PROGRAMMABLE_KAS_PROFILE){
  if(parentResult)fail();
  return inspectProgrammableKasRequest(k,r,{now,allowExpired});
 }
 if(r?.profile===KCC20_OWNERSHIP_PROFILE){
  if(parentResult||!artifactBytes)fail();
  const review=await inspectKcc20OwnershipRequest(k,r,artifactBytes,{now,allowExpired});
  return {...review,requestHash:await digest(r),requestId:r.requestId,operationId:r.operationId,stage:r.stage,
   origin:r.origin,payload:{op:'chown',to:r.newOwnerAddress,ca:r.assetCovenantId}};
 }
 if(r?.profile===KCC20_BURN_PROFILE){
  if(parentResult||!artifactBytes)fail();
  const review=await inspectKcc20BurnRequest(k,r,artifactBytes,{now,allowExpired});
  return {...review,requestHash:await digest(r),requestId:r.requestId,operationId:r.operationId,stage:r.stage,
   origin:r.origin,payload:{op:review.cancellation?'cancel_burn':'burn',ca:r.assetCovenantId,
    amt:review.cancellation?r.token.remainderAmountRaw:r.token.burnAmountRaw}};
 }
 if(r?.profile===KCC20_ISSUE_PROFILE){
  if(parentResult||!artifactBytes)fail();
  const review=await inspectKcc20IssueRequest(k,r,artifactBytes,{now,allowExpired});
  return {...review,requestHash:await digest(r),requestId:r.requestId,operationId:r.operationId,stage:r.stage,
   origin:r.origin,payload:{op:'issue',to:r.recipientAddress,ca:r.assetCovenantId,amt:r.token.issueAmountRaw}};
 }
 if(r?.profile===KCC20_DEPLOY_PROFILE){
  if(parentResult||!artifactBytes)fail();
  const review=await inspectKcc20DeployRequest(k,r,artifactBytes,{now,allowExpired});
  return {...review,requestHash:await digest(r),requestId:r.requestId,operationId:r.operationId,stage:r.stage,
   origin:r.origin,payload:{op:'deploy'},feeSompi:review.feeSompi,changeSompi:review.changeSompi};
 }
 if(r?.profile==='oma-krc20-direct-offer-v1'){
  const {inspectDirectRequest}=await import('./direct-offer-request.mjs');let authorization=null;
  if(r.stage==='direct_buy'){
   const a=r.authorization;exact(a,['request','result','parentResult']);
   if(a.request?.profile!==r.profile||a.request.stage!=='direct_authorize'||a.request.origin!==r.origin||a.request.network!==r.network||canonical(a.request.terms)!==canonical(r.terms))fail();
   if(!a.parentResult?.request||a.parentResult.request.stage!=='direct_commit'||a.parentResult.request.profile!==r.profile)fail();
   await verifyAppResult(k,a.parentResult.request,a.parentResult.result);
   await inspectAppRequest(k,a.request,{now:a.request.createdAt,parentResult:a.parentResult});
   await verifyAppResult(k,a.request,a.result);
   authorization={terms:a.request.terms,network:a.request.network,payloadJson:a.request.payloadJson,transaction:a.result.transactions[0]};
  }else if(Object.hasOwn(r,'authorization'))fail();
  if(Object.hasOwn(r,'renewal')){
   exact(r.renewal,['offerId','request','result']);const a=r.renewal.request;
   if(r.stage!=='direct_authorize'||!a||a.stage!=='direct_authorize'||Object.hasOwn(a,'renewal')||typeof r.renewal.offerId!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(r.renewal.offerId))fail();
   for(const field of ['kind','version','profile','operationId','stage','origin','network','source','publicKey','payloadJson','depositSompi','maxFeeSompi','transactions','parent'])if(canonical(a[field])!==canonical(r[field]))fail();
   if(r.requestId===a.requestId||!a.terms.expiresAt||r.terms.expiresAt<=a.terms.expiresAt||r.terms.expiresAt<=r.createdAt||r.terms.expiresAt-r.createdAt>604800000||canonical({...a.terms,expiresAt:r.terms.expiresAt})!==canonical(r.terms))fail();
   await inspectAppRequest(k,a,{now:a.createdAt,parentResult});await verifyAppResult(k,a,r.renewal.result);
  }
  if(parentResult)await verifyAppResult(k,parentResult.request,parentResult.result);
  return inspectDirectRequest(k,r,{now:allowExpired?r.createdAt:now,parentResult,authorization,allowSavedRevealRecovery});
 }
 if(r?.profile===OFFER_PROFILE)return inspectOfferRequest(k,r,{now,allowExpired,parentResult,allowSavedRevealRecovery});
 exact(r,['kind','version','profile','requestId','operationId','stage','origin','network','createdAt','expiresAt','source','publicKey','payloadJson','depositSompi','maxFeeSompi','transactions','parent']);
 if(r.kind!=='oma-app-request'||r.version!==1||r.profile!==PROFILE||!uuid(r.requestId)||!uuid(r.operationId)||!['commit','reveal'].includes(r.stage)||!['mainnet','testnet'].includes(r.network))fail();
 if(typeof r.origin!=='string'||r.origin.length>160)fail();let origin;try{origin=new URL(r.origin);}catch{fail();}
 if(origin.origin!==r.origin||origin.username||origin.password||!(origin.protocol==='https:'||origin.protocol==='http:'&&['127.0.0.1','127.0.0.2','localhost'].includes(origin.hostname)))fail();
 if(!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||r.createdAt<0||r.expiresAt<=r.createdAt||r.expiresAt-r.createdAt>30*60*1000||r.createdAt>now+60000)throw Error('App request is expired or has an invalid clock.');
 address(k,r.source,r.network);if(typeof r.publicKey!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(r.publicKey))fail();
 const pub=new k.PublicKey(r.publicKey),derived=pub.toAddress(net(r));try{if(derived.toString()!==r.source)fail();}finally{derived.free();pub.free();}
 const payload=appPayload(k,r);
 // Expiry blocks new commitments. A saved app reveal can finish its exact signed
 // parent only after full binding validation and a fresh desktop review/input proof.
 if(!allowExpired&&r.expiresAt<=now&&!(allowSavedRevealRecovery&&r.stage==='reveal'&&['issue','burn','deploy','chown'].includes(payload.op)&&parentResult?.result))throw Error('App request is expired or has an invalid clock.');
 const deposit=amount(r.depositSompi),ceiling=amount(r.maxFeeSompi);
 if(payload.op!=='deploy'&&deposit!==30000000n||payload.op==='deploy'&&deposit<100000000000n)fail();
 // Consolidation is intentionally withheld until its intermediate input proofs are implemented.
 if(!Array.isArray(r.transactions)||r.transactions.length!==1)throw Error('Unsupported app transaction batch; use a single funding transaction.');
 const tx=transaction(k,r.transactions[0],r.stage==='reveal'&&payload.op==='deploy'),{script,p2shAddress}=makeKrcScript(k,r.publicKey,r.payloadJson,net(r));
 let totalIn=0n,totalOut=0n,payment=0n,change=0n;const seen=new Set();
 try{
  for(const [index,i] of tx.inputs.entries()){
   const id=i.transactionId+':'+i.index;if(seen.has(id))fail();seen.add(id);totalIn+=amount(i.utxo.amount);
   const a=k.addressFromScriptPublicKey(i.utxo.scriptPublicKey,net(r));try{if(a?.toString()!==(r.stage==='reveal'&&index===0?p2shAddress:r.source))fail();}finally{a?.free();}
  }
  for(const o of tx.outputs){const value=amount(o.value);totalOut+=value;const a=k.addressFromScriptPublicKey(o.scriptPublicKey,net(r));
   try{if(r.stage==='commit'&&a?.toString()===p2shAddress)payment+=value;else if(a?.toString()===r.source)change+=value;else fail();}finally{a?.free();}}
  const fee=totalIn-totalOut;if(fee<=0n||fee>ceiling||r.stage==='commit'&&payment!==deposit)fail();
  if(r.stage==='commit'){if(r.parent!==null)fail();}
  else{
   exact(r.parent,['requestId','requestHash','transactionId','index']);
   if(!uuid(r.parent.requestId)||!hash(r.parent.requestHash)||!hash(r.parent.transactionId)||!Number.isSafeInteger(r.parent.index)||r.parent.index<0)fail();
   if(!parentResult)throw Error('App reveal requires its locally saved signed commit.');
   const {request:previous,result}=parentResult;
   if(previous.stage!=='commit'||previous.operationId!==r.operationId||previous.payloadJson!==r.payloadJson||previous.source!==r.source||previous.network!==r.network||previous.publicKey!==r.publicKey||previous.origin!==r.origin||previous.depositSompi!==r.depositSompi||previous.requestId!==r.parent.requestId||await digest(previous)!==r.parent.requestHash||result.requestHash!==r.parent.requestHash)fail();
   if(!Array.isArray(result.transactions)||result.transactions.length!==1)fail();
   const committed=JSON.parse(result.transactions[0]),o=committed.outputs[r.parent.index],i=tx.inputs[0];
   if(committed.id!==r.parent.transactionId||i.transactionId!==committed.id||i.index!==r.parent.index||!o||o.value!==r.depositSompi||i.utxo.amount!==o.value||i.utxo.scriptPublicKey!==o.scriptPublicKey||i.utxo.isCoinbase)fail();
   if(payload.op==='deploy'&&fee<100000000000n)fail();
  }
  return {requestHash:await digest(r),requestId:r.requestId,operationId:r.operationId,stage:r.stage,network:r.network,origin:r.origin,source:r.source,payload,feeSompi:fee.toString(),depositSompi:r.depositSompi,changeSompi:change.toString(),p2shAddress,redeemScript:script.toString(),outpoints:[...seen]};
 }finally{script.free();}
}
export const resultMessage=async(requestHash,transactions)=>'OMA desktop app result v1\n'+requestHash+'\n'+await digest(transactions);
export async function verifyAppResult(k,request,result,{artifactBytes=null,now=Date.now()}={}){
 if(request?.profile===D_STABLECOINS_PROFILE)return verifyDStablecoinResult(k,request,result,{now});
 if(request?.profile===PROGRAMMABLE_KAS_PROFILE)return verifyProgrammableKasResult(k,request,result,{now});
 if(request?.profile===KCC20_OWNERSHIP_PROFILE){if(!artifactBytes)fail();return verifyKcc20OwnershipResult(k,request,result,artifactBytes,{now});}
 if(request?.profile===KCC20_BURN_PROFILE){if(!artifactBytes)fail();return verifyKcc20BurnResult(k,request,result,artifactBytes,{now});}
 if(request?.profile===KCC20_ISSUE_PROFILE){if(!artifactBytes)fail();return verifyKcc20IssueResult(k,request,result,artifactBytes,{now});}
 if(request?.profile===KCC20_DEPLOY_PROFILE){if(!artifactBytes)fail();return verifyKcc20DeployResult(k,request,result,artifactBytes,{now});}
 exact(result,['kind','version','requestId','requestHash','transactions','attestation']);
 if(result.kind!=='oma-app-result'||result.version!==1||result.requestId!==request.requestId||result.requestHash!==await digest(request)||!Array.isArray(result.transactions)||result.transactions.length!==request.transactions.length||typeof result.attestation!=='string'||!/^[0-9a-f]{128}$/.test(result.attestation))fail();
 const direct=request.profile==='oma-krc20-direct-offer-v1',offer=request.profile===OFFER_PROFILE;
 for(let n=0;n<result.transactions.length;n++){
  const text=result.transactions[n];if(typeof text!=='string'||text.length>262144)fail();const signed=JSON.parse(text),unsigned=JSON.parse(request.transactions[n]);
  if(!Array.isArray(signed.inputs)||signed.inputs.length!==unsigned.inputs.length)fail();
  for(let i=0;i<signed.inputs.length;i++){
   const signature=signed.inputs[i].signatureScript;if(typeof signature!=='string'||!/^[0-9a-f]{100,20000}$/.test(signature))fail();
   if((offer&&request.stage==='offer_buy'||direct&&request.stage==='direct_buy')&&i===0){if(signature!==unsigned.inputs[i].signatureScript)fail();}
   else {
    if(offer&&['offer_list','offer_authorize','offer_cancel'].includes(request.stage)||direct&&request.stage==='direct_authorize'){
     const {makeKrcScript}=await import('./engine/krc-script.mjs');const {script}=makeKrcScript(k,request.publicKey,request.payloadJson,net(request));
     try{if(!/^41[0-9a-f]{128}84/.test(signature)||signature!==offerSignatureScript(k,signature.slice(2,130),script.toString()))fail();}finally{script.free();}
    }else if((offer||direct)&&!/^41[0-9a-f]{128}01$/.test(signature))fail();
    signed.inputs[i].signatureScript='';
   }
  }
  // Storage mass is SDK-derived after signatures; all spending fields and scripts stay exact.
  signed.storageMass=unsigned.storageMass;
  if(canonical(signed)!==canonical(unsigned))throw Error('App signed transaction differs from its stored plan.');
  const tx=k.Transaction.deserializeFromSafeJSON(text);try{tx.finalize();if(tx.id!==unsigned.id)fail();const fee=k.calculateTransactionFee(net(request),tx);const total=unsigned.inputs.reduce((s,i)=>s+BigInt(i.utxo.amount),0n)-unsigned.outputs.reduce((s,o)=>s+BigInt(o.value),0n);if(!(offer&&request.stage==='offer_authorize'||direct&&request.stage==='direct_authorize')&&(fee===undefined||total<fee))throw Error('App signed transaction fee is below the SDK minimum.');}finally{tx.free();}
 }
 if(!k.verifyMessage({message:await resultMessage(result.requestHash,result.transactions),signature:result.attestation,publicKey:request.publicKey}))throw Error('App result public-key attestation is invalid.');
 return result;
}
