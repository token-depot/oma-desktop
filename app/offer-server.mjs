import {verifyDirectSettlement} from './direct-settlement.mjs';
import {DIRECT_PROFILE,directPayload,matchingSelfAuthorization} from './direct-offer-request.mjs';
// Durable PUBLIC preparation and exact-byte submission for existing open-offer builders.
// Route adapters must perform account, personal-wallet, license and policy checks first.
import {randomUUID,createHash} from 'node:crypto';
import {exact,inspectAppRequest,verifyAppResult} from './app-request.mjs';
import {OFFER_PROFILE,OFFER_STAGES,offerPayloads} from './offer-request.mjs';
import {KCC20_DEPLOY_PROFILE} from './kcc20-deploy-request.mjs';
import {KCC20_ISSUE_PROFILE} from './kcc20-issue-request.mjs';
import {KCC20_BURN_PROFILE} from './kcc20-burn-request.mjs';
import {KCC20_OWNERSHIP_PROFILE} from './kcc20-ownership-request.mjs';
import {PROGRAMMABLE_KAS_PROFILE,PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY} from './programmable-kas-request.mjs';
import {D_STABLECOINS_PROFILE} from './d-stablecoins-request.mjs';
import {canonical,digest} from './transaction-review.mjs';
import {reconcileTransaction} from './transaction-recovery.mjs';
export function createOfferServer({k,journal,store,origin,now=()=>Date.now(),recoveryFetch=globalThis.fetch,localOpenMaker=false}){
 const locks=new Set();
 const rejectedDirectBuyer=row=>localOpenMaker&&row.request.profile===DIRECT_PROFILE&&row.request.stage==='direct_buy'&&row.status==='rejected'&&!!row.result;
 const finishedAction=row=>{
  const {request,status,result}=row;
  if(rejectedDirectBuyer(row))return true;
  if(localOpenMaker&&result&&request.profile===PROGRAMMABLE_KAS_PROFILE){
   if(request.stage==='release'&&status==='rejected')return true;
   if(request.stage==='lock'&&request.policy===PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY&&status==='archived')return true;
  }
  if(localOpenMaker&&result&&request.profile===D_STABLECOINS_PROFILE&&status==='rejected')return true;
  if(status!=='accepted')return false;
  if(['reveal','offer_authorize','offer_buy','offer_cancel','direct_authorize','direct_buy'].includes(row.request.stage))return true;
  if(!row.result)return false;
  return localOpenMaker&&[PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(request.profile)||
   row.request.profile===KCC20_DEPLOY_PROFILE&&row.request.stage==='deploy'||
   row.request.profile===KCC20_ISSUE_PROFILE&&row.request.stage==='issue'||
   row.request.profile===KCC20_BURN_PROFILE&&row.request.stage==='burn'||
   row.request.profile===KCC20_OWNERSHIP_PROFILE&&row.request.stage==='change-owner';
 };
 const key=(owner,operationId)=>{if(typeof owner!=='string'||!owner||owner.length>160||typeof operationId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(operationId))throw Error('Invalid offer operation.');return createHash('sha256').update(JSON.stringify([owner,operationId])).digest('hex');};
 async function exclusive(owner,fn){if(locks.has(owner))throw Error('An offer request is already processing.');locks.add(owner);try{return await fn();}finally{locks.delete(owner);}}
 // Network acceptance consumes the exact linked maker input even if its token
 // transfer is rejected. Classify it consistently without changing sale history.
 function consumedMakerOperations(rows,owner,identity){
  const scoped=rows.filter(r=>r.owner===owner&&r.request.source===identity.address&&r.request.network===identity.network&&r.request.publicKey===identity.publicKey&&r.status!=='cancelled');
  return new Set(scoped.filter(r=>r.result&&(r.status==='accepted'||rejectedDirectBuyer(r))).map(r=>matchingSelfAuthorization(r.request,scoped,owner)).filter(Boolean));
 }
 // A signed cancellation can only return its listed tokens to the maker. It
 // still reserves its exact output, so allow a new local maker phase only
 // after verifying the saved result and checking that the inputs are disjoint.
 async function separateCancellation(row,request,review){
  const previous=row.request;
  if(previous.profile!==OFFER_PROFILE||previous.stage!=='offer_cancel'||!row.result||
     previous.publicKey!==request.publicKey||previous.source!==previous.terms?.maker)return false;
  try{
   const savedReview=await inspectAppRequest(k,previous,{allowExpired:true,now:now()});
   if(savedReview.requestHash!==row.requestHash||savedReview.outpoints.some(outpoint=>review.outpoints.includes(outpoint)))return false;
   await verifyAppResult(k,previous,row.result,{now:now()});
   return true;
  }catch{return false;}
 }
 function saved(owner,operationId){const record=store.read()[key(owner,operationId)];if(record&&(record.owner!==owner||record.operationId!==operationId))throw Error('Offer recovery owner mismatch.');return record?structuredClone(record):null;}
 function write(record){const records=store.read(),id=key(record.owner,record.operationId),old=records[id];
  if(old){for(const field of ['owner','operationId','identity','terms','input'])if(canonical(old[field])!==canonical(record[field]))throw Error('Saved offer terms changed.');
   for(const [stage,phase] of Object.entries(old.phases))if(canonical(record.phases[stage])!==canonical(phase))throw Error('Saved offer phase changed.');
   for(const [id,p] of Object.entries(old.renewals||{}))if(canonical(record.renewals?.[id])!==canonical(p))throw Error('Saved renewal changed.');
   for(const [id,p] of Object.entries(old.renewalCompletions||{}))if(canonical(record.renewalCompletions?.[id])!==canonical(p))throw Error('Saved renewal receipt changed.');
   if(old.completion&&canonical(old.completion)!==canonical(record.completion))throw Error('Completed offer changed.');
   if(old.settlement&&canonical(old.settlement)!==canonical(record.settlement))throw Error('Saved settlement changed.');}
  records[id]=structuredClone(record);store.write(records);
 }
 function restore(owner,operationId){const record=saved(owner,operationId);if(!record)return null;
  // The public cache is saved first. Repair an interrupted second (journal) write.
  for(const phase of [...Object.values(record.phases),...Object.values(record.renewals||{})]){const old=journal.get(phase.request.requestId);if(!old)journal.put({request:phase.request,requestHash:phase.requestHash,owner,status:'prepared',result:null});else if(old.owner!==owner||old.requestHash!==phase.requestHash)throw Error('Offer recovery record differs.');}
  if(record.completion)for(const phase of Object.values(record.phases)){if(['offer_authorize','offer_buy','offer_cancel','direct_authorize','direct_buy'].includes(phase.request.stage)){const row=journal.get(phase.request.requestId);if(!row?.result)throw Error('Completed offer lacks its signed result.');if(phase.request.stage==='direct_authorize'&&!record.settlement)continue;if(row.status!=='accepted')journal.put({...row,status:'accepted'});}}
  return record;
 }
 async function prepare({owner,identity,operationId,stage,terms,transaction,transactions=null,authorization=null,parentRequestId=null,listing=null,context,input}){return exclusive(owner,async()=>{
  key(owner,operationId);exact(identity,['kind','version','network','address','publicKey']);if(identity.kind!=='oma-public-wallet'||identity.version!==1||![...OFFER_STAGES,'direct_commit','direct_authorize','direct_buy'].includes(stage))throw Error('Invalid offer identity or stage.');
  if(journal.isAbandoned(owner,operationId))throw Error('This offer draft was cleared.');
  let record=restore(owner,operationId);
  if(record&&Object.values(record.phases).some(p=>journal.get(p.request.requestId)?.status==='cancelled'))throw Error('This unsigned offer request was cleared.');
  if(record&&(canonical(record.identity)!==canonical(identity)||canonical(record.terms)!==canonical(terms)||canonical(record.input)!==canonical(input)))throw Error('The saved offer differs. Resume its original terms.');
  if(record?.phases[stage])return {ok:true,stage:'desktop_request',request:record.phases[stage].request};
  const parent=parentRequestId?journal.get(parentRequestId):null;
  if(parent&&(parent.owner!==owner||!parent.result||parent.request.operationId!==operationId))throw Error('Offer signed parent unavailable.');
  const direct=stage.startsWith('direct_'),texts=transactions||[transaction],tx=JSON.parse(texts[0]),parentLink=parent?{requestId:parent.request.requestId,requestHash:parent.requestHash,transactionId:tx.inputs[0].transactionId,index:tx.inputs[0].index}:null;
  const payloads=direct?null:offerPayloads(terms),request={kind:'oma-app-request',version:1,profile:direct?DIRECT_PROFILE:OFFER_PROFILE,requestId:randomUUID(),operationId,stage,origin,network:identity.network,createdAt:now(),expiresAt:now()+900000,source:identity.address,publicKey:identity.publicKey,payloadJson:direct?directPayload(terms):['offer_commit','offer_list'].includes(stage)?payloads.list:payloads.send,depositSompi:direct?'34000000':'30000000',maxFeeSompi:['offer_authorize','direct_authorize'].includes(stage)?'0':String(texts.reduce((sum,text)=>{const t=JSON.parse(text);return sum+t.inputs.reduce((s,i)=>s+BigInt(i.utxo.amount),0n)-t.outputs.reduce((s,o)=>s+BigInt(o.value),0n);},0n)),transactions:texts,parent:parentLink,terms,...(direct?(stage==='direct_buy'?{authorization}:{}):{listing})};
  const review=await inspectAppRequest(k,request,{now:now(),parentResult:parent,allowSavedRevealRecovery:true});
  // Match the app builder's expiry recovery: retain the immutable plan as a
  // tombstone, and never retire a signed, uncertain, or linked operation.
  const existing=journal.list();
  for(const row of existing){
   const q=row.request;
   if(row.owner===owner&&q.source===identity.address&&q.network===identity.network&&q.publicKey===identity.publicKey&&
      row.status==='prepared'&&row.result===null&&['offer_commit','direct_commit'].includes(q.stage)&&
      Number.isSafeInteger(q.expiresAt)&&q.expiresAt<=now()&&
      existing.filter(r=>r.owner===owner&&r.request.operationId===q.operationId).length===1){
    journal.put({...row,status:'cancelled'});
   }
  }
  const walletRows=()=>journal.list().filter(r=>r.owner===owner&&r.request.source===identity.address&&r.request.network===identity.network&&r.status!=='cancelled');
  const rows=walletRows();
  const linkedMaker=matchingSelfAuthorization(request,rows,owner);
  const postedMaker=linkedMaker&&saved(owner,linkedMaker)?.completion?.stage==='direct_posted'?linkedMaker:null;
  const consumedMakers=consumedMakerOperations(rows,owner,identity);
  const completed=new Set(rows.filter(finishedAction).map(r=>r.request.operationId));
  const localMakerPhase=localOpenMaker&&request.profile===OFFER_PROFILE&&['offer_commit','offer_list','offer_authorize','offer_buy','offer_cancel'].includes(stage);
  const pending=rows.filter(r=>r.request.operationId!==operationId&&r.request.operationId!==postedMaker&&!consumedMakers.has(r.request.operationId)&&!completed.has(r.request.operationId));
  for(const row of pending.toReversed()){
   if(!localMakerPhase)throw Error('Finish the saved app operation before preparing an offer.');
   if(await separateCancellation(row,request,review))continue;
   const label=row.request.stage.replaceAll('_',' ');
   throw Error(`Saved ${label} (${row.request.requestId}) still reserves this wallet. Open Saved app signing requests and check its status.`);
  }
  if(pending.length){
   const states=entries=>entries.map(row=>[row.request.requestId,row.status,!!row.result]);
   if(canonical(states(rows))!==canonical(states(walletRows())))throw Error('Saved app operations changed during preparation. Try Make Offer again.');
  }
  record??={owner,operationId,identity:structuredClone(identity),terms:structuredClone(terms),input:structuredClone(input),phases:{},completion:null};
  const publicContext=JSON.parse(JSON.stringify(context,(_key,v)=>typeof v==='bigint'?v.toString():v));
  if(Buffer.byteLength(JSON.stringify(publicContext))>512*1024)throw Error('Offer preparation is too large.');
  if(journal.isAbandoned(owner,operationId))throw Error('This offer draft was cleared.');
  record.phases[stage]={request,requestHash:review.requestHash,context:publicContext};write(record);
  journal.put({request,requestHash:review.requestHash,owner,status:'prepared',result:null});
  return {ok:true,stage:'desktop_request',request};
 });}
 async function renew({owner,identity,operationId,offerId,rpc}){return exclusive(owner,async()=>{
  const record=restore(owner,operationId),original=record?.phases.direct_authorize;
  if(!record||canonical(record.identity)!==canonical(identity)||record.completion?.stage!=='direct_posted'||record.completion.offerId!==offerId||record.settlement||!original)throw Error('This saved Direct offer cannot be reauthorized.');
  const old=journal.get(original.request.requestId),parent=journal.get(original.request.parent.requestId);
  if(!old?.result||!parent?.result||!record.terms.expiresAt)throw Error('Original signed authorization and commit are required.');
  const latest=Object.values(record.renewals||{}).at(-1);
  if(latest&&!record.renewalCompletions?.[latest.request.requestId]){
   if(latest.request.terms.expiresAt<=now())throw Error('Saved reauthorization expired. Its history is retained; reconcile it before another renewal.');
   return {ok:true,stage:'desktop_request',request:latest.request};
  }
  const input=JSON.parse(old.request.transactions[0]).inputs[0],address=k.addressFromScriptPublicKey(input.utxo.scriptPublicKey,identity.network==='mainnet'?'mainnet':'testnet-10');let entries;
  try{entries=(await rpc.getUtxosByAddresses({addresses:[address.toString()]}))?.entries;}finally{address?.free();}
  if(!Array.isArray(entries)||!entries.some(e=>e.outpoint?.transactionId===input.transactionId&&e.outpoint?.index===input.index&&String(e.amount)===old.request.depositSompi))throw Error('Original Direct deposit is not confirmed unspent. No renewal was created.');
  const previous=latest?.request||old.request;
  if(previous.terms.expiresAt>now())throw Error('This Direct authorization has not expired. Resume the existing purchase.');
  const duration=Math.min(604800000,Math.max(3600000,record.terms.expiresAt-record.phases.direct_commit.request.createdAt));
  const request={...structuredClone(old.request),requestId:randomUUID(),createdAt:now(),expiresAt:now()+900000,terms:{...structuredClone(old.request.terms),expiresAt:now()+duration},renewal:{offerId,request:old.request,result:old.result}};
  const review=await inspectAppRequest(k,request,{now:now(),parentResult:parent});
  record.renewals??={};record.renewals[request.requestId]={request,requestHash:review.requestHash,context:{offerId}};write(record);
  journal.put({request,requestHash:review.requestHash,owner,status:'prepared',result:null});
  return {ok:true,stage:'desktop_request',request};
 });}
 function renewalComplete(owner,operationId,requestId){const record=restore(owner,operationId),phase=record?.renewals?.[requestId],row=journal.get(requestId);
  if(!phase||!row?.result||Object.keys(record.renewals).at(-1)!==requestId)throw Error('Current signed renewal required.');
  record.renewalCompletions??={};record.renewalCompletions[requestId]={ok:true,stage:'direct_reauthorized',offerId:phase.context.offerId,requestId};write(record);return record.renewalCompletions[requestId];
 }
 async function receive({owner,operationId,result}){const record=restore(owner,operationId),row=journal.get(result?.requestId);
  if(!record||!row||row.owner!==owner||row.status==='cancelled'||![OFFER_PROFILE,DIRECT_PROFILE].includes(row.request.profile)||row.request.operationId!==operationId||![...Object.values(record.phases),...Object.values(record.renewals||{})].some(p=>p.request.requestId===row.request.requestId))throw Error('Offer result unavailable.');
  await inspectAppRequest(k,row.request,{now:now(),allowExpired:true,parentResult:row.request.parent?journal.get(row.request.parent.requestId):null});await verifyAppResult(k,row.request,result);
  if(row.result&&canonical(row.result)!==canonical(result))throw Error('Saved offer signature changed.');
  if(!row.result)journal.put({...row,result,status:'signed'});return journal.get(row.request.requestId);
 }
 async function submit({owner,operationId,result,rpc}){return exclusive(owner,async()=>{
  const row=await receive({owner,operationId,result});
  if(['offer_authorize','direct_authorize'].includes(row.request.stage))throw Error('A partial sale authorization must never be broadcast as a full transaction.');
  if(row.request.stage==='offer_list'&&!journal.list().some(r=>r.owner===owner&&r.request.operationId===operationId&&r.request.stage==='offer_authorize'&&r.result))throw Error('Save the fixed-price sale authorization before publishing the list.');
  const receipts=[];
  for(const text of result.transactions){
   const txid=JSON.parse(text).id;
   const evidence=await reconcileTransaction({k,rpc,network:row.request.network,text,fetchImpl:recoveryFetch});
   if(['accepted','pending'].includes(evidence.status)){receipts.push({txid,status:evidence.status});continue;}
   if(evidence.status!=='retryable'){journal.put({...row,status:'unknown'});throw Error('Offer submission is uncertain. Its signed bytes are saved; retry this operation.');}
   const tx=k.Transaction.deserializeFromSafeJSON(text);try{
    const reply=await rpc.submitTransaction({transaction:tx,allowOrphan:false});if(reply?.transactionId!==txid)throw Error('txid mismatch');
    receipts.push({txid,status:'pending'});
   }catch{journal.put({...row,status:'unknown'});throw Error('Offer submission reply was lost or rejected. Resume the same saved operation.');}finally{tx.free();}
  }
  const status=receipts.every(r=>r.status==='accepted')?'accepted':'pending';journal.put({...row,status});
  return receipts.length===1?receipts[0]:{txids:receipts.map(r=>r.txid),status};
 });}
 function complete(owner,operationId,value){const record=restore(owner,operationId);if(!record)throw Error('Offer preparation unavailable.');const terminal=Object.values(record.phases).filter(p=>['offer_authorize','offer_buy','offer_cancel','direct_authorize','direct_buy'].includes(p.request.stage)).map(p=>journal.get(p.request.requestId));if(terminal.length!==1||!terminal[0]?.result)throw Error('Offer completion lacks its signed result.');if(terminal[0].request.stage==='direct_authorize'&&value?.stage!=='direct_posted')throw Error('Direct authorization is only a posted offer.');if(terminal[0].request.stage==='direct_buy'&&(!record.settlement||canonical(record.settlement.result)!==canonical(terminal[0].result)||value?.txid!==JSON.parse(terminal[0].result.transactions[0]).id))throw Error('Direct purchase requires verified settlement.');record.completion=structuredClone(value);write(record);if(terminal[0].request.stage!=='direct_authorize'||record.settlement)journal.put({...terminal[0],status:'accepted'});return record.completion;}
 async function settle({owner,operationId,result,rpc}){return exclusive(owner,async()=>{
  const buyer=await receive({owner,operationId,result});if(buyer.request.stage!=='direct_buy')throw Error('Direct buyer result required.');
  const a=buyer.request.authorization,authorization=journal.get(a.request.requestId);
  if(!authorization?.result)throw Error('Original Direct authorization unavailable.');
  const proof={request:buyer.request,result:buyer.result};
  const confirmation=await verifyDirectSettlement({k,authorization,proof,rpc,fetchImpl:recoveryFetch});
  if(confirmation.state!=='confirmed')return {confirmation};
  const record=restore(authorization.owner,authorization.request.operationId);
  if(!record?.completion)throw Error('Original Direct offer was not posted.');
  record.settlement=proof;write(record);journal.put({...authorization,status:'accepted'});
  const buyerRecord=restore(owner,operationId);buyerRecord.settlement=proof;write(buyerRecord);
  return {confirmation};
 });}
 function recoverWalletOffers({owner,identity}){
  exact(identity,['kind','version','network','address','publicKey']);
  if(identity.kind!=='oma-public-wallet'||identity.version!==1||!['mainnet','testnet'].includes(identity.network)||typeof identity.address!=='string'||!identity.address.startsWith(identity.network==='mainnet'?'kaspa:':'kaspatest:')||!/^(02|03)[0-9a-f]{64}$/.test(identity.publicKey))throw Error('Invalid public wallet identity.');
  const operations=[],consumedMakers=consumedMakerOperations(journal.list(),owner,identity);
  for(const record of Object.values(store.read())){
   if(record.owner!==owner||canonical(record.identity)!==canonical(identity)||consumedMakers.has(record.operationId)||record.settlement||record.completion&&record.completion.stage!=='direct_posted')continue;
   const phase=Object.values(record.renewals||{}).at(-1)||record.phases.direct_authorize||record.phases.direct_commit;
   if(!phase||!(record.phases.direct_authorize||phase).context.action)continue;
   const row=journal.get(phase.request.requestId);
   if(!row||row.owner!==owner||row.requestHash!==phase.requestHash||row.status==='cancelled'||journal.isAbandoned(owner,record.operationId))continue;
   operations.push({kind:phase.request.renewal&&!record.renewalCompletions?.[phase.request.requestId]?'direct-renewal':'direct-maker',makerCompletion:record.completion||null,buyerAttempt:null,action:structuredClone((record.phases.direct_authorize||phase).context.action),identity:structuredClone(identity),operationId:record.operationId,request:structuredClone(phase.request),result:null,finished:false,offerRid:(record.phases.direct_authorize||phase).context.offerRid,completion:record.renewalCompletions?.[phase.request.requestId]?record.completion:phase.request.renewal?null:record.completion||null});
  }
  return {ok:true,stage:'wallet_offers_recovered',operations};
 }
 async function resolveWalletDrafts({owner,identity}){return exclusive(owner,async()=>{
  exact(identity,['kind','version','network','address','publicKey']);
  if(identity.kind!=='oma-public-wallet'||identity.version!==1||!['mainnet','testnet'].includes(identity.network)||typeof identity.address!=='string'||!identity.address.startsWith(identity.network==='mainnet'?'kaspa:':'kaspatest:')||!/^(02|03)[0-9a-f]{64}$/.test(identity.publicKey))throw Error('Invalid public wallet identity.');
  const all=journal.list(),rows=all.filter(r=>r.owner===owner&&r.request.source===identity.address&&r.request.network===identity.network&&r.request.publicKey===identity.publicKey&&r.status!=='cancelled');
  const consumedMakers=consumedMakerOperations(rows,owner,identity);
  let cleared=0;const pending=[];
  for(const operationId of new Set(rows.map(r=>r.request.operationId))){
   if(consumedMakers.has(operationId))continue;
   const phases=rows.filter(r=>r.request.operationId===operationId),latest=phases.at(-1);
   if(phases.some(finishedAction))continue;
   if(phases.length===1&&all.filter(r=>r.owner===owner&&r.request.operationId===operationId).length===1&&latest.status==='prepared'&&latest.result===null&&[OFFER_PROFILE,DIRECT_PROFILE].includes(latest.request.profile)&&['offer_commit','direct_commit'].includes(latest.request.stage)&&Number.isSafeInteger(latest.request.expiresAt)&&latest.request.expiresAt<=now()){
    journal.put({...latest,status:'cancelled'});cleared++;continue;
   }
   pending.push({operationId,requestId:latest.request.requestId,stage:latest.request.stage,status:latest.status,hasResult:phases.some(r=>!!r.result),expiresAt:latest.request.expiresAt});
  }
  return {ok:true,stage:'wallet_drafts_resolved',cleared,pending};
 });}
 async function resolveDraft({owner,desktop}){return exclusive(owner,async()=>{
  exact(desktop,['identity','operationId','discard']);const {identity,operationId,discard}=desktop;
  if(typeof discard!=='boolean')throw Error('Invalid offer draft recovery.');
  const record=restore(owner,operationId);if(!record)throw Error('Offer preparation unavailable.');
  if(canonical(record.identity)!==canonical(identity))throw Error('Saved offer identity differs.');
  const phases=Object.values(record.phases),latest=phases.at(-1),row=journal.get(latest.request.requestId);
  if(journal.isAbandoned(owner,operationId)||row.status==='cancelled')return {ok:true,stage:'draft_cleared'};
  if(discard&&phases.length===1&&!row.result&&row.request.expiresAt<=now()){
   journal.put({...row,status:'cancelled'});return {ok:true,stage:'draft_cleared'};
  }
  return {ok:true,stage:'desktop_request',request:latest.request,offerRid:latest.context.offerRid,finalizeRid:latest.context.finalizeRid,cancelRid:latest.context.cancelRid};
 });}
 return Object.freeze({prepare,restore,receive,submit,complete,settle,renew,renewalComplete,resolveDraft,resolveWalletDrafts,recoverWalletOffers});
}
