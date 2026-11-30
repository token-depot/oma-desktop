import {randomUUID} from 'node:crypto';
import {createCouponParser} from './engine/coupon-parser.mjs';
import {digest} from './transaction-review.mjs';
import {exactFields} from './wallet-registry.mjs';
export function createBroadcast({registry,state,chain,k,confirm,now=()=>Date.now()}){
 const approved=new Map(),busy=new Set();
 function selected(b){const l=registry.list(b.network);if(l.activeId!==b.walletId||!l.wallets.some(w=>w.id===b.walletId&&w.address===b.address))throw Error('Select the broadcast source wallet and network.');}
 function get(id){const b=state.batch(id);if(!b)throw Error('Broadcast batch not found.');selected(b);return b;}
 function sync(b){for(const row of b.rows){const op=row.operationId?state.operation(row.operationId):state.operations(b.walletId).find(o=>o.intent.batchId===b.id&&o.intent.batchRow===row.index);
  if(op){row.operationId=op.id;row.status=op.status;row.txids=Object.values(op.phases).flatMap(p=>p.txids||[]);}}
  b.status=b.rows.every(r=>r.status==='complete')?'complete':b.rows.some(r=>r.status==='unknown')?'unknown':b.rows.some(r=>r.operationId)?'in_progress':'ready';state.putBatch(b);return b;}
 return Object.freeze({
  async load(q){
   const l=registry.list(q.network),w=l.wallets.find(w=>w.id===q.id);if(!w||l.activeId!==q.id)throw Error('Select the broadcast source wallet.');
   if(typeof q.csv!=='string'||q.csv.length>1024*1024||q.csv.trim().startsWith('{'))throw Error('Load an OMA coupon subscriber CSV. Bridge fulfillment JSON remains in the existing app workflow.');
   exactFields(q.tokenMeta,['token','label','decimals','isKas','isCa','ca']);const m=q.tokenMeta;
   if(m.isKas||m.token==='KAS'||typeof m.token!=='string'||(!/^[A-Z0-9]{1,16}$/.test(m.token)&&!/^CA:[0-9a-f]{64}$/.test(m.token))||!Number.isInteger(m.decimals)||m.decimals<0||m.decimals>18||m.isCa!==m.token.startsWith('CA:'))throw Error('Choose a KRC20 asset with verified decimals.');
   const verified=await chain.tokenMetadata(q.network,q.id,m.token);if(verified.decimals!==m.decimals)throw Error('Token decimals changed. Refresh holdings before sending.');
   const parser=createCouponParser({tokenMeta:m,amountDisplay:q.amountDisplay,networkId:q.network==='mainnet'?'mainnet':'tn10',address:w.address});
   const list=parser.buildCouponBroadcastListFromCsv(q.csv);if(list.rows.length>200)throw Error('Use at most 200 recipients per desktop batch.');
   for(const r of list.rows)if(!k.Address.validate(r.to)||r.to===w.address)throw Error('Broadcast contains an invalid or source-wallet recipient.');
   const id='BATCH_'+await digest({walletId:q.id,network:q.network,token:m.token,amount:list.amountRaw,recipients:list.rows.map(r=>r.to).sort()});
   const old=state.batches(q.id).filter(b=>b.id===id||b.contentId===id).at(-1);if(old)return sync(old);
   const b={id,contentId:id,campaignNumber:1,walletId:q.id,address:w.address,network:q.network,token:m.token,decimals:m.decimals,amountDisplay:q.amountDisplay,amountRaw:list.amountRaw,createdAt:new Date(now()).toISOString(),status:'ready',rows:list.rows.map((r,index)=>({index,to:r.to,label:r.label,status:'pending',operationId:null,txids:[]}))};
   state.putBatch(b);return b;
  },
  async newCampaign(id){
   if(busy.has(id))throw Error('Broadcast is already running.');busy.add(id);
   try{
    let previous=sync(get(id));
    const successor=()=>state.batches(previous.walletId).find(b=>b.previousCampaignId===id);
    const existing=successor();if(existing)return sync(existing); // A repeated request is idempotent.
    if(previous.status!=='complete')throw Error('Finish the existing campaign before creating another.');
    const available=()=>!chain.status(previous.walletId).some(op=>!['complete','cancelled'].includes(op.status));
    if(!available())throw Error('A saved wallet operation must be resolved before a new campaign.');
    const verified=await chain.tokenMetadata(previous.network,previous.walletId,previous.token);if(verified.decimals!==previous.decimals)throw Error('Token decimals changed. Refresh holdings before sending.');
    if(!await confirm({title:'Create a new coupon campaign',message:'Prepare another payment to these same recipients?',detail:`Source: ${previous.address}\nNetwork: ${previous.network}\nAsset: ${previous.token}\nEach recipient: ${previous.amountDisplay} (${previous.amountRaw} base units)\nRecipients: ${previous.rows.length}\n${previous.rows.map(r=>r.to).join('\n')}\nThe previous campaign remains complete. This creates a separate campaign that can pay these recipients again. No transaction is signed now; Broadcast Batch still requires local signing approval.`}))throw Error('New campaign cancelled.');
    previous=sync(get(id));if(previous.status!=='complete'||!available())throw Error('Wallet operation changed while confirming the new campaign.');
    const raced=successor();if(raced)return sync(raced);
    const next={...previous,id:'BATCH_'+randomUUID(),contentId:previous.contentId||previous.id,previousCampaignId:previous.id,campaignNumber:(previous.campaignNumber||1)+1,createdAt:new Date(now()).toISOString(),status:'ready',rows:previous.rows.map(row=>({...row,status:'pending',operationId:null,txids:[]}))};
    state.putBatch(next);return next;
   }finally{busy.delete(id);}
  },
  async next(id){
   if(busy.has(id))throw Error('Broadcast is already running.');busy.add(id);
   try{let b=sync(get(id));if(b.status==='complete')return {batch:b,done:true};
    if(!approved.has(id)||approved.get(id)<now()){
     if(!await confirm({title:'Review coupon broadcast',message:`${b.network.toUpperCase()} · ${b.rows.length} recipients`,detail:`Source: ${b.address}\nAsset: ${b.token}\nEach recipient: ${b.amountDisplay}\n${b.rows.map(r=>r.to).join('\n')}\nEach transaction will require its own local signing review. Execution stops on the first failure. Completed rows are never sent again.`}))throw Error('Broadcast cancelled.');approved.set(id,now()+15*60*1000);
    }
    const row=b.rows.find(r=>r.status!=='complete');let intent;
    if(row.operationId&&row.status!=='cancelled')intent=chain.resume(row.operationId);
    else intent=await chain.begin({network:b.network,id:b.walletId,token:b.token,to:row.to,amount:b.amountRaw,useMax:false,tokenDecimals:b.decimals},{batchId:b.id,batchRow:row.index});
    row.operationId=intent.id;row.status='prepared';state.putBatch(b);return {batch:b,intent,done:false};
   }finally{busy.delete(id);}
  },
  get:id=>sync(get(id)),list:walletId=>state.batches(walletId).map(sync)
 });
}
