// Strict public adapter for the existing OMA open KRC20 sale transaction shapes.
// The three maker phases are deliberately separate from the inscription profile.
import {canonical,digest} from './transaction-review.mjs';
import {exact,transaction} from './app-request.mjs';
import {makeKrcScript} from './engine/krc-script.mjs';
export const OFFER_PROFILE='oma-krc20-open-offer-v1';
export const OFFER_STAGES=['offer_commit','offer_list','offer_authorize','offer_buy','offer_cancel'];
const fail=()=>{throw Error('Invalid KRC20 offer signing request.');};
const hash=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const raw=(s,zero=false)=>{if(typeof s!=='string'||!(/^(0|[1-9][0-9]{0,38})$/).test(s)||!zero&&s==='0')fail();return BigInt(s);};
const network=r=>r.network==='mainnet'?'mainnet':'testnet-10';
function identity(k,address,key,r){
 if(typeof address!=='string'||address.length>100||!address.startsWith(r.network==='mainnet'?'kaspa:':'kaspatest:')||!k.Address.validate(address)||typeof key!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(key))fail();
 const pub=new k.PublicKey(key),a=pub.toAddress(network(r));try{if(a.toString()!==address)fail();}finally{a.free();pub.free();}
}
export function offerPayloads(terms){
 exact(terms,['maker','makerPublicKey','asset','amountRaw','askSompi','expiresAt']);
 const ca=Object.hasOwn(terms.asset||{},'ca');exact(terms.asset,[ca?'ca':'tick']);
 if(ca?!hash(terms.asset.ca):typeof terms.asset.tick!=='string'||!/^[A-Z]{4,6}$/.test(terms.asset.tick))fail();
 raw(terms.amountRaw);raw(terms.askSompi);
 if(!Number.isSafeInteger(terms.expiresAt)||terms.expiresAt<0)fail();
 return {list:JSON.stringify({p:'krc-20',op:'list',...terms.asset,amt:terms.amountRaw}),send:JSON.stringify({p:'krc-20',op:'send',...(ca?terms.asset:{tick:terms.asset.tick.toLowerCase()})})};
}
export function offerScripts(k,r){const payloads=offerPayloads(r.terms);return {list:makeKrcScript(k,r.terms.makerPublicKey,payloads.list,network(r)),send:makeKrcScript(k,r.terms.makerPublicKey,payloads.send,network(r))};}
export function offerSignatureScript(k,signature,redeemScript){
 // Same OP_DATA_65 / signature / consensus SINGLE|ANYONECANPAY byte as
 // server.ts encodePushOnlyP2shSigScript. SDK enums are not consensus bytes.
 let s=typeof signature==='string'?signature:Array.from(signature,b=>b.toString(16).padStart(2,'0')).join('');
 if(/^41[0-9a-f]{130}$/.test(s))s=s.slice(2);
 if(/^[0-9a-f]{130}$/.test(s)){if(!s.endsWith('84'))fail();s=s.slice(0,128);}
 if(!/^[0-9a-f]{128}$/.test(s))fail();
 const b=new k.ScriptBuilder();try{return b.addData(s+'84').addData(redeemScript).toString();}finally{b.free();}
}
export async function inspectOfferRequest(k,r,{now=Date.now(),allowExpired=false,parentResult=null,allowSavedRevealRecovery=false}={}){
 exact(r,['kind','version','profile','requestId','operationId','stage','origin','network','createdAt','expiresAt','source','publicKey','payloadJson','depositSompi','maxFeeSompi','transactions','parent','terms','listing']);
 if(r.kind!=='oma-app-request'||r.version!==1||r.profile!==OFFER_PROFILE||!uuid(r.requestId)||!uuid(r.operationId)||!OFFER_STAGES.includes(r.stage)||!['mainnet','testnet'].includes(r.network))fail();
 let origin;try{origin=new URL(r.origin);}catch{fail();}
 if(typeof r.origin!=='string'||r.origin.length>160||origin.origin!==r.origin||!(origin.protocol==='https:'||origin.protocol==='http:'&&['127.0.0.1','127.0.0.2','localhost'].includes(origin.hostname)))fail();
 if(!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||r.createdAt<0||r.createdAt>now+60000||r.expiresAt<=r.createdAt||r.expiresAt-r.createdAt>1800000)fail();
 const continuing=['offer_list','offer_authorize'].includes(r.stage);
 if(!allowExpired&&r.expiresAt<=now&&!(continuing&&allowSavedRevealRecovery&&parentResult?.result))throw Error('Offer request expired. Resume its saved operation.');
 identity(k,r.source,r.publicKey,r);identity(k,r.terms?.maker,r.terms?.makerPublicKey,r);
 const payloads=offerPayloads(r.terms),isList=['offer_commit','offer_list'].includes(r.stage),payloadJson=isList?payloads.list:payloads.send;
 if(r.payloadJson!==payloadJson||r.depositSompi!=='30000000')fail();
 if(r.stage!=='offer_buy'&&(r.source!==r.terms.maker||r.publicKey!==r.terms.makerPublicKey))fail();
 // Same-address purchases retain all four original OMA output roles and exact fee checks.
 if(!allowExpired&&['offer_commit','offer_buy'].includes(r.stage)&&r.terms.expiresAt&&r.terms.expiresAt<=now)throw Error('Offer terms have expired.');
 if(!Array.isArray(r.transactions)||r.transactions.length!==1)fail();
 const tx=transaction(k,r.transactions[0],false,r.stage==='offer_buy'),fee=tx.inputs.reduce((s,i)=>s+raw(i.utxo.amount),0n)-tx.outputs.reduce((s,o)=>s+raw(o.value),0n),ceiling=raw(r.maxFeeSompi,true);
 const {list,send}=offerScripts(k,r),scripts={list,send};
 const addr=spk=>{const a=k.addressFromScriptPublicKey(spk,network(r));try{return a?.toString();}finally{a?.free();}};
 try{
  const seen=new Set();for(const i of tx.inputs){const id=i.transactionId+':'+i.index;if(seen.has(id))fail();seen.add(id);}
  const boundParent=async(stage)=>{
   exact(r.parent,['requestId','requestHash','transactionId','index']);
   const p=parentResult;if(!p?.request||!p.result||p.request.profile!==OFFER_PROFILE||p.request.stage!==stage||p.request.requestId!==r.parent.requestId||p.result.requestHash!==r.parent.requestHash||await digest(p.request)!==r.parent.requestHash)throw Error('Offer phase requires its locally saved signed parent.');
   for(const key of ['operationId','origin','source','publicKey','network','terms','depositSompi'])if(canonical(p.request[key])!==canonical(r[key]))fail();
   if(!Number.isSafeInteger(r.parent.index)||r.parent.index<0||!Array.isArray(p.result.transactions)||p.result.transactions.length!==1)fail();
   const previous=JSON.parse(p.result.transactions[0]),o=previous.outputs[r.parent.index],i=tx.inputs[0];
   if(!o||previous.id!==r.parent.transactionId||i.transactionId!==previous.id||i.index!==r.parent.index||i.utxo.amount!==o.value||i.utxo.scriptPublicKey!==o.scriptPublicKey||i.utxo.isCoinbase)fail();
  };
  let signIndexes=[],redeemScript='',partial=false;
  if(r.stage==='offer_commit'){
   if(r.parent!==null||r.listing!==null||tx.outputs.length>2||tx.inputs.some(i=>addr(i.utxo.scriptPublicKey)!==r.source))fail();
   const deposits=tx.outputs.filter(o=>addr(o.scriptPublicKey)===list.p2shAddress);
   if(deposits.length!==1||deposits[0].value!=='30000000'||tx.outputs.some(o=>addr(o.scriptPublicKey)!==list.p2shAddress&&addr(o.scriptPublicKey)!==r.source))fail();
   signIndexes=tx.inputs.map((_,i)=>i);
  }else if(r.stage==='offer_list'){
   if(r.listing!==null||tx.inputs.length!==1||tx.outputs.length!==1||addr(tx.inputs[0].utxo.scriptPublicKey)!==list.p2shAddress||tx.inputs[0].utxo.amount!=='30000000'||addr(tx.outputs[0].scriptPublicKey)!==send.p2shAddress)fail();
   await boundParent('offer_commit');signIndexes=[0];redeemScript=list.script.toString();
  }else{
   exact(r.listing,['transactionId','index','amountSompi']);
   if(!hash(r.listing.transactionId)||!Number.isSafeInteger(r.listing.index)||r.listing.index!==0||raw(r.listing.amountSompi)>=30000000n)fail();
   const i=tx.inputs[0];if(i.transactionId!==r.listing.transactionId||i.index!==r.listing.index||i.utxo.amount!==r.listing.amountSompi||i.utxo.isCoinbase||addr(i.utxo.scriptPublicKey)!==send.p2shAddress)fail();
   if(r.stage==='offer_authorize'){
    await boundParent('offer_list');partial=true;
    if(tx.inputs.length!==1||tx.outputs.length!==1||tx.outputs[0].value!==r.terms.askSompi||addr(tx.outputs[0].scriptPublicKey)!==r.terms.maker||ceiling!==0n)fail();
    signIndexes=[0];redeemScript=send.script.toString();
   }else if(r.stage==='offer_cancel'){
    if(r.parent!==null||tx.inputs.length!==1||tx.outputs.length!==1||addr(tx.outputs[0].scriptPublicKey)!==r.source)fail();
    signIndexes=[0];redeemScript=send.script.toString();
   }else{
    if(r.parent!==null||tx.inputs.length<2||tx.outputs.length!==4||tx.inputs.slice(1).some(i=>addr(i.utxo.scriptPublicKey)!==r.source))fail();
    const [price,receive,refund,change]=tx.outputs;
    if(price.value!==r.terms.askSompi||addr(price.scriptPublicKey)!==r.terms.maker||receive.value!=='33000000'||addr(receive.scriptPublicKey)!==r.source||refund.value!==r.listing.amountSompi||addr(refund.scriptPublicKey)!==r.terms.maker||addr(change.scriptPublicKey)!==r.source||raw(change.value)<33000000n)fail();
    const sig=i.signatureScript;if(!/^41[0-9a-f]{128}84/.test(sig)||sig!==offerSignatureScript(k,sig.slice(2,130),send.script.toString()))fail();
    signIndexes=tx.inputs.slice(1).map((_,index)=>index+1);
   }
  }
  if(!partial&&(fee<=0n||fee!==ceiling))fail();
  return {requestHash:await digest(r),requestId:r.requestId,operationId:r.operationId,stage:r.stage,network:r.network,origin:r.origin,source:r.source,payload:JSON.parse(payloadJson),terms:r.terms,feeSompi:partial?'0':fee.toString(),depositSompi:r.depositSompi,changeSompi:tx.outputs.filter(o=>addr(o.scriptPublicKey)===r.source).reduce((s,o)=>s+raw(o.value),0n).toString(),p2shAddress:(r.stage==='offer_list'?list:send).p2shAddress,redeemScript,signIndexes,partial,outpoints:[...seen]};
 }finally{list.script.free();send.script.free();}
}
