// Direct Swap shape validator. app-request supplies verified result evidence.
// Reuses OMA transaction parsing and the original transfer inscription builder.
import {exact,transaction} from './app-request.mjs';
import {canonical,digest} from './transaction-review.mjs';
import {makeKrcScript} from './engine/krc-script.mjs';
import {offerSignatureScript} from './offer-request.mjs';
export const DIRECT_PROFILE='oma-krc20-direct-offer-v1';
const fail=()=>{throw Error('Invalid KRC20 Direct Swap request.');};
const raw=(v,zero=false)=>{if(typeof v!=='string'||! /^(0|[1-9][0-9]{0,19})$/.test(v)||!zero&&v==='0'||BigInt(v)>18446744073709551615n)fail();return BigInt(v);};
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
const network=r=>r.network==='mainnet'?'mainnet':'testnet-10';
function address(k,v,r){if(typeof v!=='string'||v.length>100||!v.startsWith(r.network==='mainnet'?'kaspa:':'kaspatest:')||!k.Address.validate(v))fail();}
function identity(k,a,key,r){address(k,a,r);if(typeof key!=='string'||!/^(02|03)[a-f0-9]{64}$/.test(key))fail();const p=new k.PublicKey(key),d=p.toAddress(network(r));try{if(d.toString()!==a)fail();}finally{d.free();p.free();}}
export function directPayload(terms){
 exact(terms,['maker','makerPublicKey','recipient','asset','amountRaw','askSompi','expiresAt']);
 const ca=Object.hasOwn(terms.asset||{},'ca');exact(terms.asset,[ca?'ca':'tick']);
 if(ca?!hash(terms.asset.ca):typeof terms.asset.tick!=='string'||!/^[A-Z]{4,6}$/.test(terms.asset.tick))fail();
 if(typeof terms.amountRaw!=='string'||! /^[1-9][0-9]{0,38}$/.test(terms.amountRaw))fail();raw(terms.askSompi);if(!Number.isSafeInteger(terms.expiresAt)||terms.expiresAt<0)fail();
 return JSON.stringify({p:'krc-20',op:'transfer',...terms.asset,amt:terms.amountRaw,to:terms.recipient});
}
// parentResult is supplied by the existing local verified-result journal.
// This function validates public shapes/bindings; it is not signature or chain proof.
export async function inspectDirectRequest(k,r,{now=Date.now(),parentResult=null,authorization=null,allowSavedRevealRecovery=false}={}){
 exact(r,['kind','version','profile','requestId','operationId','stage','origin','network','createdAt','expiresAt','source','publicKey','payloadJson','depositSompi','maxFeeSompi','transactions','parent','terms',...(Object.hasOwn(r,'authorization')?['authorization']:[]),...(Object.hasOwn(r,'renewal')?['renewal']:[])]);
 if(r.kind!=='oma-app-request'||r.version!==1||r.profile!==DIRECT_PROFILE||!uuid(r.requestId)||!uuid(r.operationId)||!['direct_commit','direct_authorize','direct_buy'].includes(r.stage)||!['mainnet','testnet'].includes(r.network))fail();
 let u;try{u=new URL(r.origin);}catch{fail();}
 if(typeof r.origin!=='string'||r.origin.length>160||u.origin!==r.origin||!(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','127.0.0.2'].includes(u.hostname)))fail();
 if(!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||r.createdAt<0||r.createdAt>now+60000||(r.expiresAt<=now&&!(allowSavedRevealRecovery&&r.stage==='direct_authorize'&&parentResult?.result))||r.expiresAt<=r.createdAt||r.expiresAt-r.createdAt>1800000)fail();
 identity(k,r.source,r.publicKey,r);identity(k,r.terms?.maker,r.terms?.makerPublicKey,r);address(k,r.terms.recipient,r);
 if(r.payloadJson!==directPayload(r.terms)||r.depositSompi!=='34000000'||r.terms.expiresAt&&r.terms.expiresAt<=now)fail();
 if(r.stage==='direct_buy'?r.source!==r.terms.recipient:r.source!==r.terms.maker||r.publicKey!==r.terms.makerPublicKey)fail();
 if(!Array.isArray(r.transactions)||!r.transactions.length||r.transactions.length>64||r.stage!=='direct_commit'&&r.transactions.length!==1)fail();
 const txs=r.transactions.map(t=>transaction(k,t,false,r.stage==='direct_buy'));
 const {script,p2shAddress}=makeKrcScript(k,r.terms.makerPublicKey,r.payloadJson,network(r));
 const addr=s=>{const a=k.addressFromScriptPublicKey(s,network(r));try{return a?.toString();}finally{a?.free();}};
 try{
  let fee=0n,deposits=0;const spent=new Set(),ids=new Set(txs.map(t=>t.id)),previous=new Map(),plans=[];
  if(ids.size!==txs.length)fail();
  for(const [n,tx] of txs.entries()){
   for(const i of tx.inputs){const op=i.transactionId+':'+i.index;if(spent.has(op))fail();spent.add(op);raw(i.utxo.amount);
    if(ids.has(i.transactionId)){const out=previous.get(i.transactionId)?.outputs[i.index];if(!out||out.value!==i.utxo.amount||out.scriptPublicKey!==i.utxo.scriptPublicKey||i.utxo.isCoinbase)fail();}
   }
   for(const o of tx.outputs)raw(o.value);
   const delta=tx.inputs.reduce((s,i)=>s+BigInt(i.utxo.amount),0n)-tx.outputs.reduce((s,o)=>s+BigInt(o.value),0n);
   if(r.stage==='direct_commit'){
    if(r.parent!==null||delta<=0n||tx.inputs.some(i=>addr(i.utxo.scriptPublicKey)!==r.source)||tx.outputs.some(o=>addr(o.scriptPublicKey)!==r.source&&addr(o.scriptPublicKey)!==p2shAddress))fail();
    for(const o of tx.outputs)if(addr(o.scriptPublicKey)===p2shAddress){if(o.value!==r.depositSompi||n!==txs.length-1)fail();deposits++;}
    plans.push({transactionIndex:n,signIndexes:tx.inputs.map((_,i)=>i),sighash:'ALL',partial:false});fee+=delta;
   }else{
    const input=tx.inputs[0],payment=tx.outputs[0];
    if(addr(input.utxo.scriptPublicKey)!==p2shAddress||input.utxo.amount!==r.depositSompi||input.utxo.isCoinbase||addr(payment.scriptPublicKey)!==r.terms.maker||BigInt(payment.value)!==34000000n+raw(r.terms.askSompi))fail();
    if(r.stage==='direct_authorize'){
     if(tx.inputs.length!==1||tx.outputs.length!==1||r.maxFeeSompi!=='0')fail();
     exact(r.parent,['requestId','requestHash','transactionId','index']);
     const p=parentResult;if(!p?.request||!p.result||p.request.profile!==DIRECT_PROFILE||p.request.stage!=='direct_commit'||p.request.requestId!==r.parent.requestId||await digest(p.request)!==r.parent.requestHash||p.result.requestHash!==r.parent.requestHash)fail();
     for(const key of ['operationId','origin','network','source','publicKey','payloadJson','depositSompi',...(r.renewal?[]:['terms'])])if(canonical(p.request[key])!==canonical(r[key]))fail();
     if(r.renewal){const a=r.renewal.request;if(canonical({...p.request.terms,expiresAt:r.terms.expiresAt})!==canonical(r.terms)||canonical(a.parent)!==canonical(r.parent))fail();}
     // Revalidate the entire original funding graph, using its original review time.
     await inspectDirectRequest(k,p.request,{now:p.request.createdAt});
     if(!Array.isArray(p.result.transactions)||p.result.transactions.length!==p.request.transactions.length)fail();
     const signed=p.result.transactions.map((text,n)=>{const t=JSON.parse(text),before=JSON.parse(p.request.transactions[n]);if(!Array.isArray(t.inputs)||t.inputs.length!==before.inputs.length)fail();const clone=structuredClone(t);for(const i of clone.inputs){if(!/^41[a-f0-9]{128}01$/.test(i.signatureScript))fail();i.signatureScript='';}clone.storageMass=before.storageMass;if(canonical(clone)!==canonical(before))fail();return t;});
     const parent=signed.find(t=>t.id===r.parent.transactionId),out=parent?.outputs[r.parent.index];
     if(!Number.isSafeInteger(r.parent.index)||r.parent.index<0||!out||out.value!==r.depositSompi||input.transactionId!==parent.id||input.index!==r.parent.index||input.utxo.scriptPublicKey!==out.scriptPublicKey)fail();
     plans.push({transactionIndex:n,signIndexes:[0],sighash:'SINGLE|ANYONECANPAY',partial:true});
    }else{
     // Buyer must retain the exact maker input and output from a separately
     // verified authorization. Neither a self-asserted signature nor a board row is proof.
     if(r.parent!==null||!authorization||tx.inputs.length<2||![1,2].includes(tx.outputs.length)||delta<=0n)fail();
     exact(authorization,['terms','network','payloadJson','transaction']);
     if(canonical(authorization.terms)!==canonical(r.terms)||authorization.network!==r.network||authorization.payloadJson!==r.payloadJson)fail();
     const a=transaction(k,authorization.transaction,false,true);
     if(a.inputs.length!==1||a.outputs.length!==1||canonical(a.inputs[0])!==canonical(input)||canonical(a.outputs[0])!==canonical(payment))fail();
     if(!/^41[a-f0-9]{128}84/.test(input.signatureScript)||input.signatureScript!==offerSignatureScript(k,input.signatureScript.slice(2,130),script.toString()))fail();
     if(tx.inputs.slice(1).some(i=>addr(i.utxo.scriptPublicKey)!==r.source)||tx.outputs[1]&&addr(tx.outputs[1].scriptPublicKey)!==r.source)fail();
     plans.push({transactionIndex:n,signIndexes:tx.inputs.slice(1).map((_,i)=>i+1),sighash:'ALL',partial:false});fee=delta;
    }
   }
   previous.set(tx.id,tx);
  }
  if(r.stage==='direct_commit'&&deposits!==1||raw(r.maxFeeSompi,true)!==fee)fail();
  return {requestHash:await digest(r),changeSompi:txs.at(-1).outputs.filter(o=>addr(o.scriptPublicKey)===r.source).reduce((sum,o)=>sum+BigInt(o.value),0n).toString(),stage:r.stage,terms:r.terms,payload:JSON.parse(r.payloadJson),feeSompi:fee.toString(),depositSompi:r.depositSompi,settlementSompi:(34000000n+raw(r.terms.askSompi)).toString(),p2shAddress,redeemScript:script.toString(),plans,outpoints:[...spent],requiresVerifiedInputs:true,requiresVerifiedAuthorization:r.stage==='direct_buy'};
 }finally{script.free();}
}

// Called only after full request/signature inspection. Link a self-purchase to
// the exact saved maker authorization; never release its durable reservation.
export function matchingSelfAuthorization(request,rows,owner){
 if(request.profile!==DIRECT_PROFILE||request.stage!=='direct_buy'||request.source!==request.terms.maker)return null;
 const a=request.authorization,p=a?.parentResult;
 const auth=rows.find(r=>r.owner===owner&&r.status!=='cancelled'&&r.result&&canonical(r.request)===canonical(a?.request)&&canonical(r.result)===canonical(a?.result));
 const commit=rows.find(r=>r.owner===owner&&r.status!=='cancelled'&&r.result&&canonical(r.request)===canonical(p?.request)&&canonical(r.result)===canonical(p?.result));
 return auth&&commit&&auth.request.operationId===commit.request.operationId?auth.request.operationId:null;
}
