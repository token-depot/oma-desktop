// Public confirmation of the existing Kasplex list/send protocol.
// Source rules: kasplex/go-krc20d operation/contract/KRC-20/{list,send}.lua.
import {boundedJSON} from './issue-confirmation.mjs';
import {offerScripts} from './offer-request.mjs';
const BASE={mainnet:'https://api.kasplex.org/v1',testnet:'https://tn10api.kasplex.org/v1'};
export function offerOutcome(body,request,txid,{listing=false,sendAddress='',amountSompi=''}={}){
 const t=request.terms,rows=Array.isArray(body?.result)?body.result.filter(r=>r.hashRev===txid):[];
 if(rows.length!==1)return {state:'confirming',txid};const r=rows[0];
 const asset=t.asset.ca?r.ca===t.asset.ca:String(r.tick||'').toUpperCase()===t.asset.tick;
 let matches=asset&&String(r.p).toLowerCase()==='krc-20'&&r.from===t.maker;
 if(listing)matches=matches&&r.op==='list'&&r.amt===t.amountRaw&&r.utxo===txid+'_'+sendAddress+'_'+amountSompi;
 // The live send API omits utxo. The exact verified signed txid binds its listing input.
 // Reject a conflicting utxo if an API version does supply it. List still requires its outpoint.
 else matches=matches&&r.op==='send'&&r.amt===t.amountRaw&&(!Object.hasOwn(r,'utxo')||r.utxo===request.listing.transactionId+'_'+t.maker)&&r.to===request.source&&r.price===(request.stage==='offer_cancel'?'0':t.askSompi);
 if(!matches)return {state:'confirmation_unavailable',txid};
 if(String(r.txAccept)==='1'&&String(r.opAccept)==='1'&&!r.opError)return {state:'confirmed',txid,outcome:listing?'listed':request.stage==='offer_cancel'?'cancelled':'purchased'};
 if(String(r.txAccept)==='1'&&String(r.opAccept)==='-1')return {state:'rejected',txid,reason:String(r.opError||'Offer operation rejected.').slice(0,160)};
 return {state:'confirming',txid};
}
async function fetchOperation(request,txid,options,{fetchImpl=globalThis.fetch}={}){
 if(!/^[0-9a-f]{64}$/.test(txid)||!Object.hasOwn(BASE,request.network))throw Error('Invalid offer confirmation.');
 try{const response=await fetchImpl(BASE[request.network]+'/krc20/op/'+txid,{credentials:'omit',redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(response.status===404)return {state:'confirming',txid};return offerOutcome(await boundedJSON(response),request,txid,options);
 }catch{return {state:'confirmation_unavailable',txid};}
}
export async function checkOfferListing(k,request,options){
 const {list,send}=offerScripts(k,request);try{return await fetchOperation(request,request.listing.transactionId,{listing:true,sendAddress:send.p2shAddress,amountSompi:request.listing.amountSompi},options);}finally{list.script.free();send.script.free();}
}
export async function checkOffer(k,request,result,options){
 if(!result)return {state:'awaiting_signature'};
 if(request.stage==='offer_authorize')return checkOfferListing(k,request,options);
 if(!['offer_buy','offer_cancel'].includes(request.stage))return null;
 return fetchOperation(request,JSON.parse(result.transactions[0]).id,{},options);
}
