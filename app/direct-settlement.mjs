// A posted Direct authorization is not a settled sale. Verify the exact buyer
// continuation and its existing maker signature before asking public services.
import {DIRECT_PROFILE} from './direct-offer-request.mjs';
import {exact,inspectAppRequest,verifyAppResult} from './app-request.mjs';
import {canonical} from './transaction-review.mjs';
import {reconcileTransaction} from './transaction-recovery.mjs';
import {boundedJSON} from './issue-confirmation.mjs';
const BASE={mainnet:'https://api.kasplex.org/v1',testnet:'https://tn10api.kasplex.org/v1'};
export function directOutcome(body,request,txid){
 const t=request.terms,rows=Array.isArray(body?.result)?body.result.filter(r=>r.hashRev===txid):[];
 if(rows.length!==1)return {state:'confirming',txid};
 const r=rows[0],asset=t.asset.ca?r.ca===t.asset.ca:String(r.tick||'').toUpperCase()===t.asset.tick;
 if(!asset||String(r.p).toLowerCase()!=='krc-20'||r.op!=='transfer'||r.from!==t.maker||r.to!==t.recipient||r.amt!==t.amountRaw)return {state:'confirmation_unavailable',txid};
 if(String(r.txAccept)==='1'&&String(r.opAccept)==='1'&&!r.opError)return {state:'confirmed',txid,outcome:'purchased'};
 if(String(r.txAccept)==='1'&&String(r.opAccept)==='-1')return {state:'rejected',txid,reason:String(r.opError||'Token transfer rejected.').slice(0,160)};
 return {state:'confirming',txid};
}
export async function checkDirectPurchase({k,request,result,rpc,fetchImpl=globalThis.fetch}){
 if(request?.profile!==DIRECT_PROFILE||request.stage!=='direct_buy')throw Error('Direct purchase evidence required.');
 await inspectAppRequest(k,request,{allowExpired:true});await verifyAppResult(k,request,result);
 const text=result.transactions[0],txid=JSON.parse(text).id;
 const chain=await reconcileTransaction({k,rpc,network:request.network,text,fetchImpl});
 if(chain.status!=='accepted')return {state:'confirming',txid,networkState:chain.status};
 try{
  const response=await fetchImpl(BASE[request.network]+'/krc20/op/'+txid,{credentials:'omit',redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(response.status===404)return {state:'confirming',txid};
  return directOutcome(await boundedJSON(response),request,txid);
 }catch{return {state:'confirmation_unavailable',txid};}
}
export async function verifyDirectSettlement({k,authorization,proof,rpc,fetchImpl=globalThis.fetch}){
 exact(proof,['request','result']);
 if(authorization?.request?.profile!==DIRECT_PROFILE||authorization.request.stage!=='direct_authorize'||!authorization.result)throw Error('Saved Direct authorization required.');
 const a=proof.request?.authorization;
 if(!a||canonical(a.request)!==canonical(authorization.request)||canonical(a.result)!==canonical(authorization.result))throw Error('Settlement does not match the saved Direct authorization.');
 return checkDirectPurchase({k,request:proof.request,result:proof.result,rpc,fetchImpl});
}
