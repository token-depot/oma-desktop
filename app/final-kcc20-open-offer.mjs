// Public Final KCC20 Open packet. The lock and terms are portable; keys stay in Desktop Wallet.
import {createHash} from 'node:crypto';
import {buildKcc20OpenSalePolicy,compiledProgram,loadPinnedKcc20Artifact,KCC20_ARTIFACT_SHA256} from './kcc20-program.mjs';
import {savedTransaction} from './transaction-recovery.mjs';

const hex64=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const positive=value=>typeof value==='string'&&/^[1-9][0-9]*$/.test(value);
const plain=value=>value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype;
const sha=value=>createHash('sha256').update(value,'utf8').digest('hex');
const networkId=network=>network==='mainnet'?'mainnet':network==='testnet'?'testnet-10':null;
const amountText=(raw,decimals)=>{
 const padded=BigInt(raw).toString().padStart(decimals+1,'0');
 return decimals?`${padded.slice(0,-decimals)}.${padded.slice(-decimals)}`.replace(/\.0+$/,'').replace(/(\.\d*?)0+$/,'$1'):padded;
};
const terms=offer=>({networkId:offer.networkId,makerAddress:offer.maker.address,
  assetCovenantId:offer.token.assetCovenantId,amountRaw:offer.token.amountRaw,
  ...(offer.token.changeRaw?{changeRaw:offer.token.changeRaw}:{}),
  extensionCommitmentHex:offer.token.extensionCommitmentHex,
  kasPriceSompi:offer.kasPriceSompi,authorityCarrierSompi:offer.authorityCarrierSompi,
  lockTransactionId:offer.lock.transactionId,createdAt:offer.createdAt,
  expiresAt:offer.expiresAt,description:offer.description,infoUrl:offer.infoUrl});

export function inspectFinalKcc20OpenOffer(offer){
 const fail=()=>{throw Error('Invalid Final KCC20 Open offer packet.');};
 let lock;
 try{lock=JSON.parse(offer?.lock?.transaction);}catch{fail();}
 if(!plain(offer)||offer.mode!=='final_kcc20_open_v1'||offer.version!==1||
  !['mainnet','testnet-10'].includes(offer.networkId)||!plain(offer.maker)||!plain(offer.token)||
  !plain(offer.lock)||!hex64(offer.token.assetCovenantId)||!hex64(offer.token.extensionCommitmentHex)||
  !positive(offer.token.amountRaw)||!positive(offer.kasPriceSompi)||
  (offer.token.changeRaw!==undefined&&!positive(offer.token.changeRaw))||
  lock?.outputs?.length!==(offer.token.changeRaw?4:3)||
  !positive(offer.authorityCarrierSompi)||!hex64(offer.lock.transactionId)||
  !hex64(offer.lock.policySha256)||offer.lock.artifactSha256!==KCC20_ARTIFACT_SHA256||
  typeof offer.lock.transaction!=='string'||Buffer.byteLength(offer.lock.transaction)>512*1024||
  lock?.id!==offer.lock.transactionId||
  typeof offer.maker.address!=='string'||!offer.maker.address.startsWith(offer.networkId==='mainnet'?'kaspa:':'kaspatest:')||
  typeof offer.maker.publicKey!=='string'||!/^0[23][0-9a-f]{64}$/.test(offer.maker.publicKey)||
  typeof offer.maker.walletId!=='string'||!offer.maker.walletId||
  typeof offer.token.symbol!=='string'||offer.token.symbol.length>40||
  typeof offer.token.name!=='string'||offer.token.name.length>120||
  !Number.isInteger(offer.token.decimals)||offer.token.decimals<0||offer.token.decimals>18||
  offer.sell?.type!=='KCC20'||offer.sell.symbol!==offer.token.symbol||
  offer.sell.amount!==amountText(offer.token.amountRaw,offer.token.decimals)||
  offer.buy?.type!=='KAS'||offer.buy.amount!==amountText(offer.kasPriceSompi,8)||
  !Number.isFinite(Date.parse(offer.createdAt))||
  (offer.expiresAt!==''&&(!Number.isFinite(Date.parse(offer.expiresAt))||
    Date.parse(offer.expiresAt)<=Date.parse(offer.createdAt)))||
  typeof offer.description!=='string'||offer.description.length>2000||
  typeof offer.infoUrl!=='string'||offer.infoUrl.length>500||
  (offer.infoUrl!==''&&!/^https?:\/\//.test(offer.infoUrl))||
  !hex64(offer.termsCommitment)||offer.termsCommitment!==sha(JSON.stringify(terms(offer)))||
  typeof offer.offerId!=='string'||offer.offerId!==sha(`${offer.lock.transactionId}\n${offer.termsCommitment}`).slice(0,24))fail();
 return offer;
}

export async function verifyFinalKcc20OpenOffer(k,artifactBytes,offer){
 inspectFinalKcc20OpenOffer(offer);
 const fail=()=>{throw Error('Final KCC20 Open offer lock differs from its terms.');};
 const network=offer.networkId==='mainnet'?'mainnet':'testnet';
 const facts=savedTransaction(k,offer.lock.transaction,network),safe=facts.safe;
 const policy=await buildKcc20OpenSalePolicy(k,artifactBytes,{network,
  assetCovenantId:offer.token.assetCovenantId,amountRaw:offer.token.amountRaw,
  extensionCommitmentHex:offer.token.extensionCommitmentHex,
  makerAddress:offer.maker.address,kasPriceSompi:offer.kasPriceSompi,
  authorityCarrierSompi:offer.authorityCarrierSompi});
 if(safe.id!==offer.lock.transactionId||safe.version!==1||
  safe.outputs?.length!==(offer.token.changeRaw?4:3)||
  safe.inputs?.[0]?.utxo?.covenantId!==offer.token.assetCovenantId||
  safe.outputs[0]?.covenant?.covenantId!==offer.token.assetCovenantId||
  safe.outputs[0]?.covenant?.authorizingInput!==0||
  safe.outputs[1]?.covenant!==null||
  (offer.token.changeRaw?(safe.outputs[2]?.covenant?.covenantId!==offer.token.assetCovenantId||
    safe.outputs[2]?.covenant?.authorizingInput!==0||safe.outputs[3]?.covenant!==null||
    safe.outputs[2]?.value!==safe.outputs[0]?.value):safe.outputs[2]?.covenant!==null)||
  safe.outputs[0]?.scriptPublicKey!==policy.lockedHolderScriptPublicKey||
  safe.outputs[1]?.scriptPublicKey!==policy.authorityScriptPublicKey||
  BigInt(safe.outputs[1]?.value??0)!==BigInt(offer.authorityCarrierSompi)||
  policy.policySha256!==offer.lock.policySha256)fail();
 if(offer.token.changeRaw){
  const artifact=await loadPinnedKcc20Artifact(artifactBytes);
  const extension=Uint8Array.from(offer.token.extensionCommitmentHex.match(/../g),pair=>parseInt(pair,16));
  const sourceAmount=BigInt(offer.token.amountRaw)+BigInt(offer.token.changeRaw);
  const source=compiledProgram(k,artifact,'holder',policy.makerOwnerHex,sourceAmount,sourceAmount,extension);
  const remainder=compiledProgram(k,artifact,'holder',policy.makerOwnerHex,
    BigInt(offer.token.changeRaw),BigInt(offer.token.changeRaw),extension);
  const makerKas=k.payToAddressScript(offer.maker.address);
  try{if(safe.inputs[0]?.utxo?.scriptPublicKey!=='0000'+source.scriptPublicKey.toJSON().script||
    safe.outputs[2].scriptPublicKey!=='0000'+remainder.scriptPublicKey.toJSON().script||
    safe.outputs[3].scriptPublicKey!=='0000'+makerKas.toJSON().script)fail();}
  finally{source.scriptPublicKey.free();remainder.scriptPublicKey.free();makerKas.free();}
 }
 return {offerId:offer.offerId,transactionId:safe.id,policySha256:policy.policySha256};
}

export function completedFinalKcc20OpenOffer(op,{publicKey,symbol,name,decimals,ttl,description='',infoUrl=''}={}){
 if(op?.build?.stage!=='kcc20_open_maker_public_build'||op.status!=='complete'||
  op.phases?.kcc20_open_maker_submit?.status!=='accepted'||
  op.phases?.kcc20_open_maker_signed?.status!=='signed'||
  op.phases.kcc20_open_maker_submit.transaction!==op.phases.kcc20_open_maker_signed.transaction||
  op.phases.kcc20_open_maker_submit.transactionId!==op.phases.kcc20_open_maker_signed.transactionId||
  !Number.isSafeInteger(ttl)||ttl<0||ttl>7*24*3600)
  throw Error('Final KCC20 Open maker lock is not accepted or terms are invalid.');
 const intent=op.intent,build=op.build;
 const createdAt=new Date().toISOString(),expiresAt=ttl?new Date(Date.parse(createdAt)+ttl*1000).toISOString():'';
 const offer={mode:'final_kcc20_open_v1',version:1,networkId:networkId(intent.network),
  maker:{address:intent.address,publicKey,walletId:intent.walletId},
  token:{assetCovenantId:intent.token.slice(6),amountRaw:intent.amountRaw,
   ...(build.tokenChangeRaw?{changeRaw:build.tokenChangeRaw}:{}),
   extensionCommitmentHex:build.sourceProof.holder.extensionCommitmentHex,
   symbol,name,decimals},kasPriceSompi:intent.kasPriceSompi,
  authorityCarrierSompi:intent.authorityCarrierSompi,
  lock:{transactionId:op.phases.kcc20_open_maker_signed.transactionId,
   transaction:op.phases.kcc20_open_maker_signed.transaction,
   policySha256:build.policySha256,artifactSha256:KCC20_ARTIFACT_SHA256},
  sell:{type:'KCC20',symbol,amount:amountText(intent.amountRaw,decimals)},
  buy:{type:'KAS',amount:amountText(intent.kasPriceSompi,8)},
  createdAt,expiresAt,description,infoUrl};
 offer.termsCommitment=sha(JSON.stringify(terms(offer)));
 offer.offerId=sha(`${offer.lock.transactionId}\n${offer.termsCommitment}`).slice(0,24);
 return inspectFinalKcc20OpenOffer(offer);
}
