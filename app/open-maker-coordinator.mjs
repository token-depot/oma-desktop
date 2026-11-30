// Runs the existing Open maker builder and app signing journal on this Mac.
// The website receives only a completed public offer when Publish is chosen.
import {randomUUID} from 'node:crypto';
import {createOfferServer} from './offer-server.mjs';
import {checkOfferListing} from './offer-confirmation.mjs';
import {applyKrc20ToccataFeeRateFloor} from './engine/networks.mjs';
import {
 analyzeOpenSwapRequest,buildOpenMakerCommit,buildOpenMakerList,
 buildOpenMakerAuthorization,buildOpenMakerPackage,toBaseUnits,
 desktopMakerTerms,desktopMakerCache,hydrateDesktopOfferCache
} from './open-maker-builder.mjs';

const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const hex=s=>typeof s==='string'&&s.length>0&&s.length%2===0&&/^[0-9a-f]+$/i.test(s);
const plain=o=>o!==null&&typeof o==='object'&&Object.getPrototypeOf(o)===Object.prototype;
async function publicAnalyzerMetadata(network,asset){
 const ca=asset.startsWith('CA:')?asset.slice(3):'';
 if(!['mainnet','testnet'].includes(network)||!(ca?/^[0-9a-f]{64}$/.test(ca):/^[A-Z0-9]{1,16}$/.test(asset)))throw Error('Invalid public token identity.');
 const origin=network==='mainnet'?'https://api.kasplex.org':'https://tn10api.kasplex.org';
 const response=await fetch(`${origin}/v1/krc20/token/${encodeURIComponent(ca||asset)}`,{method:'GET',headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!response.ok||!response.body)throw Error('Public token metadata unavailable.');
 let size=0;const chunks=[];
 for await(const chunk of response.body){size+=chunk.length;if(size>256*1024)throw Error('Public token metadata is too large.');chunks.push(Buffer.from(chunk));}
 const result=JSON.parse(Buffer.concat(chunks).toString('utf8'))?.result;
 const token=Array.isArray(result)?result.length===1?result[0]:null:result;
 if(!plain(token)||(ca?(typeof token.ca!=='string'||token.ca.toLowerCase()!==ca):(typeof token.tick!=='string'||token.tick.toUpperCase()!==asset||!!token.ca)))throw Error('Public token metadata identity changed.');
 const value=key=>token[key]===null||token[key]===undefined?'':String(token[key]).trim();
 return {name:value('name'),ca:value('ca'),decimals:value('dec')||value('decimal'),maxSupply:value('max'),totalMinted:value('minted'),holderTotal:value('holderTotal'),transferTotal:value('transferTotal'),mintTotal:value('mintTotal')};
}
function fieldHex(value){
 if(typeof value==='string')return hex(value)?value.toLowerCase():'';
 if(value instanceof Uint8Array||Array.isArray(value)&&value.every(n=>Number.isInteger(n)&&n>=0&&n<=255))return Buffer.from(value).toString('hex');
 if(plain(value))for(const key of ['hex','data','bytes','value']){const found=fieldHex(value[key]);if(found)return found;}
 return '';
}
function decodePskbPayloadArray(pskb){
 if(typeof pskb!=='string'||!pskb.startsWith('PSKB')||!hex(pskb.slice(4))||pskb.length>1024*1024)throw Error('Invalid Open offer PSKB.');
 const data=JSON.parse(Buffer.from(pskb.slice(4),'hex').toString('utf8'));
 if(!Array.isArray(data)||data.length!==1)throw Error('Open offer PSKB must contain one transaction.');
 return data;
}
const encodePskbPayloadArray=data=>'PSKB'+Buffer.from(JSON.stringify(data,(_k,v)=>typeof v==='bigint'?v.toString():v),'utf8').toString('hex');
function normalizeOpCheckSigSignature64(value){
 let bytes=typeof value==='string'&&hex(value)?Buffer.from(value,'hex'):value instanceof Uint8Array?Buffer.from(value):null;
 if(!bytes)throw Error('Invalid Open offer signature.');
 if(bytes.length===66&&bytes[0]===0x41)bytes=bytes.subarray(1);
 if(bytes.length===65)bytes=bytes.subarray(0,64);
 if(bytes.length!==64)throw Error('Open offer signature must be 64 bytes.');
 return bytes;
}
function encodePushOnlyP2shSigScript(sig,sighashType,redeemScriptHex){
 if(!hex(redeemScriptHex)||!Number.isInteger(sighashType)||sighashType<0||sighashType>5)throw Error('Invalid Open offer script.');
 const byte=[1,2,4,0x81,0x82,0x84][sighashType],payload=Buffer.concat([Buffer.from(sig),Buffer.from([byte])]),redeem=Buffer.from(redeemScriptHex,'hex');
 const push=b=>b.length<=75?Buffer.concat([Buffer.from([b.length]),b]):b.length<=255?Buffer.concat([Buffer.from([76,b.length]),b]):b.length<=65535?Buffer.concat([Buffer.from([77,b.length&255,b.length>>8]),b]):(()=>{throw Error('Open offer script is too large.');})();
 return Buffer.concat([push(payload),push(redeem)]).toString('hex');
}
function makerValidation(k){return async(_root,{phase,kind,pskb,expectedSendJsonHex})=>{
 const errors=[];
 if(!['offer','accept'].includes(phase)||!['tick_to_kas','ca_to_kas'].includes(kind))errors.push('invalid_maker_phase');
 let bundle;try{bundle=k.PSKB.deserialize(pskb);}catch{errors.push('pskb_deserialize_failed');}finally{bundle?.free?.();}
 let data;try{data=decodePskbPayloadArray(pskb)[0];}catch{errors.push('pskb_payload_invalid');}
 const input=data?.inputs?.[0],global=data?.global;
 if(global?.inputsModifiable!==true||global?.outputsModifiable!==true)errors.push('pskb_modifiable_flags_invalid');
 if(!input||data.inputs.length!==1||!Array.isArray(data.outputs)||data.outputs.length!==1)errors.push('pskb_maker_shape_invalid');
 if(input){
  const script=fieldHex(input.redeemScript)||fieldHex(input.finalScriptSig),signature=fieldHex(input.signatureScript);
  const json=phase==='offer'?'"op":"list"':'"op":"send"';
  if(!hex(script)||!script.includes(Buffer.from('kasplex').toString('hex'))||!script.includes(Buffer.from(json).toString('hex'))||script.includes(Buffer.from('"to"').toString('hex')))errors.push('pskb_krc20_script_invalid');
  if(phase==='accept'&&(!hex(expectedSendJsonHex)||!script.includes(expectedSendJsonHex.toLowerCase())))errors.push('pskb_send_payload_changed');
  if(Number(input.sighashType)!==5||!signature.startsWith('41')||!signature.includes('84'))errors.push('pskb_sighash_invalid');
 }
 return {ok:errors.length===0,errors,warnings:[]};
};}

export function createOpenMakerCoordinator({k,rpcPool,registry,runtime,appSigning,journal,store,queue,origin}){
 const offers=createOfferServer({k,journal,store,origin,localOpenMaker:true});
 const ctx={repoRoot:'desktop',decodePskbPayloadArray,encodePskbPayloadArray,normalizeOpCheckSigSignature64,encodePushOnlyP2shSigScript,validateOpenSwapPskbV2:makerValidation(k)};
 function selected(network,id){
  if(!['mainnet','testnet'].includes(network)||typeof id!=='string'||registry.list(network).activeId!==id)throw Error('Select the matching wallet first.');
  return appSigning.publicIdentity({network,id});
 }
 function operation(owner,operationId){if(!uuid(operationId))throw Error('Invalid saved offer operation.');const record=offers.restore(owner,operationId);if(!record||record.identity.address!==selected(record.identity.network,owner).address)throw Error('Saved offer belongs to another wallet.');return record;}
 function phase(record){return record.phases.offer_authorize?'offer_authorize':record.phases.offer_list?'offer_list':'offer_commit';}
 function summary(record){const stage=phase(record),p=record.phases[stage],row=journal.get(p.request.requestId);return {operationId:record.operationId,stage:record.completion?'ready':stage,requestId:p.request.requestId,signed:!!row?.result,offerId:record.completion?.offerId||null};}
 function pending(owner){return Object.values(store.read()).filter(r=>r.owner===owner&&r.phases?.offer_commit&&(!r.completion||!queue.get(r.completion.offerId))).map(summary);}
 async function analyze(q){
  if(!plain(q)||Object.keys(q).sort().join(',')!=='amount,asset,buyAmount,description,id,infoUrl,network,ttl'||typeof q.asset!=='string'||typeof q.amount!=='string'||typeof q.buyAmount!=='string'||typeof q.description!=='string'||typeof q.infoUrl!=='string'||!Number.isSafeInteger(q.ttl))throw Error('Invalid Open offer form.');
  const identity=selected(q.network,q.id);
  const fresh=(await runtime.execute({op:'refresh',network:q.network,id:q.id})).snapshot;
  const row=fresh.rows.find(r=>r.id===q.asset&&r.id!=='KAS'&&r.kind!=='kcc20');
  if(!row||typeof row.amount!=='string'||!Number.isSafeInteger(row.decimals))throw Error('This KRC20 holding is unavailable. Refresh Holdings.');
  const body={sell:{type:'KRC20',symbol:row.id,name:row.name},buy:{type:'KAS',symbol:'KAS'},sell_amount:q.amount,buy_amount:q.buyAmount,ttl:q.ttl,partial:{enabled:false},receiveEndpoint:{address:identity.address}};
  const active={id:q.id,wallet_type:'standard',network:q.network,address0:identity.address,user_pubkey:identity.publicKey};
  const analysis=analyzeOpenSwapRequest(body,active),blockers=[...analysis.blockers],notes=[];
  const raw=toBaseUnits(q.amount,row.decimals),held=toBaseUnits(row.amount,row.decimals);
  const solvent=!!raw&&!!held&&BigInt(raw)>0n&&BigInt(raw)<=BigInt(held);
  if(!solvent)blockers.push('insufficient_offered_asset_balance');
  let metadata=null;
  try{metadata=await publicAnalyzerMetadata(q.network,q.asset);}catch{notes.push('Analyzer: public token metadata is unavailable; retry analysis to see supply and activity.');}
  const price=Number(q.buyAmount)/Number(q.amount);
  const ca=q.asset.startsWith('CA:')?q.asset.slice(3):metadata?.ca||null;
  const out={ok:blockers.length===0,blockers,notes,trade:{sell:body.sell,buy:body.buy,sell_amount:q.amount,buy_amount:q.buyAmount,ttl:q.ttl,partial:{enabled:false}},sell_amount:q.amount,buy_amount:q.buyAmount,ttl:q.ttl,receiveEndpoint:body.receiveEndpoint,price:Number.isFinite(price)?price:null,
   assetMeta:{sell:{symbol:q.asset,ticker:q.asset.startsWith('CA:')?'':q.asset,name:metadata?.name||row.name||'',kind:q.asset.startsWith('CA:')?'CA':'TICK',decimals:row.decimals,ca,totalMinted:metadata?.totalMinted||null,maxSupply:metadata?.maxSupply||null,holderTotal:metadata?.holderTotal||null,transferTotal:metadata?.transferTotal||null,mintTotal:metadata?.mintTotal||null},buy:{symbol:'KAS',ticker:'KAS',name:'Kaspa',decimals:8,kind:'KAS'}},
   solvency:{sell_ok:solvent,held_amount:Number(row.amount),held_decimals:row.decimals}};
  return {out,payload:body,blockers,notes,fromAddress:identity.address};
 }
 async function start(q){
  if(!plain(q)||Object.keys(q).sort().join(',')!=='amount,asset,buyAmount,description,id,infoUrl,network,ttl'||typeof q.asset!=='string'||typeof q.amount!=='string'||typeof q.buyAmount!=='string'||typeof q.description!=='string'||typeof q.infoUrl!=='string'||!Number.isSafeInteger(q.ttl))throw Error('Invalid Open offer form.');
  const identity=selected(q.network,q.id);
  if(pending(q.id).length)throw Error('Resume the saved Open offer before making another.');
  const fresh=(await runtime.execute({op:'refresh',network:q.network,id:q.id})).snapshot;
  const row=fresh.rows.find(r=>r.id===q.asset&&r.id!=='KAS'&&r.kind!=='kcc20');
  if(!row||typeof row.amount!=='string'||!Number.isSafeInteger(row.decimals)||row.decimals<0||row.decimals>18)throw Error('This KRC20 holding is unavailable. Refresh Holdings.');
  const active={id:q.id,wallet_type:'standard',network:q.network,address0:identity.address,user_pubkey:identity.publicKey};
  const body={sell:{type:'KRC20',symbol:row.id,name:row.name},buy:{type:'KAS',symbol:'KAS'},sell_amount:q.amount,buy_amount:q.buyAmount,ttl:q.ttl,partial:{enabled:false},offerDescription:q.description,offerInfoUrl:q.infoUrl};
  const analysis=analyzeOpenSwapRequest(body,active);
  if(analysis.blockers.length)throw Error('Offer Maker Analyzer: '+analysis.blockers.join(', '));
  const raw=toBaseUnits(q.amount,row.decimals),held=toBaseUnits(row.amount,row.decimals);
  if(!raw||BigInt(raw)<=0n||!held||BigInt(raw)>BigInt(held))throw Error('The live token balance is insufficient or the amount precision is invalid.');
  const networkId=q.network==='mainnet'?'mainnet':'testnet-10',rpc=await rpcPool.get(q.network),fee=await rpc.getFeeEstimate(),rate=fee?.estimate?.normalBuckets?.[0]?.feerate;
  if(typeof rate!=='number'||!Number.isFinite(rate)||rate<=0)throw Error('Open offer fee estimate is unavailable.');
  const built=await buildOpenMakerCommit({active,normalized:analysis.normalized,sellMeta:{baseAmountStr:raw,sellName:row.name},networkId,rpc,effectiveFeeRate:applyKrc20ToccataFeeRateFloor(q.network==='mainnet'?'mainnet':'tn10',rate),desktop:true,userId:q.id,cfg:{}});
  if(!built.ok)throw Error('Offer preparation: '+(built.body?.reason||'unavailable'));
  const operationId=randomUUID(),input={kind:'maker',asset:q.asset,amount:q.amount,buyAmount:q.buyAmount,ttl:q.ttl,description:q.description,infoUrl:q.infoUrl};
  try{
   if(built.unsignedCommit.length!==1)throw Error('Open offer requires one commit transaction.');
   const prepared=await offers.prepare({owner:q.id,identity,operationId,stage:'offer_commit',terms:desktopMakerTerms(built.cached),transaction:built.unsignedCommit[0].tx,context:desktopMakerCache(built.cached,built.rid),input});
   return {operationId,stage:'offer_commit',request:prepared.request,analysis:{notes:analysis.notes,normalized:analysis.normalized}};
  }finally{for(const tx of built.commitPtxs)tx.free?.();}
 }
 async function finishListing(network,id,record,packaged=null){
  const p=record.phases.offer_authorize;
  if(!p||!appSigning.savedResult(p.request.requestId)||!appSigning.savedResult(record.phases.offer_list.request.requestId))
   throw Error('The offer has not finished signing.');
  const confirmation=await checkOfferListing(k,p.request);
  if(confirmation.state!=='confirmed')return {stage:'confirming',operationId:record.operationId,confirmation};
  if(!packaged){
   const result=appSigning.savedResult(p.request.requestId);
   const signature=JSON.parse(result.transactions[0]).inputs?.[0]?.signatureScript;
   if(!/^41[0-9a-f]{128}84/i.test(signature||''))throw Error('Saved authorization signature has changed.');
   const cached=hydrateDesktopOfferCache(structuredClone(p.context.cache));
   packaged=await buildOpenMakerPackage({cached,sendSignature0:signature.slice(2,130),ctx});
   if(!packaged.ok)throw Error('Offer package: '+(packaged.body?.reason||'unavailable'));
  }
  selected(network,id);
  const completion={stage:'send_submit',offerId:packaged.offerId,offerBlob:packaged.offerBlob};
  offers.complete(id,record.operationId,completion);
  return saveReady(network,id,record,completion);
 }
 function saveReady(network,id,record,completion){
  queue.putReady({offerId:completion.offerId,offerBlob:completion.offerBlob,operationId:record.operationId,
   walletId:id,maker:record.identity.address,network});
  return {stage:'ready',offerId:completion.offerId};
 }
 async function advance({network,id,operationId}){
  selected(network,id);let record=operation(id,operationId);
  if(record.completion)return saveReady(network,id,record,record.completion);
  const current=phase(record),p=record.phases[current],result=appSigning.savedResult(p.request.requestId);
  if(!result)return {stage:'sign',operationId,request:p.request};
  await offers.receive({owner:id,operationId,result});
  const rpc=await rpcPool.get(network),cached=hydrateDesktopOfferCache(structuredClone(p.context.cache));
  if(current==='offer_commit'){
   const submitted=await offers.submit({owner:id,operationId,result,rpc});
   if(!/^[0-9a-f]{64}$/.test(submitted.txid||''))throw Error('Commit transaction ID is unavailable. Check status before retrying.');
   const built=await buildOpenMakerList({cached,commitTxids:[submitted.txid],rpc,sleepMs:ms=>new Promise(resolve=>setTimeout(resolve,ms)),desktop:true,encodePushOnlyP2shSigScript});
   if(!built.ok)throw Error('Offer listing: '+(built.body?.reason||'unavailable'));
   const prepared=await offers.prepare({owner:id,identity:record.identity,operationId,stage:'offer_list',terms:record.terms,transaction:built.txToSignSafeJson,parentRequestId:p.request.requestId,listing:null,context:desktopMakerCache(cached,p.context.offerRid),input:record.input});
   return {stage:'sign',operationId,request:prepared.request};
  }
  if(current==='offer_list'){
   const signature=JSON.parse(result.transactions[0]).inputs?.[0]?.signatureScript;
   if(!/^41[0-9a-f]{128}84/i.test(signature||''))throw Error('Saved list signature has changed.');
   const built=await buildOpenMakerAuthorization({cached,signature0:signature.slice(2,130),ctx});
   if(!built.ok)throw Error('Offer authorization: '+(built.body?.reason||'unavailable'));
   const prepared=await offers.prepare({owner:id,identity:record.identity,operationId,stage:'offer_authorize',terms:record.terms,transaction:built.sendTxToSignSafeJson,parentRequestId:p.request.requestId,listing:{transactionId:built.listRevealTxid,index:built.p2shSendIndex,amountSompi:String(built.p2shSendSompi)},context:desktopMakerCache(cached,p.context.offerRid),input:record.input});
   return {stage:'sign',operationId,request:prepared.request};
  }
  const signature=JSON.parse(result.transactions[0]).inputs?.[0]?.signatureScript;
  if(!/^41[0-9a-f]{128}84/i.test(signature||''))throw Error('Saved authorization signature has changed.');
  const packaged=await buildOpenMakerPackage({cached,sendSignature0:signature.slice(2,130),ctx});
  if(!packaged.ok)throw Error('Offer package: '+(packaged.body?.reason||'unavailable'));
  const submitted=await offers.submit({owner:id,operationId,result:appSigning.savedResult(record.phases.offer_list.request.requestId),rpc});
  if(submitted.txid!==cached.listRevealTxid)throw Error('Listing transaction ID differs. Keep the saved operation.');
  return finishListing(network,id,record,packaged);
 }
 return Object.freeze({
  start,advance,analyze,
  async check({network,id,operationId}){
   selected(network,id);
   const record=operation(id,operationId);
   return record.completion?saveReady(network,id,record,record.completion):finishListing(network,id,record);
  },
  savedListing({network,id},offerId){
   const queued=queue.get(offerId),identity=selected(network,id);
   if(!queued||queued.walletId!==id||queued.network!==network||queued.maker!==identity.address||
      !['ready','publishing','published'].includes(queued.status))throw Error('Select a saved offer for this wallet.');
   const record=operation(id,queued.operationId),authorization=record.phases.offer_authorize?.request;
   if(record.completion?.offerId!==offerId||record.completion.offerBlob!==queued.offerBlob||
      !authorization?.listing||!appSigning.savedResult(authorization.requestId)||
      authorization.publicKey!==identity.publicKey||authorization.source!==identity.address)
    throw Error('The original signed listing for this offer is unavailable.');
   return {offerBlob:queued.offerBlob,terms:authorization.terms,listing:authorization.listing};
  },
  status({network,id}){selected(network,id);return pending(id);}
 });
}
