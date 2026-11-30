// Joins the qualified Final KCC20 maker lock to the existing local offer queue.
// Transaction construction, review and signing remain in chain-runtime and signer-core.
import {completedFinalKcc20OpenOffer,verifyFinalKcc20OpenOffer} from './final-kcc20-open-offer.mjs';

const rawAmount=(text,decimals)=>{
 const match=typeof text==='string'&&/^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(text);
 if(!match||!Number.isInteger(decimals)||decimals<0||decimals>18||
   (match[2]||'').length>decimals)throw Error('Enter an exact positive amount for this token.');
 const raw=BigInt(match[1])*10n**BigInt(decimals)+BigInt((match[2]||'').padEnd(decimals,'0')||'0');
 if(raw<=0n||raw>0xffffffffffffffffn)throw Error('Final KCC20 Open amount is out of range.');
 return raw.toString();
};
const plain=value=>value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype;

export function createFinalOpenMakerCoordinator({chain,state,queue,registry,appSigning,k,artifactBytes,confirm}){
 const creating=new Set();
 function selected(network,id){
  if(!['mainnet','testnet'].includes(network)||typeof id!=='string'||
    registry.list(network).activeId!==id)throw Error('Select the matching wallet first.');
  const identity=appSigning.publicIdentity({network,id});
  if(!identity?.publicKey||!identity.address)throw Error('Unlock the matching wallet first.');
  return identity;
 }
 function form(q){
  if(!plain(q)||Object.keys(q).sort().join(',')!==
   'amount,description,id,infoUrl,network,price,token,ttl')throw Error('Invalid Final KCC20 Open form.');
  if(!/^KCC20:[0-9a-f]{64}$/.test(q.token)||
    typeof q.description!=='string'||q.description.length>2000||
    typeof q.infoUrl!=='string'||q.infoUrl.length>500||
    (q.infoUrl!==''&&!/^https?:\/\//.test(q.infoUrl))||
    !Number.isSafeInteger(q.ttl)||q.ttl<0||q.ttl>7*24*3600)
    throw Error('Invalid Final KCC20 Open terms.');
  return q;
 }
 async function analyze(q){
  form(q);const identity=selected(q.network,q.id);
  const {row,sources}=await chain.kcc20OpenSources(q.network,q.id,q.token);
  selected(q.network,q.id);
  const amountRaw=rawAmount(q.amount,row.decimals),kasPriceSompi=rawAmount(q.price,8);
  const matches=sources.filter(source=>BigInt(source.amountRaw)>=BigInt(amountRaw))
   .sort((a,b)=>BigInt(a.amountRaw)<BigInt(b.amountRaw)?-1:
    BigInt(a.amountRaw)>BigInt(b.amountRaw)?1:a.holderOutpoint.localeCompare(b.holderOutpoint));
  if(!matches.length)throw Error('No single live holder contains the requested token amount.');
  return {row,amountRaw,kasPriceSompi,holderOutpoint:matches[0].holderOutpoint,
   sourceAmountRaw:matches[0].amountRaw,
   availableHolders:matches.length,address:identity.address,
   authorityCarrierSompi:'200000000'};
 }
 async function start(input){
  const {quantity=1,...q}=input;
  if(!Number.isSafeInteger(quantity)||quantity<1||quantity>10)
   throw Error('Final KCC20 Open offer quantity must be 1–10.');
  const checked=await analyze(q);
  const intent=await chain.beginKcc20OpenMaker({network:q.network,id:q.id,token:q.token,
   holderOutpoint:checked.holderOutpoint,amountRaw:checked.amountRaw,kasPriceSompi:checked.kasPriceSompi,
   authorityCarrierSompi:checked.authorityCarrierSompi});
  if(intent.amountRaw!==checked.amountRaw)throw Error('Final KCC20 Open holder amount changed.');
  const op=state.operation(intent.id);
  if(!op||op.status!=='prepared'||op.intent.walletId!==q.id)
   throw Error('Final KCC20 Open saved maker lock is unavailable.');
  op.offerTerms={publicKey:selected(q.network,q.id).publicKey,
   symbol:checked.row.symbol,name:checked.row.name,decimals:checked.row.decimals,
   ttl:q.ttl,description:q.description,infoUrl:q.infoUrl};
  if(quantity>1)op.offerBatch={rootId:op.id,index:1,quantity,form:structuredClone(q)};
  state.putOperation(op);
  return {operationId:intent.id,intent};
 }
 function status({network,id}){
  selected(network,id);
  return chain.makerStatus(id).filter(row=>row.status!=='cancelled').map(row=>({
   operationId:row.id,status:row.status,token:row.token,amountRaw:row.amountRaw,
   transactionId:row.transactionId,offerId:state.operation(row.id)?.offerId||null,
   batch:state.operation(row.id)?.offerBatch||null}));
 }
 async function continueBatch({network,id,operationId}){
  selected(network,id);
  if(typeof operationId!=='string'||!/^OP_[0-9a-f-]{36}$/.test(operationId))
   throw Error('Invalid Final KCC20 Open operation.');
  const previous=state.operation(operationId),batch=previous?.offerBatch;
  if(!previous||previous.intent?.walletId!==id||previous.intent.network!==network||
   previous.build?.stage!=='kcc20_open_maker_public_build')
   throw Error('Final KCC20 Open saved maker lock is unavailable.');
  if(!batch)return {stage:'done'};
  if(!Number.isSafeInteger(batch.index)||!Number.isSafeInteger(batch.quantity)||
   batch.index<1||batch.quantity>10||batch.index>batch.quantity||
   typeof batch.rootId!=='string'||!plain(batch.form))
   throw Error('Final KCC20 Open saved batch is invalid.');
  const members=state.operations(id).filter(op=>op.offerBatch?.rootId===batch.rootId);
  const next=members.filter(op=>op.offerBatch.index===batch.index+1);
  if(next.length>1)throw Error('Final KCC20 Open batch has duplicate saved operations.');
  if(next.length)return {stage:'started',operationId:next[0].id,intent:next[0].intent};
  if(previous.status!=='complete'||!previous.offerId)
   return {stage:'confirming',message:'The previous maker lock needs acceptance before another offer can be prepared.'};
  if(batch.index===batch.quantity)return {stage:'done'};
  if(creating.has(batch.rootId))throw Error('A Final KCC20 Open batch step is already being prepared. Check status.');
  creating.add(batch.rootId);
  try{
   // A crash after chain.begin but before the batch link is saved leaves a
   // prepared orphan. Stop instead of making a replacement lock.
   const orphan=state.operations(id).find(op=>op.build?.stage==='kcc20_open_maker_public_build'&&
    !op.offerBatch&&['prepared','signed','unknown','submitted','submitting'].includes(op.status));
   if(orphan)throw Error('An unlinked saved maker lock exists. Check that operation before continuing this batch.');
   const form=structuredClone(batch.form),checked=await analyze(form);
   const intent=await chain.beginKcc20OpenMaker({network,id,token:form.token,
    holderOutpoint:checked.holderOutpoint,amountRaw:checked.amountRaw,
    kasPriceSompi:checked.kasPriceSompi,authorityCarrierSompi:checked.authorityCarrierSompi});
   const op=state.operation(intent.id);
   if(!op||op.status!=='prepared'||op.intent.walletId!==id||intent.amountRaw!==checked.amountRaw)
    throw Error('Final KCC20 Open saved maker lock is unavailable.');
   op.offerTerms={publicKey:selected(network,id).publicKey,symbol:checked.row.symbol,
    name:checked.row.name,decimals:checked.row.decimals,ttl:form.ttl,
    description:form.description,infoUrl:form.infoUrl};
   op.offerBatch={rootId:batch.rootId,index:batch.index+1,quantity:batch.quantity,form};
   state.putOperation(op);
   return {stage:'started',operationId:op.id,intent};
  }finally{creating.delete(batch.rootId);}
 }
 async function advance({network,id,operationId}){
  selected(network,id);
  if(typeof operationId!=='string'||!/^OP_[0-9a-f-]{36}$/.test(operationId))
   throw Error('Invalid Final KCC20 Open operation.');
  let op=state.operation(operationId);
  if(!op||op.intent?.walletId!==id||op.intent.network!==network||
    op.build?.stage!=='kcc20_open_maker_public_build'||!plain(op.offerTerms))
   throw Error('Final KCC20 Open saved terms are unavailable.');
  const body=stage=>({stage,token:op.intent.token,holderOutpoint:op.intent.holderOutpoint,
   amountRaw:op.intent.amountRaw,kasPriceSompi:op.intent.kasPriceSompi,
   authorityCarrierSompi:op.intent.authorityCarrierSompi});
  if(op.status==='prepared')return {stage:'sign',intent:op.intent};
  if(op.status==='signed'){
   if(!await confirm({title:'Submit Final KCC20 Open maker lock',
    message:'Submit this signed maker lock once?',
    detail:`Token: ${op.offerTerms.symbol}\nAmount: ${op.intent.amountRaw} RAW\nKAS price: ${op.intent.kasPriceSompi} sompi\nTransaction ID: ${op.phases.kcc20_open_maker_signed?.transactionId}\nThe lock can be claimed by a buyer or refunded by the maker. A lost reply will be checked by transaction ID; it will not be resubmitted.`}))
    return {stage:'signed',message:'Signed maker lock saved. Submission was cancelled.'};
   const result=await chain.stage(op.id,body('kcc20_open_maker_submit_once'));
   if(result.status==='unknown')return {stage:'confirming',message:'Submission outcome is unknown. Check status; do not submit again.'};
   op=state.operation(operationId);
  }
  if(['submitting','submitted','unknown'].includes(op.status)){
   const result=await chain.stage(op.id,body('kcc20_open_maker_status'));
   if(result.status!=='accepted')return {stage:'confirming',message:'Acceptance is pending. Check status; this will not submit again.'};
   op=state.operation(operationId);
  }
  if(op.status!=='complete'||op.phases?.kcc20_open_maker_submit?.status!=='accepted')
   throw Error('Final KCC20 Open maker lock is not yet accepted.');
  const offer=op.offerPacket||completedFinalKcc20OpenOffer(op,op.offerTerms);
  await verifyFinalKcc20OpenOffer(k,artifactBytes,offer);
  if(!op.offerPacket){op.offerPacket=offer;state.putOperation(op);}
  const record=queue.putReady({offerId:offer.offerId,operationId:op.id.slice(3),
   walletId:id,network,maker:op.intent.address,offerBlob:JSON.stringify(offer)});
  if(!op.offerId){op.offerId=offer.offerId;state.putOperation(op);}
  else if(op.offerId!==offer.offerId)throw Error('Final KCC20 Open saved offer identity changed.');
  return {stage:'ready',offerId:record.offerId,status:record.status};
 }
 return Object.freeze({analyze,start,status,advance,continueBatch});
}
