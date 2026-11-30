import {kcc20BurnComputeBudget} from './kcc20-program.mjs';
// Read-only reconciliation of a previously journaled signed transaction.
// Absence, timeouts, and rejected RPC replies are never proof of non-payment.
const ID=/^[0-9a-f]{64}$/;
const ORIGINS={mainnet:'https://api.kaspa.org',testnet:'https://api-tn10.kaspa.org'};
const integer=v=>{if(typeof v==='number'&&!Number.isSafeInteger(v))throw Error('Unsafe recovery amount.');if(!/^\d+$/.test(String(v)))throw Error('Invalid recovery amount.');return String(BigInt(v));};
const bounded=async fn=>{let timer;try{return await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Recovery lookup timed out.')),8000);})]);}finally{clearTimeout(timer);}};
export function savedTransaction(k,text,network){
 if(!Object.hasOwn(ORIGINS,network))throw Error('Invalid recovery network.');
 const safe=JSON.parse(text),tx=k.Transaction.deserializeFromSafeJSON(text);
 try{
  tx.finalize();if(!ID.test(safe.id)||tx.id!==safe.id)throw Error('Saved transaction identity changed.');
  const networkId=network==='mainnet'?'mainnet':'testnet-10',outputs=tx.outputs;
  let facts;
  try{facts=outputs.map((output,index)=>{const script=output.scriptPublicKey;let address;
   try{address=k.addressFromScriptPublicKey(script,networkId);return {index,amount:String(output.value),script:script.toJSON(),address:address?.toString()};}finally{script.free();address?.free();}
  });}finally{outputs.forEach(o=>o.free());}
  const inputs=safe.inputs.map(i=>{const a=k.addressFromScriptPublicKey(i.utxo.scriptPublicKey,networkId);
   try{return {transactionId:i.transactionId,index:i.index,amount:integer(i.utxo.amount),script:i.utxo.scriptPublicKey,address:a?.toString()};}finally{a?.free();}});
  if(inputs.some(i=>!i.address)||facts.some(o=>!o.address))throw Error('Unsupported recovery script.');
  return {safe,outputs:facts,inputs};
 }finally{tx.free();}
}
function scriptEqual(k,actual,expected){
 const normalized=value=>{let tx;try{
  tx=new k.Transaction({version:0,inputs:[],outputs:[{value:0n,scriptPublicKey:value}],lockTime:0n,subnetworkId:'0'.repeat(40),gas:0n,payload:''});
  const script=tx.toJSON().outputs[0].scriptPublicKey;return [script.version,script.script.toLowerCase()].join(':');
 }finally{tx?.free();}};
 try{return normalized(actual)===normalized(expected);}catch{return false;}
}
function entryMatches(k,entry,fact){try{return entry?.isCoinbase===false&&integer(entry.amount)===fact.amount&&scriptEqual(k,entry.scriptPublicKey,fact.script);}catch{return false;}}
export function acceptedRecordMatches(record,facts){
 const {safe,inputs,outputs}=facts;
 if(record?.transaction_id!==safe.id||record.is_accepted!==true||!ID.test(record.accepting_block_hash)||record.version!==safe.version||record.subnetwork_id!==safe.subnetworkId||(record.payload||'')!==(safe.payload||''))return false;
 // The public history API represents a genuinely output-free transaction as null.
 // Only normalize it when the exact locally saved transaction also has no outputs.
 const recordOutputs=record.outputs===null&&outputs.length===0?[]:record.outputs;
 if(!Array.isArray(record.inputs)||record.inputs.length!==inputs.length||!Array.isArray(recordOutputs)||recordOutputs.length!==outputs.length)return false;
 const inByIndex=new Map(record.inputs.map(i=>[i.index,i])),outByIndex=new Map(recordOutputs.map(o=>[o.index,o]));
 if(inByIndex.size!==inputs.length||outByIndex.size!==outputs.length)return false;
 try{return inputs.every((i,index)=>{const r=inByIndex.get(index);return r?.transaction_id===safe.id&&r.previous_outpoint_hash===i.transactionId&&String(r.previous_outpoint_index)===String(i.index)&&r.signature_script===safe.inputs[index].signatureScript;})&&
  outputs.every(o=>{const r=outByIndex.get(o.index);return r?.transaction_id===safe.id&&integer(r.amount)===o.amount&&r.script_public_key===o.script.script&&r.script_public_key_address===o.address&&!r.covenant_id&&r.covenant_authorizing_input==null;});
 }catch{return false;}
}
// KCC20 genesis keeps its covenant-bearing outputs. Only a full accepted
// historical record matching the saved signed bytes proves this transaction.
// The generic no-covenant matcher above remains the KRC20/Offers/Direct rule.
export function acceptedKcc20DeployRecordMatches(record,facts){
 const {safe,outputs}=facts;
 if(!Array.isArray(safe.outputs)||safe.outputs.length!==outputs.length||![2,3].includes(outputs.length)||
  !safe.outputs[0]?.covenant||safe.outputs.at(-1)?.covenant!==null)return false;
 return acceptedKcc20RecordMatches(record,facts);
}
function acceptedKcc20RecordMatches(record,facts,{v1Refund=false}={}){
 const {safe,inputs,outputs}=facts;
 if(record?.transaction_id!==safe.id||record.is_accepted!==true||!ID.test(record.accepting_block_hash)||
  record.version!==safe.version||record.subnetwork_id!==safe.subnetworkId||!(record.payload===safe.payload||record.payload===null&&safe.payload==='')||
  !Array.isArray(record.inputs)||record.inputs.length!==inputs.length||!Array.isArray(record.outputs)||record.outputs.length!==outputs.length||
  !Array.isArray(safe.outputs)||safe.outputs.length!==outputs.length)return false;
 const inByIndex=new Map(record.inputs.map(i=>[i.index,i])),outByIndex=new Map(record.outputs.map(o=>[o.index,o]));
 if(inByIndex.size!==inputs.length||outByIndex.size!==outputs.length)return false;
 try{return inputs.every((input,index)=>{const r=inByIndex.get(index),expected=safe.inputs[index];
   return r?.transaction_id===safe.id&&r.previous_outpoint_hash===input.transactionId&&
    String(r.previous_outpoint_index)===String(input.index)&&r.signature_script===expected.signatureScript&&
    // A v1 refund's authority input uses computeBudget on chain. The SDK
    // still records a local sigOpCount of 1 for its signature witness.
    ((v1Refund&&safe.version===1&&index===1&&[null,0,'0'].includes(r.sig_op_count))||
      (r.sig_op_count===null?expected.sigOpCount===0:String(r.sig_op_count)===String(expected.sigOpCount)))&&
    String(r.compute_budget)===String(expected.computeBudget)&&
    r.covenant_id===expected.utxo.covenantId;
  })&&outputs.every(output=>{const r=outByIndex.get(output.index),covenant=safe.outputs[output.index].covenant;
   return r?.transaction_id===safe.id&&integer(r.amount)===output.amount&&
    r.script_public_key===output.script.script&&r.script_public_key_address===output.address&&
    r.covenant_id===(covenant?.covenantId??null)&&
    r.covenant_authorizing_input===(covenant?.authorizingInput??null);
  });}catch{return false;}
}
async function historical(fetchImpl,network,id){
 const r=await fetchImpl(`${ORIGINS[network]}/transactions/${id}`,{method:'GET',headers:{Accept:'application/json'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!r.ok||!r.body)return null;
 const chunks=[];let size=0;
 for await(const chunk of r.body){size+=chunk.length;if(size>2*1024*1024)throw Error('Recovery response too large.');chunks.push(Buffer.from(chunk));}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function reconcileKcc20Deploy({k,network,text,fetchImpl=globalThis.fetch}){
 const facts=savedTransaction(k,text,network),transactionId=facts.safe.id;
 try{if(acceptedKcc20DeployRecordMatches(await historical(fetchImpl,network,transactionId),facts))
  return {status:'accepted',source:'https-indexer',transactionId};}catch{}
 return {status:'unknown',reason:'kcc20_deploy_acceptance_unresolved',transactionId};
}
export function acceptedKcc20TransferRecordMatches(record,facts){
 const safe=facts?.safe,inputs=safe?.inputs,outputs=safe?.outputs;
 if(safe?.version!==1||!Array.isArray(inputs)||inputs.length<2||inputs.length>9||
  !Array.isArray(outputs)||![2,3].includes(outputs.length))return false;
 const assetId=inputs[0]?.utxo?.covenantId;
 if(!ID.test(assetId)||inputs.slice(1).some(input=>input?.utxo?.covenantId!==null)||
  outputs.at(-1)?.covenant!==null||
  outputs.slice(0,-1).some(output=>output.covenant?.covenantId!==assetId||
   output.covenant.authorizingInput!==0))return false;
 return acceptedKcc20DeployRecordMatches(record,facts);
}
export async function reconcileKcc20Transfer({k,network,text,fetchImpl=globalThis.fetch}){
 if(typeof text!=='string'||text.length>2*1024*1024)throw Error('Invalid saved Final KCC20 transaction.');
 const facts=savedTransaction(k,text,network),transactionId=facts.safe.id;
 try{if(acceptedKcc20TransferRecordMatches(await historical(fetchImpl,network,transactionId),facts))
  return {status:'accepted',source:'https-indexer',transactionId};}catch{}
 return {status:'unknown',reason:'kcc20_transfer_acceptance_unresolved',transactionId};
}
// Open maker locks carry the locked token on output 0 and authority on output 1.
// A partial lock also returns a token remainder on output 2.
export function acceptedKcc20OpenMakerRecordMatches(record,facts){
 const safe=facts?.safe,inputs=safe?.inputs,outputs=safe?.outputs;
 if(safe?.version!==1||!Array.isArray(inputs)||inputs.length<2||inputs.length>9||
  !Array.isArray(outputs)||![3,4].includes(outputs.length))return false;
 const assetId=inputs[0]?.utxo?.covenantId;
 if(!ID.test(assetId)||inputs.slice(1).some(input=>input?.utxo?.covenantId!==null)||
  outputs[0]?.covenant?.covenantId!==assetId||outputs[0].covenant.authorizingInput!==0||
  outputs[1]?.covenant!==null||
  (outputs.length===4?(outputs[2]?.covenant?.covenantId!==assetId||
    outputs[2].covenant.authorizingInput!==0||outputs[3]?.covenant!==null):
    outputs[2]?.covenant!==null))return false;
 return acceptedKcc20RecordMatches(record,facts);
}
export async function reconcileKcc20OpenMakerLock({k,network,text,fetchImpl=globalThis.fetch}){
 if(typeof text!=='string'||text.length>2*1024*1024)throw Error('Invalid saved Final KCC20 maker lock.');
 const facts=savedTransaction(k,text,network),transactionId=facts.safe.id;
 try{if(acceptedKcc20OpenMakerRecordMatches(await historical(fetchImpl,network,transactionId),facts))
  return {status:'accepted',source:'https-indexer',transactionId};}catch{}
 return {status:'unknown',reason:'kcc20_maker_lock_acceptance_unresolved',transactionId};
}
export function acceptedKcc20OpenSpendRecordMatches(record,facts,branch){
 const safe=facts?.safe,inputs=safe?.inputs,outputs=safe?.outputs;
 if(!['claim','refund'].includes(branch)||safe?.version!==1||
  !Array.isArray(inputs)||!Array.isArray(outputs)||
  (branch==='claim'?(inputs.length<3||inputs.length>10):inputs.length!==2)||
  outputs.length!==(branch==='claim'?4:2))return false;
 const assetId=inputs[0]?.utxo?.covenantId,lockId=inputs[0]?.transactionId;
 if(!ID.test(assetId)||!ID.test(lockId)||inputs[0]?.index!==0||
  inputs[1]?.transactionId!==lockId||inputs[1]?.index!==1||
  inputs.slice(1).some(input=>input.utxo?.covenantId!==null)||
  (branch==='refund'?![0,1].includes(inputs[1].sigOpCount):inputs[1].sigOpCount!==0)||
  branch==='claim'&&inputs.slice(2).some(input=>input.sigOpCount!==0))return false;
 const holder=branch==='claim'?outputs[1]:outputs[0];
 if(holder?.covenant?.covenantId!==assetId||holder.covenant.authorizingInput!==0||
  outputs.some((output,index)=>output!==holder&&output.covenant!==null))return false;
 return acceptedKcc20RecordMatches(record,facts,{v1Refund:branch==='refund'});
}
export async function reconcileKcc20OpenSpend({k,network,text,branch,fetchImpl=globalThis.fetch,rpc}){
 if(typeof text!=='string'||text.length>2*1024*1024||!['claim','refund'].includes(branch))
  throw Error('Invalid saved Final KCC20 Open spend.');
 const facts=savedTransaction(k,text,network),transactionId=facts.safe.id;
 let historyStatus;
 try{
  const record=await bounded(()=>historical(async(...args)=>{
   const response=await fetchImpl(...args);historyStatus=response.status;return response;
  },network,transactionId));
  if(acceptedKcc20OpenSpendRecordMatches(record,facts,branch))
   return {status:'accepted',source:'https-indexer',transactionId};
 }catch{}
 if(branch==='refund'&&rpc&&historyStatus===404){
  try{
   const [info,sync]=await bounded(()=>Promise.all([rpc.getServerInfo(),rpc.getSyncStatus()]));
   const expectedNetwork=network==='mainnet'?'mainnet':'testnet-10';
   if(info?.networkId!==expectedNetwork||info.isSynced!==true||info.hasUtxoIndex!==true||sync?.isSynced!==true)
    throw Error('Final KCC20 refund node evidence is unavailable.');
   try{
    const response=await bounded(()=>rpc.getMempoolEntry({transactionId,includeOrphanPool:true,filterTransactionPool:false}));
    if(response?.mempoolEntry){
     let tx;try{tx=new k.Transaction(response.mempoolEntry.transaction);tx.finalize();
      if(tx.id===transactionId)return {status:'pending',source:'rpc-mempool',transactionId};
     }finally{tx?.free();}
    }
    throw Error('Final KCC20 refund mempool evidence is ambiguous.');
   }catch(error){
    const message=String(error instanceof Error?error.message:error);
    if(message!==`RPC Server (remote error) -> Transaction ${transactionId} not found`)
     throw Error('Final KCC20 refund mempool evidence is unavailable.');
   }
   const addresses=[...new Set(facts.inputs.map(input=>input.address))];
   const response=await bounded(()=>rpc.getUtxosByAddresses({addresses}));
   if(!Array.isArray(response?.entries))throw Error('Final KCC20 refund inputs are unresolved.');
   const exact=facts.inputs.every((input,index)=>{
    const matches=response.entries.filter(entry=>{
     const point=entry?.outpoint?.toJSON?.()??entry?.outpoint;
     return point?.transactionId===input.transactionId&&point.index===input.index;
    });
    if(matches.length!==1||!entryMatches(k,matches[0],input))return false;
    const entry=matches[0],saved=facts.safe.inputs[index].utxo;
    const covenant=entry.entry?.covenantId;
    return (covenant==null?null:String(covenant))===(saved.covenantId??null)&&
     String(entry.blockDaaScore)===String(saved.blockDaaScore);
   });
   if(exact)return {status:'retryable',source:'history-404+mempool-absent+rpc-unspent',transactionId};
  }catch{}
 }
 return {status:'unknown',reason:'kcc20_open_spend_acceptance_unresolved',transactionId};
}
// A history match proves acceptance, while this separate RPC snapshot proves
// both exact lock outpoints are presently unspent. Callers must recheck later.
export async function checkKcc20OpenLivePair({k,network,text,rpc,fetchImpl=globalThis.fetch}){
 const accepted=await reconcileKcc20OpenMakerLock({k,network,text,fetchImpl});
 if(accepted.status!=='accepted')return accepted;
 const facts=savedTransaction(k,text,network),transactionId=facts.safe.id;
 const unavailable=reason=>({status:'unavailable',reason,transactionId});
 const [holder,authority]=facts.outputs;
 if(!holder?.address||!authority?.address||holder.address===authority.address)
  return unavailable('kcc20_maker_lock_outputs_unavailable');
 let entries;
 try{
  const response=await bounded(()=>rpc.getUtxosByAddresses({addresses:[holder.address,authority.address]}));
  entries=response?.entries;
  if(!Array.isArray(entries))throw Error('Invalid Final KCC20 UTXO response.');
 }catch{return {status:'unknown',reason:'kcc20_maker_lock_utxos_unresolved',transactionId};}
 const outputs=[];
 for(const fact of [holder,authority]){
  const matches=entries.filter(entry=>{
   const point=entry?.outpoint?.toJSON?.()??entry?.outpoint;
   return point?.transactionId===transactionId&&point.index===fact.index;
  });
  if(matches.length!==1)return unavailable('kcc20_maker_lock_pair_unavailable');
  const entry=matches[0],point=entry.outpoint?.toJSON?.()??entry.outpoint;
  const covenant=entry.entry?.covenantId;
  const expectedCovenant=facts.safe.outputs[fact.index].covenant?.covenantId??null;
  const daa=String(entry.blockDaaScore);
  if(point?.transactionId!==transactionId||point.index!==fact.index||
   !entryMatches(k,entry,fact)||
   (covenant==null?null:String(covenant))!==expectedCovenant||
   !/^(0|[1-9][0-9]*)$/.test(daa))return unavailable('kcc20_maker_lock_pair_changed');
  outputs.push(Object.freeze({index:fact.index,address:fact.address,amountSompi:fact.amount,
   scriptPublicKey:Object.freeze({...fact.script}),covenantId:expectedCovenant,blockDaaScore:daa}));
 }
 return Object.freeze({status:'live',source:'https-indexer+rpc-utxo',transactionId,
  outputs:Object.freeze(outputs)});
}
// Caller first qualifies the immutable Issue request with the pinned program.
// History establishes the predecessor binding; a separate fresh RPC check must
// still establish that this exact output is unspent before/after approval.
export async function checkKcc20IssueSource({k,request,review,fetchImpl=globalThis.fetch}){
 const facts=savedTransaction(k,request.transactions[0],request.network),input=facts.inputs[0],expected=facts.safe.inputs[0];
 const transactionId=input.transactionId;
 try{
  const record=await bounded(()=>historical(fetchImpl,request.network,transactionId));
  const outputs=record?.outputs;
  if((request.profile==='oma-kcc20-issue-v1'&&request.stage==='issue'||
      request.profile==='oma-kcc20-ownership-v1'&&request.stage==='change-owner')&&
   expected.utxo.covenantId===request.assetCovenantId&&ID.test(request.assetCovenantId)&&
   input.address===review.sourceControllerAddress&&record?.transaction_id===transactionId&&
   record.is_accepted===true&&ID.test(record.accepting_block_hash)&&record.version===1&&
   record.subnetwork_id==='0'.repeat(40)&&(record.payload===null||record.payload==='')&&
   Array.isArray(outputs)&&new Set(outputs.map(o=>o.index)).size===outputs.length){
   const matches=outputs.filter(o=>o.index===input.index),output=matches[0];
   if(matches.length===1&&output.transaction_id===transactionId&&integer(output.amount)===input.amount&&
    expected.utxo.scriptPublicKey.startsWith('0000')&&output.script_public_key===expected.utxo.scriptPublicKey.slice(4)&&
    output.script_public_key_address===input.address&&
    output.covenant_id===request.assetCovenantId&&output.covenant_authorizing_input===0)
    return {status:'accepted',source:'https-indexer',transactionId,index:input.index};
  }
 }catch{}
 return {status:'unknown',reason:'kcc20_issue_source_unresolved',transactionId};
}
export const checkKcc20OwnershipSource=checkKcc20IssueSource;
export async function reconcileKcc20Issue({k,network,text,fetchImpl=globalThis.fetch}){
 if(typeof text!=='string'||text.length>262144)throw Error('Invalid saved KCC20 Issue transaction.');
 const facts=savedTransaction(k,text,network),safe=facts.safe,transactionId=safe.id;
 try{if(safe.outputs.length===3&&safe.inputs[0]?.computeBudget===28&&
  safe.inputs.slice(1).every(input=>input.computeBudget===10&&input.sigOpCount===0)&&
  safe.inputs[0].sigOpCount===0&&
  acceptedKcc20TransferRecordMatches(await bounded(()=>historical(fetchImpl,network,transactionId)),facts))
   return {status:'accepted',source:'https-indexer',transactionId};}catch{}
 return {status:'unknown',reason:'kcc20_issue_acceptance_unresolved',transactionId};
}
function acceptedOutputEvidence(k,entries,facts){
 const id=facts.safe.id;
 for(const output of facts.outputs){
  const found=entries.find(entry=>entry.outpoint?.transactionId===id&&entry.outpoint.index===output.index);
  if(found){
   if(!entryMatches(k,found,output))return {status:'unknown',reason:'inconsistent_output'};
   return {status:'accepted',source:'rpc-utxo',transactionId:id};
  }
 }
 return null;
}

export async function confirmKasTransactions({k,rpcPool,network,transactions,txids,fetchImpl=globalThis.fetch}){
 const batch=transactions.map(text=>savedTransaction(k,text,network));
 if(batch.some((facts,index)=>facts.safe.id!==txids[index]))throw Error('Saved KAS transaction identity changed.');
 // Testnet holdings use the same node. Mainnet holdings use the public indexer.
 let entries=[];
 if(network==='testnet'){
  const addresses=[...new Set(batch.flatMap(facts=>facts.outputs.map(output=>output.address)))];
  try{
   const response=await bounded(async()=>{
    const rpc=await rpcPool.get(network);
    return rpc.getUtxosByAddresses({addresses});
   });
   if(Array.isArray(response?.entries))entries=response.entries;
  }catch{}
 }
 const accepted=await Promise.all(batch.map(async facts=>{
  const evidence=acceptedOutputEvidence(k,entries,facts);
  if(evidence)return evidence.status==='accepted';
  // An earlier transaction in a batch may have had its outputs spent already.
  try{return acceptedRecordMatches(await historical(fetchImpl,network,facts.safe.id),facts);}
  catch{return false;}
 }));
 return accepted.every(Boolean);
}

export async function reconcileTransaction({k,rpc,network,text,fetchImpl=globalThis.fetch}){
 const facts=savedTransaction(k,text,network),id=facts.safe.id,addresses=[...new Set([...facts.outputs,...facts.inputs].map(f=>f.address))];
 let entries=null;
 try{const response=await bounded(()=>rpc.getUtxosByAddresses({addresses}));if(Array.isArray(response?.entries))entries=response.entries;}catch{}
 if(entries){
  const evidence=acceptedOutputEvidence(k,entries,facts);
  if(evidence)return evidence;
 }
 try{
  const entry=(await bounded(()=>rpc.getMempoolEntry({transactionId:id,includeOrphanPool:false,filterTransactionPool:false})))?.mempoolEntry;
  if(entry?.isOrphan===false&&entry.transaction){let tx;try{tx=new k.Transaction(entry.transaction);tx.finalize();if(tx.id===id)return {status:'pending',source:'rpc-mempool',transactionId:id};}finally{tx?.free();}}
 }catch{}
 // Only exact, still-unspent funding permits retrying the saved bytes. No replacement plan.
 if(entries&&facts.inputs.every(i=>{const e=entries.find(e=>e.outpoint?.transactionId===i.transactionId&&e.outpoint.index===i.index);try{return e&&entryMatches(k,e,i);}catch{return false;}}))
  return {status:'retryable',source:'rpc-unspent',transactionId:id};
 try{if(acceptedRecordMatches(await historical(fetchImpl,network,id),facts))return {status:'accepted',source:'https-indexer',transactionId:id};}catch{}
 return {status:'unknown',reason:'acceptance_or_spend_unresolved',transactionId:id};
}

// Burn has no minter and a full selected-source Burn has no token output.
// Keep its shape gate separate; reuse the exact saved input/output comparison.
export function acceptedKcc20BurnRecordMatches(record,facts){
 const safe=facts?.safe,inputs=safe?.inputs,outputs=safe?.outputs;
 if(safe?.version!==1||!Array.isArray(inputs)||!Array.isArray(outputs)||![1,2].includes(outputs.length))return false;
 const assetId=inputs[0]?.utxo?.covenantId,holders=inputs.findIndex(input=>input?.utxo?.covenantId===null);
 const count=holders<0?inputs.length:holders,partial=outputs.length===2;
 if(!ID.test(assetId)||count<1||count>5||inputs.length-count>8||outputs.at(-1)?.covenant!==null||
  partial&&(outputs[0].covenant?.covenantId!==assetId||outputs[0].covenant.authorizingInput!==0))return false;
 if(inputs.some((input,index)=>input.sigOpCount!==0||input.utxo?.covenantId!==(index<count?assetId:null)||
  input.computeBudget!==(index<count?kcc20BurnComputeBudget(count,index,partial):10)))return false;
 return acceptedKcc20RecordMatches(record,facts);
}
export async function checkKcc20BurnSources({k,request,review,fetchImpl=globalThis.fetch}){
 const facts=savedTransaction(k,request.transactions[0],request.network),count=review.holderInputCount;
 const unknown={status:'unknown',reason:'kcc20_burn_source_unresolved'};
 if(request.profile!=='oma-kcc20-burn-v1'||request.stage!=='burn'||!ID.test(request.assetCovenantId)||
  !Number.isInteger(count)||count<1||count>5||review.sourceHolderAddresses?.length!==count)return unknown;
 try{
  const records=new Map();
  for(let index=0;index<count;index++){
   const input=facts.inputs[index],expected=facts.safe.inputs[index],id=input.transactionId;
   if(!records.has(id))records.set(id,await bounded(()=>historical(fetchImpl,request.network,id)));
   const record=records.get(id),outputs=record?.outputs;
   if(expected.utxo.covenantId!==request.assetCovenantId||input.address!==review.sourceHolderAddresses[index]||
    record?.transaction_id!==id||record.is_accepted!==true||!ID.test(record.accepting_block_hash)||record.version!==1||
    record.subnetwork_id!=='0'.repeat(40)||!(record.payload===null||record.payload==='')||!Array.isArray(outputs)||
    new Set(outputs.map(o=>o.index)).size!==outputs.length)return unknown;
   const matches=outputs.filter(o=>o.index===input.index),output=matches[0];
   if(matches.length!==1||output.transaction_id!==id||integer(output.amount)!==input.amount||
    !expected.utxo.scriptPublicKey.startsWith('0000')||output.script_public_key!==expected.utxo.scriptPublicKey.slice(4)||
    output.script_public_key_address!==input.address||output.covenant_id!==request.assetCovenantId||
    output.covenant_authorizing_input!==0)return unknown;
  }
  return {status:'accepted',source:'https-indexer',outpoints:review.sourceHolderOutpoints};
 }catch{return unknown;}
}
export async function reconcileKcc20Burn({k,network,text,fetchImpl=globalThis.fetch}){
 if(typeof text!=='string'||text.length>512*1024)throw Error('Invalid saved KCC20 Burn transaction.');
 const facts=savedTransaction(k,text,network),transactionId=facts.safe.id;
 try{if(acceptedKcc20BurnRecordMatches(await bounded(()=>historical(fetchImpl,network,transactionId)),facts))
  return {status:'accepted',source:'https-indexer',transactionId};}catch{}
 return {status:'unknown',reason:'kcc20_burn_acceptance_unresolved',transactionId};
}
