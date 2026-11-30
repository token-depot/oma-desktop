// Native buyer claim and maker refund for a verified public Final KCC20 Open lock.
// The chain runtime owns construction, review, signatures and one-time submission.
import {inspectFinalKcc20OpenOffer,verifyFinalKcc20OpenOffer} from './final-kcc20-open-offer.mjs';

const plain=value=>value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype;
const offerId=value=>typeof value==='string'&&/^[0-9a-f]{24}$/.test(value);

export function createFinalOpenSpendCoordinator({chain,state,queue,registry,appSigning,k,artifactBytes,confirm}){
 function selected(network,id){
  if(!['mainnet','testnet'].includes(network)||typeof id!=='string'||registry.list(network).activeId!==id)
   throw Error('Select the matching wallet first.');
  const identity=appSigning.publicIdentity({network,id});
  if(!identity?.address||!identity.publicKey)throw Error('Unlock the matching wallet first.');
  return identity;
 }
 function savedFor(id,packetId,branch){
  return state.operations(id).filter(op=>op.offerId===packetId&&
   op.build?.stage===`kcc20_open_${branch}_public_build`&&op.status!=='cancelled');
 }
 function activeRefund(rows){
  if(rows.length<2)return rows[0];
  const parent=rows.find(row=>!row.replaces);
  const child=rows.find(row=>row.replaces===parent?.id);
  if(rows.length!==2||!parent||!child||
   (parent.makerLockTransactionId??parent.intent?.makerLockTransactionId)!==
    (child.makerLockTransactionId??child.intent?.makerLockTransactionId))
   throw Error('Saved refund history needs review.');
  return parent.status==='complete'?parent:child;
 }
 function stageBody(op,stage){
  const {token,amountRaw,kasPriceSompi,authorityCarrierSompi,makerLockTransactionId}=op.intent;
  return {stage,token,amountRaw,kasPriceSompi,authorityCarrierSompi,makerLockTransactionId};
 }
 function bind(intent,packet,branch){
  const op=state.operation(intent.id);
  if(!op||op.status!=='prepared'||op.build?.stage!==`kcc20_open_${branch}_public_build`||
   op.intent.makerLockTransactionId!==packet.lock.transactionId)
   throw Error('Saved Final KCC20 Open spend differs from the offer.');
  op.offerId=packet.offerId;
  state.putOperation(op);
  return {operationId:intent.id,intent,offerId:packet.offerId};
 }
 async function claim({network,id,offerText}){
  const identity=selected(network,id);
  if(typeof offerText!=='string'||Buffer.byteLength(offerText)>512*1024)
   throw Error('Invalid Final KCC20 Open public offer file.');
  let packet;try{packet=inspectFinalKcc20OpenOffer(JSON.parse(offerText));}
  catch{throw Error('Invalid Final KCC20 Open public offer file.');}
  if(packet.networkId!==(network==='mainnet'?'mainnet':'testnet-10')||packet.maker.address===identity.address)
   throw Error('Use a different wallet on the offer’s network.');
  await verifyFinalKcc20OpenOffer(k,artifactBytes,packet);
  selected(network,id);
  const prior=savedFor(id,packet.offerId,'claim');
  if(prior.length>1)throw Error('Multiple saved claims exist for this offer.');
  if(prior.length===1)return {operationId:prior[0].id,intent:prior[0].intent,offerId:packet.offerId};
  const intent=await chain.beginKcc20OpenClaim({network,id,token:`KCC20:${packet.token.assetCovenantId}`,
   makerLockTransaction:packet.lock.transaction,amountRaw:packet.token.amountRaw,
   extensionCommitmentHex:packet.token.extensionCommitmentHex,makerAddress:packet.maker.address,
   kasPriceSompi:packet.kasPriceSompi,authorityCarrierSompi:packet.authorityCarrierSompi});
  selected(network,id);
  return bind(intent,packet,'claim');
 }
 async function refund({network,id,offerId:packetId}){
  const identity=selected(network,id);
  if(!offerId(packetId))throw Error('Invalid Final KCC20 Open offer ID.');
  const record=queue.get(packetId);
  if(!record||record.walletId!==id||record.network!==network||record.maker!==identity.address)
   throw Error('This Final KCC20 Open offer is not saved for the selected wallet.');
  const packet=inspectFinalKcc20OpenOffer(JSON.parse(record.offerBlob));
  if(packet.offerId!==packetId||packet.maker.address!==identity.address)
   throw Error('Saved Final KCC20 Open maker offer differs.');
  await verifyFinalKcc20OpenOffer(k,artifactBytes,packet);
  selected(network,id);
  const prior=activeRefund(savedFor(id,packetId,'refund'));
  if(prior)return {operationId:prior.id,intent:prior.intent,offerId:packetId};
  const intent=await chain.beginKcc20OpenRefund({network,id,makerOperationId:`OP_${record.operationId}`});
  selected(network,id);
  return bind(intent,packet,'refund');
 }
 function status({network,id}){
  selected(network,id);
  const rows=chain.openSpendStatus(id).map(row=>({...row,offerId:state.operation(row.id)?.offerId||null}));
  const refunds=new Map();
  const operations=rows.filter(row=>row.branch==='claim');
  for(const row of rows){
   if(row.branch!=='refund'||!row.offerId||row.status==='cancelled')continue;
   if(!refunds.has(row.offerId))refunds.set(row.offerId,[]);
   refunds.get(row.offerId).push(row);
  }
  for(const group of refunds.values())operations.push(activeRefund(group));
  return {operations};
 }
 function selectedSpend({network,id,operationId}){
  selected(network,id);
  if(typeof operationId!=='string'||!/^OP_[0-9a-f-]{36}$/.test(operationId))
   throw Error('Invalid Final KCC20 Open spend operation.');
  const op=state.operation(operationId);
  const branch=op?.build?.stage==='kcc20_open_claim_public_build'?'claim':
   op?.build?.stage==='kcc20_open_refund_public_build'?'refund':null;
  if(!branch||op.intent?.walletId!==id||op.intent.network!==network||!offerId(op.offerId))
   throw Error('Saved Final KCC20 Open spend is unavailable.');
  return {op,branch};
 }
 async function readStatus(op,branch){
  const checked=await chain.stage(op.id,stageBody(op,'kcc20_open_'+branch+'_status'));
  const result={branch,offerId:op.offerId,transactionId:checked.transactionId};
  if(checked.status==='accepted')return {...result,stage:'accepted'};
  if(checked.status==='replacement_required')return {...result,stage:'replacement_required',
   message:'The saved refund fee is '+checked.feeSompi+' sompi. The relay minimum is '+
    checked.minimumFeeSompi+' sompi. Both original inputs are unspent. Use Refund to review the corrected fee.'};
  if(['retryable','wire_retryable'].includes(checked.status)&&branch==='refund')
   return {...result,stage:checked.status,message:'Refund is available. Use Refund to review the saved submission.'};
  if(checked.status==='prepared'||checked.status==='signed')return {...result,stage:checked.status,
   message:checked.status==='prepared'?'Refund prepared. Resume when you are ready to review it.':
    'Signed refund saved. Resume when you are ready to review submission.'};
  return {...result,stage:'confirming',message:checked.errorCode?
   'Acceptance is pending. Last submission: '+checked.errorCode+'. Check Refund Status again later.':
   'Acceptance is pending. Check status again later.'};
 }
 async function check(query){
  const {op,branch}=selectedSpend(query);
  if(branch!=='refund')throw Error('Only a Final KCC20 refund can be checked here.');
  const active=activeRefund(savedFor(query.id,op.offerId,'refund'));
  if(!active)throw Error('Saved Final KCC20 refund is unavailable.');
  return readStatus(active,branch);
 }
 async function replaceRefund(query){
  const {op,branch}=selectedSpend(query);
  if(branch!=='refund'||op.replaces)throw Error('A saved original refund is required.');
  const intent=await chain.replaceKcc20OpenRefund(query);
  selected(query.network,query.id);
  return {operationId:intent.id,offerId:op.offerId};
 }
 async function advance(query){
  const {op,branch}=selectedSpend(query);
  if(op.status==='prepared')return {stage:'sign',intent:op.intent,branch,offerId:op.offerId};
  if(op.status==='signed'){
   const original=op.replaces?state.operation(op.replaces):null;
   const replacementDetail=original?
    '\nOriginal refund: '+original.phases.kcc20_open_spend_signed.transactionId+
    '\nOriginal fee: '+original.build.feeSompi+' sompi\nReplacement fee: '+op.build.feeSompi+' sompi':'';
   if(!await confirm({title:`Submit Final KCC20 Open ${branch}`,
    message:`Submit this signed ${branch} transaction once?`,
    detail:`Offer: ${op.offerId}\nToken: ${op.intent.token}\nAmount: ${op.intent.amountRaw} RAW\nPrice: ${op.intent.kasPriceSompi} sompi\nTransaction ID: ${op.phases.kcc20_open_spend_signed?.transactionId}${replacementDetail}\nA lost submission reply is checked by transaction ID. The signed transaction will not be submitted again.`}))
    return {stage:'signed',branch,offerId:op.offerId,message:'Signed transaction saved. Submission was cancelled.'};
   const sent=await chain.stage(op.id,stageBody(op,`kcc20_open_${branch}_submit_once`));
   if(sent.status==='unknown')return {stage:'confirming',branch,offerId:op.offerId,
    message:'Submission outcome is unknown. Check status; do not submit again.'};
  }
  return readStatus(op,branch);
 }
 async function retry(query){
  const {op,branch}=selectedSpend(query);
  if(branch!=='refund')throw Error('Saved Final KCC20 Open refund is unavailable.');
  const {network,id,operationId}=query;
  const phase=op.phases?.kcc20_open_spend_submit,signed=op.phases?.kcc20_open_spend_signed;
  if(!phase||!signed||phase.transaction!==signed.transaction||
   phase.transactionId!==signed.transactionId||phase.reviewHash!==signed.reviewHash)
   throw Error('Saved signed refund changed.');
  const proof=await chain.stage(operationId,stageBody(op,'kcc20_open_refund_status'));
  const expected=op.replaces?'wire_retryable':'retryable';
  if(proof.status==='accepted')return {stage:'accepted',branch,offerId:op.offerId,transactionId:proof.transactionId};
  if(proof.status!==expected||proof.transactionId!==signed.transactionId)
   return {stage:'confirming',branch,offerId:op.offerId,
    message:'The refund needs fresh chain evidence. Check Refund Status.'};
  selected(network,id);
  if(!await confirm({title:'Submit Saved Final KCC20 Refund',
   message:'Submit this signed refund once?',
   detail:`Offer: ${op.offerId}\nSaved transaction ID: ${signed.transactionId}\nNetwork fee: ${op.build.feeSompi} sompi\nThe wallet will recheck accepted history, mempool absence and both exact lock inputs after approval.`}))
   return {stage:expected,branch,offerId:op.offerId,
    transactionId:signed.transactionId,message:'Signed refund saved. Submission was cancelled.'};
  selected(network,id);
  const result=await chain.stage(operationId,stageBody(op,'kcc20_open_refund_retry_signed'),signed.transactionId);
  return {stage:'confirming',branch:'refund',offerId:op.offerId,
   transactionId:signed.transactionId,
   message:result.status==='submitted'?'Saved signed refund submitted once. Check Refund Status for acceptance.':
    `Saved signed refund retry returned ${result.errorCode||'RPC_UNKNOWN'}. The signed operation remains saved; Check Refund Status before any further action.`};
 }
 return Object.freeze({claim,refund,status,advance,check,retry,replaceRefund});
}
