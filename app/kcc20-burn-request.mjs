// Public-only qualification of the existing personal holder Burn.
// No keys, selection, RPC, signing, journal mutation or submission.
import {kcc20RelayFeeFloor as kcc20BurnRelayFeeFloor} from './engine/kcc20-relay-fee.mjs';
import {canonical,digest} from './transaction-review.mjs';
import {compiledProgram,loadPinnedKcc20Artifact,buildKcc20BurnWitness,buildKcc20TransferWitness,kcc20BurnComputeBudget,
  KCC20_ARTIFACT_SHA256,KCC20_TOKEN_TEMPLATE_HASH} from './kcc20-program.mjs';
import {KCC20_PROFILE_SHA256} from './kcc20-deploy-request.mjs';
export const KCC20_BURN_PROFILE = 'oma-kcc20-burn-v1';
const MAX_INT=(1n<<63n)-1n,MAX_SOMPI=(1n<<64n)-1n;
const fail=()=>{throw Error('Invalid KCC20 Burn request.');};
const hash=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const unhex=v=>Uint8Array.from(v.match(/../g)||[],p=>parseInt(p,16));
function exact(v,fields){if(!v||Object.getPrototypeOf(v)!==Object.prototype||Object.keys(v).sort().join(',')!==[...fields].sort().join(','))fail();}
function amount(v,{zero=false,max=MAX_SOMPI}={}){
 if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v))fail();
 const n=BigInt(v);if(!zero&&n===0n||n>max)fail();return n;
}
const scriptHex=script=>{const s=script.toJSON();if(s.version!==0||!/^[0-9a-f]+$/.test(s.script))fail();return '0000'+s.script;};
const parse=text=>{if(typeof text!=='string'||text.length>512*1024)fail();try{return JSON.parse(text);}catch{fail();}};
function fill(tx,signatures){const inputs=tx.inputs;try{if(inputs.length!==signatures.length)fail();inputs.forEach((i,n)=>{i.signatureScript=signatures[n];});tx.inputs=inputs;}finally{inputs.forEach(i=>i.free());}}
function checkMass(k,tx,networkId,paid,expected){
 if(!k.updateTransactionMass(networkId,tx,1)||String(tx.storageMass)!==expected)fail();
 const mass=k.calculateTransactionMass(networkId,tx,1),fee=k.calculateTransactionFee(networkId,tx,1);
 if(mass<=0n||mass>k.maximumStandardTransactionMass()||fee===undefined||paid<fee)fail();
 return {mass:String(mass),minimumFeeSompi:String(fee)};
}
export {kcc20BurnRelayFeeFloor};


// Cancellation keeps the token by spending the exact signed Burn source back to its owner.
// This structural comparison is also used on already-qualified journal rows;
// the async qualifier below verifies the embedded signed parent cryptographically.
export function kcc20BurnRecoveryDetails(r){
 if(!Object.hasOwn(r,'cancellation'))return null;
 exact(r.cancellation,['request','result']);
 const p=r.cancellation.request;
 if(!p||Object.hasOwn(p,'cancellation')||Object.hasOwn(p,'feeRecovery')||r.network!=='testnet'||r.profile!==KCC20_BURN_PROFILE||
  p.requestId===r.requestId||!uuid(p.requestId)||r.createdAt<p.createdAt)fail();
 for(const key of ['kind','version','profile','operationId','stage','origin','network','source','publicKey','assetCovenantId','program','holders'])
  if(canonical(r[key])!==canonical(p[key]))fail();
 if(p.token?.sourceAmountRaw!=='1'||p.token.burnAmountRaw!=='1'||p.token.remainderAmountRaw!=='0'||
  r.token?.burnAmountRaw!=='0'||r.token.remainderAmountRaw!=='1'||r.holders?.length!==1||
  canonical({...r.token,burnAmountRaw:'1',remainderAmountRaw:'0'})!==canonical(p.token)||
  !Array.isArray(p.transactions)||p.transactions.length!==1||!Array.isArray(r.transactions)||r.transactions.length!==1)fail();
 const before=parse(p.transactions[0]),after=parse(r.transactions[0]);
 if(before.inputs?.length!==1||before.outputs?.length!==1||before.outputs[0].covenant!==null||
  after.inputs?.length<2||after.inputs.length>9||after.outputs?.length!==2||before.id===after.id)fail();
 // The holder outpoint, UTXO evidence, sequence and original carrier are immutable.
 // Transfer's qualified budget replaces Burn's budget; additional inputs fund the fee.
 if(canonical({...after.inputs[0],computeBudget:before.inputs[0].computeBudget})!==canonical(before.inputs[0])||
  after.outputs[0].value!==before.inputs[0].utxo.amount||after.outputs[0].scriptPublicKey!==before.inputs[0].utxo.scriptPublicKey||
  canonical(after.outputs[0].covenant)!==canonical({authorizingInput:0,covenantId:r.assetCovenantId})||
  after.outputs[1].covenant!==null||after.outputs[1].scriptPublicKey!==before.outputs[0].scriptPublicKey)fail();
 const oldFee=amount(before.inputs[0].utxo.amount)-amount(before.outputs[0].value);
 const newFee=after.inputs.reduce((sum,i)=>sum+amount(i.utxo.amount),0n)-after.outputs.reduce((sum,o)=>sum+amount(o.value),0n);
 if(oldFee<=0n||newFee<=oldFee)fail();
 return {parentRequestId:p.requestId,parentTransactionId:before.id,oldFeeSompi:String(oldFee),newFeeSompi:String(newFee)};
}
export function kcc20BurnGroup(rows){
 if(!Array.isArray(rows)||!rows.length)fail();
 const parents=rows.filter(row=>!Object.hasOwn(row.request||{},'cancellation'));
 if(parents.length!==1)fail();const parent=parents[0];
 if(parent.request?.profile!==KCC20_BURN_PROFILE||parent.request.stage!=='burn')fail();
 const children=rows.filter(row=>row!==parent);
 for(const child of children){
  if(child.owner!==parent.owner||!parent.result||parent.status==='cancelled'||
   !kcc20BurnRecoveryDetails(child.request)||canonical(child.request.cancellation.request)!==canonical(parent.request)||
   canonical(child.request.cancellation.result)!==canonical(parent.result)||child.status==='cancelled'&&child.result)fail();
 }
 const active=children.filter(row=>row.status!=='cancelled');if(active.length>1)fail();
 const accepted=rows.filter(row=>row.status==='accepted'&&row.result);if(accepted.length>1)fail();
 return {parent,children,child:active[0]||null,accepted:accepted[0]||null,current:accepted[0]||active[0]||parent};
}

export async function inspectKcc20BurnRequest(k,r,artifactBytes,{now=Date.now(),allowExpired=false}={}){
 if(!k||!Number.isSafeInteger(now)||now<0||JSON.stringify(r).length>512*1024)fail();
 let artifact;try{artifact=await loadPinnedKcc20Artifact(artifactBytes);}catch{fail();}
 exact(r,['kind','version','profile','requestId','operationId','stage','origin','network','createdAt','expiresAt',
  'source','publicKey','assetCovenantId','token','program','holders','transactions',...(Object.hasOwn(r,'cancellation')?['cancellation']:[])]);
 if(r.kind!=='oma-app-request'||r.version!==1||r.profile!==KCC20_BURN_PROFILE||r.stage!=='burn'||
  !uuid(r.requestId)||!uuid(r.operationId)||!['mainnet','testnet'].includes(r.network)||!hash(r.assetCovenantId)||
  !Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||r.createdAt<0||r.createdAt>now+60000||
  !allowExpired&&r.expiresAt<=now||r.expiresAt<=r.createdAt||r.expiresAt-r.createdAt>600000)fail();
 if(typeof r.origin!=='string'||r.origin.length>160)fail();let origin;
 try{origin=new URL(r.origin);}catch{fail();}
 if(origin.origin!==r.origin||origin.username||origin.password||!(origin.protocol==='https:'||origin.protocol==='http:'&&['127.0.0.1','127.0.0.2','localhost'].includes(origin.hostname)))fail();
 if(typeof r.publicKey!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(r.publicKey)||
  typeof r.source!=='string'||r.source.length>100||!k.Address.validate(r.source))fail();
 const networkId=r.network==='mainnet'?'mainnet':'testnet-10',pub=new k.PublicKey(r.publicKey);let address,owner,ownerHex;
 try{address=pub.toAddress(networkId);if(address.toString()!==r.source)fail();owner=pub.toXOnlyPublicKey();ownerHex=owner.toString().toLowerCase();}
 finally{owner?.free();address?.free();pub.free();}
 exact(r.token,['name','symbol','decimals','sourceAmountRaw','burnAmountRaw','remainderAmountRaw','transferRule','policyHash']);
 const t=r.token;
 if(typeof t.name!=='string'||!t.name.trim()||t.name!==t.name.trim()||t.name.length>64||
  typeof t.symbol!=='string'||!/^[A-Z0-9]{2,16}$/.test(t.symbol)||!Number.isInteger(t.decimals)||t.decimals<0||t.decimals>18||
  t.transferRule!=='owner_signature_required'||t.policyHash!==null&&(typeof t.policyHash!=='string'||!t.policyHash.trim()||t.policyHash!==t.policyHash.trim()||t.policyHash.length>128))fail();
 const sourceAmount=amount(t.sourceAmountRaw,{max:MAX_INT}),burn=amount(t.burnAmountRaw,{zero:Object.hasOwn(r,'cancellation'),max:MAX_INT}),remainder=amount(t.remainderAmountRaw,{zero:true,max:MAX_INT});
 if(sourceAmount!==burn+remainder)fail();
 const extension=t.policyHash===null?'00'.repeat(32):hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('OMA-KCC20-POLICY-V1\0'+t.policyHash))));
 exact(r.program,['artifactSha256','profileSha256','tokenTemplateHash','extensionCommitmentHex']);
 if(r.program.artifactSha256!==KCC20_ARTIFACT_SHA256||r.program.profileSha256!==KCC20_PROFILE_SHA256||
  r.program.tokenTemplateHash!==KCC20_TOKEN_TEMPLATE_HASH||r.program.extensionCommitmentHex!==extension)fail();
 if(!Array.isArray(r.holders)||r.holders.length<1||r.holders.length>5)fail();
 let totalRaw=0n;
 for(const [i,h] of r.holders.entries()){exact(h,['inputIndex','amountRaw']);if(h.inputIndex!==i)fail();totalRaw+=amount(h.amountRaw,{max:MAX_INT});}
 if(totalRaw!==sourceAmount)fail();
 if(!Array.isArray(r.transactions)||r.transactions.length!==1)fail();
 const cancellation=kcc20BurnRecoveryDetails(r);
 const safe=parse(r.transactions[0]),n=r.holders.length,partial=remainder>0n;
 exact(safe,['id','version','inputs','outputs','subnetworkId','lockTime','gas','storageMass','payload']);
 if(!hash(safe.id)||safe.version!==1||safe.subnetworkId!=='0'.repeat(40)||safe.lockTime!=='0'||safe.gas!=='0'||safe.payload!==''||
  !Array.isArray(safe.inputs)||safe.inputs.length<n||safe.inputs.length>n+8||!Array.isArray(safe.outputs)||safe.outputs.length!==(partial?2:1))fail();
 amount(safe.storageMass,{zero:true});
 const scripts=[],tokenInputs=[],tokenOutputs=[],sourceHolderAddresses=[];let tx,dummy;
 try{
  const compile=value=>{const p=compiledProgram(k,artifact,'holder',ownerHex,value,value,unhex(extension));scripts.push(p.scriptPublicKey);return p;};
  const native=k.payToAddressScript(r.source);scripts.push(native);const nativeHex=scriptHex(native);
  let totalIn=0n,totalOut=0n,carrier=0n;const seen=new Set();
  for(const [i,input] of safe.inputs.entries()){
   exact(input,['transactionId','index','sequence','sigOpCount','computeBudget','signatureScript','utxo']);
   if(!hash(input.transactionId)||!Number.isInteger(input.index)||input.index<0||input.index>0xffffffff||input.sequence!=='0'||
    input.sigOpCount!==0||input.computeBudget!==(i<n?(cancellation?20:kcc20BurnComputeBudget(n,i,partial)):10)||input.signatureScript!=='')fail();
   const point=input.transactionId+':'+input.index;if(seen.has(point))fail();seen.add(point);
   exact(input.utxo,['address','amount','scriptPublicKey','blockDaaScore','isCoinbase','covenantId']);
   let expected=nativeHex,expectedAddress=r.source;
   if(i<n){
    const p=compile(BigInt(r.holders[i].amountRaw));expected=scriptHex(p.scriptPublicKey);
    const a=k.addressFromScriptPublicKey(p.scriptPublicKey,networkId);try{if(!a)fail();expectedAddress=a.toString();}finally{a?.free();}
    sourceHolderAddresses.push(expectedAddress);
    tokenInputs.push({amountRaw:r.holders[i].amountRaw,ownerHex,extensionCommitmentHex:extension,scriptPublicKey:expected,covenantId:r.assetCovenantId});
   }
   if(input.utxo.address!==null&&input.utxo.address!==expectedAddress||input.utxo.covenantId!==(i<n?r.assetCovenantId:null)||input.utxo.isCoinbase!==false||input.utxo.scriptPublicKey!==expected)fail();
   const value=amount(input.utxo.amount);totalIn+=value;if(i<n)carrier+=value;amount(input.utxo.blockDaaScore,{zero:true});
  }
  const remainderScript=partial?scriptHex(compile(remainder).scriptPublicKey):null;
  for(const [i,output] of safe.outputs.entries()){
   exact(output,['value','scriptPublicKey','covenant']);totalOut+=amount(output.value);
   if(partial&&i===0){
    exact(output.covenant,['authorizingInput','covenantId']);
    if(output.covenant.authorizingInput!==0||output.covenant.covenantId!==r.assetCovenantId||output.scriptPublicKey!==remainderScript)fail();
    tokenOutputs.push({amountRaw:t.remainderAmountRaw,ownerHex,extensionCommitmentHex:extension,scriptPublicKey:remainderScript,covenantId:r.assetCovenantId,authorizingInput:0});
   }else if(output.covenant!==null||output.scriptPublicKey!==nativeHex)fail();
  }
  const fee=totalIn-totalOut;if(fee<=0n||totalIn>MAX_SOMPI)fail();
  tx=k.Transaction.deserializeFromSafeJSON(r.transactions[0]);tx.finalize();
  if(tx.id!==safe.id||canonical(JSON.parse(tx.serializeToSafeJSON()))!==canonical(safe))fail();
  const burnPlan={assetCovenantId:r.assetCovenantId,tokenInputs,tokenOutputs,burnAmountRaw:t.burnAmountRaw};
  const transferPlan={assetCovenantId:r.assetCovenantId,tokenInputs,tokenOutputs};
  const dummySignature='41'+'00'.repeat(64)+'01',signatures=[];
  for(let i=0;i<safe.inputs.length;i++)signatures.push(i<n?(cancellation?
   await buildKcc20TransferWitness(k,artifactBytes,{...transferPlan,signatureScript:dummySignature}):
   await buildKcc20BurnWitness(k,artifactBytes,{...burnPlan,inputIndex:i,signatureScript:dummySignature})).signatureScript:dummySignature);
  dummy=k.Transaction.deserializeFromSafeJSON(r.transactions[0]);fill(dummy,signatures);
  const mass=checkMass(k,dummy,networkId,fee,safe.storageMass);
  if(cancellation){
   const p=r.cancellation;
   await verifyKcc20BurnResult(k,p.request,p.result,artifactBytes,{now});
   const old=k.Transaction.deserializeFromSafeJSON(p.result.transactions[0]);
   try{if(BigInt(cancellation.oldFeeSompi)>=kcc20BurnRelayFeeFloor(old).feeSompi||fee<kcc20BurnRelayFeeFloor(dummy).feeSompi)fail();}
   finally{old.free();}
  }

  return Object.freeze({profile:KCC20_BURN_PROFILE,network:r.network,source:r.source,assetCovenantId:r.assetCovenantId,
   name:t.name,symbol:t.symbol,decimals:t.decimals,sourceAmountRaw:t.sourceAmountRaw,burnAmountRaw:t.burnAmountRaw,
   remainderAmountRaw:t.remainderAmountRaw,policyHash:t.policyHash,extensionCommitmentHex:extension,ownerHex,
   holderInputCount:n,inputCount:safe.inputs.length,outputCount:safe.outputs.length,sourceHolderAddresses,
   sourceHolderOutpoints:safe.inputs.slice(0,n).map(i=>i.transactionId+':'+i.index),holderCarrierSompi:String(carrier),
   remainderCarrierSompi:partial?safe.outputs[0].value:'0',fundingSompi:String(totalIn-carrier),
   feeSompi:String(fee),changeSompi:safe.outputs.at(-1).value,transactionId:safe.id,...mass,burnPlan,...(cancellation?{cancellation,transferPlan}: {})});
 }finally{dummy?.free();tx?.free();scripts.forEach(s=>s.free());}
}
export async function verifyKcc20BurnResult(k,r,result,artifactBytes,{now=Date.now()}={}){
 const review=await inspectKcc20BurnRequest(k,r,artifactBytes,{now,allowExpired:true});
 exact(result,['kind','version','requestId','requestHash','transactions','attestation']);
 if(result.kind!=='oma-app-result'||result.version!==1||result.requestId!==r.requestId||result.requestHash!==await digest(r)||
  !Array.isArray(result.transactions)||result.transactions.length!==1||typeof result.attestation!=='string'||!/^[0-9a-f]{128}$/.test(result.attestation))fail();
 const unsigned=parse(r.transactions[0]),signed=parse(result.transactions[0]);
 if(!signed||!Array.isArray(signed.inputs)||signed.inputs.length!==unsigned.inputs.length)fail();
 for(const [i,input] of signed.inputs.entries()){
  const script=input?.signatureScript;if(typeof script!=='string')fail();
  if(i<review.holderInputCount){
   // Locate the fixed-length owner signature in this exact ABI template, not by
   // interpreting arbitrary script data supplied by the result.
   const witness=signatureScript=>review.cancellation?
    buildKcc20TransferWitness(k,artifactBytes,{...review.transferPlan,signatureScript}):
    buildKcc20BurnWitness(k,artifactBytes,{...review.burnPlan,inputIndex:i,signatureScript});
   const marker='a5'.repeat(64),template=(await witness('41'+marker+'01')).signatureScript;
   const offset=template.indexOf(marker);
   if(offset<0||offset%2||template.indexOf(marker,offset+1)!==-1)fail();
   const signature='41'+script.slice(offset,offset+128)+'01';
   if(!/^41[0-9a-f]{128}01$/.test(signature)||script!==(await witness(signature)).signatureScript)fail();
  }else if(!/^41[0-9a-f]{128}01$/.test(script))fail();
  input.signatureScript='';
 }
 if(canonical(signed)!==canonical(unsigned))fail();
 const tx=k.Transaction.deserializeFromSafeJSON(result.transactions[0]);
 try{tx.finalize();if(tx.id!==unsigned.id)fail();checkMass(k,tx,r.network==='mainnet'?'mainnet':'testnet-10',BigInt(review.feeSompi),unsigned.storageMass);}finally{tx.free();}
 const message='OMA desktop app result v1\n'+result.requestHash+'\n'+await digest(result.transactions);
 if(!k.verifyMessage({message,signature:result.attestation,publicKey:r.publicKey}))fail();return result;
}
