import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {composeDStablecoin,D_STABLECOINS_PROFILE,D_STABLECOINS_WALLET_ORIGIN,dStablecoinSwapFamily,dStablecoinSwapSymbol,isDStablecoinSwapStage,isLocalDStablecoinRedeemPilot,DKD1_TESTNET_FAMILY} from './d-stablecoins-request.mjs';
import {checkDK1Lock,hasAcceptedDK1SwapConflict,prepareDK1MakerLock,prepareDK1OpenSpend,readDK1LockChange} from './d-stablecoins-swap-wallet.mjs';
import {dk1ListingDuration,makeDStablecoinOpenOffer,readLiveDStablecoinOpenOffer} from './d-stablecoins-open-offer.mjs';
import {formatDStablecoinRaw,hashPattern,number} from './d-stablecoins-program.mjs';
import {createLocalDStablecoinRecords,readLocalDStablecoinHoldings} from './d-stablecoins-local-holdings.mjs';
import {acceptedDStablecoinTransaction,dStablecoinApprovalDetails,hasAcceptedVaultExpansionConflict,readDStablecoinUtxos,requireDStablecoinInputs} from './d-stablecoins-evidence.mjs';
import {DIRECT_PROFILE,matchingSelfAuthorization} from './direct-offer-request.mjs';
import {checkDirectPurchase,verifyDirectSettlement} from './direct-settlement.mjs';
import {offerWhitelist} from './offer-policy.mjs';
import {OFFER_PROFILE} from './offer-request.mjs';
import {checkOffer,checkOfferListing} from './offer-confirmation.mjs';
// Main-process public checks, trusted review, durable result export. No signing keys.
import {inspectAppRequest,verifyAppResult,exact} from './app-request.mjs';
import {KCC20_DEPLOY_PROFILE} from './kcc20-deploy-request.mjs';
import {KCC20_ISSUE_PROFILE} from './kcc20-issue-request.mjs';
import {KCC20_BURN_PROFILE,kcc20BurnGroup} from './kcc20-burn-request.mjs';
import {KCC20_OWNERSHIP_PROFILE} from './kcc20-ownership-request.mjs';
import {PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK,PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION,
 PROGRAMMABLE_KAS_ALLOWED_DESTINATION,PROGRAMMABLE_KAS_ESCROW_REFUND,PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY,
 PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY,PROGRAMMABLE_KAS_PROFILE,PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK,
 programmableKasHasAbsoluteTimeLock,programmableKasHasAllowedDestination,programmableKasHasRoleTimedRelease} from './programmable-kas-request.mjs';
import {readLiveProgrammableKasLocks,reconcileProgrammableKas,requireProgrammableKasInputs,verifyProgrammableKasCompetingRelease,verifyProgrammableKasExpiredLockArchive} from './programmable-kas-evidence.mjs';
import {digest,canonical} from './transaction-review.mjs';
import {readTokenMetadata,tokenDisplay} from './token-metadata.mjs';
import {walletWhitelistGateForSend} from './engine/oma-core.mjs';
import {chooseTransactionSpeed} from './transaction-speed.mjs';
import {unresolvedWalletOperations} from './chain-runtime.mjs';
import {reconcileTransaction,reconcileKcc20Deploy,checkKcc20IssueSource,checkKcc20OwnershipSource,reconcileKcc20Issue,checkKcc20BurnSources,reconcileKcc20Burn,reconcileKcc20Transfer} from './transaction-recovery.mjs';
const units=s=>{const n=BigInt(s),f=(n%100000000n).toString().padStart(8,'0').replace(/0+$/,'');return String(n/100000000n)+(f?'.'+f:'');};
const programmableKasNames=Object.freeze({'protect-kas':'Protect KAS','p2sh-owner-release':'P2SH Owner Release',
 [PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK]:'Absolute Time Lock KAS',
 [PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK]:'Relative Sequence Lock KAS',
 [PROGRAMMABLE_KAS_ALLOWED_DESTINATION]:'Allowed Destination KAS',
 [PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION]:'Time Lock + Allowed Destination KAS',
 [PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY]:'Immediate Recovery KAS',
 [PROGRAMMABLE_KAS_ESCROW_REFUND]:'Escrow / Refund KAS',
 [PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY]:'Owner Release + Delayed Recovery KAS'});
const releaseRoles={seller:'Seller wallet',buyer:'Buyer wallet',owner:'Owner wallet',recovery:'Recovery wallet'};
const releaseActions={seller:'Seller Release',buyer:'Buyer Refund',owner:'Owner Release',recovery:'Recovery Release'};
function programmableKasDestination(review){
 if(programmableKasHasAllowedDestination(review.policy))return review.destinationAddress;
 const participantRelease=review.policy===PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY||programmableKasHasRoleTimedRelease(review.policy);
 return participantRelease&&review.stage==='release'?review.source:review.ownerAddress;
}
const isSignedProgrammableKasRelease=row=>row?.request?.profile===PROGRAMMABLE_KAS_PROFILE&&row.request.stage==='release'&&!!row.result;
const rejectedProgrammableKasRelease=row=>isSignedProgrammableKasRelease(row)&&row.status==='rejected';
const isSignedProgrammableKasArchivableLock=row=>row?.request?.profile===PROGRAMMABLE_KAS_PROFILE&&
 row.request.policy===PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY&&row.request.stage==='lock'&&!!row.result;
const archivedProgrammableKasLock=row=>isSignedProgrammableKasArchivableLock(row)&&row.status==='archived';
const programmableKasNetworkLabel=network=>network==='mainnet'?'Mainnet':'Testnet-10';
// The hosted submit route allows up to 16 seconds for its indexed-node
// pre-dispatch check after it validates the original submission window.
const programmableKasSubmissionCheckMs=16_000;
const programmableKasOperation=r=>`${programmableKasNames[r.policy]} · ${r.stage==='lock'?'Lock KAS':'Release KAS'}`;
const appOperationPending='Finish or cancel the existing app operation before importing a new one.';
function transactionInputKeys(transactions){
 if(!Array.isArray(transactions)||!transactions.length)return null;
 const batches=[];
 for(const text of transactions){
  if(typeof text!=='string')return null;
  let transaction;
  try{transaction=JSON.parse(text);}catch{return null;}
  if(typeof transaction?.id!=='string'||!/^[0-9a-f]{64}$/.test(transaction.id)||!Array.isArray(transaction.inputs)||!transaction.inputs.length)return null;
  const keys=[];
  for(const input of transaction.inputs){
   if(typeof input?.transactionId!=='string'||!/^[0-9a-f]{64}$/.test(input.transactionId)||
      !Number.isInteger(input.index)||input.index<0||input.index>0xffffffff)return null;
   keys.push(`${input.transactionId}:${input.index}`);
  }
  if(new Set(keys).size!==keys.length)return null;
  batches.push({id:transaction.id,keys});
 }
 return batches;
}
function disjointSignedOffer(row,request,inputs){
 const offer=row.request,result=row.result;
 if(!inputs||![OFFER_PROFILE,DIRECT_PROFILE].includes(offer.profile)||
    !['network','source','publicKey'].every(field=>offer[field]===request[field])||
    result?.kind!=='oma-app-result'||result.version!==1||result.requestId!==offer.requestId||
    result.requestHash!==row.requestHash||typeof result.attestation!=='string'||!/^[0-9a-f]{128}$/.test(result.attestation))return false;
 const planned=transactionInputKeys(offer.transactions),signed=transactionInputKeys(result.transactions);
 return !!planned&&!!signed&&canonical(planned)===canonical(signed)&&signed.every(batch=>batch.keys.every(key=>!inputs.has(key)));
}
export function createAppSigning({k,registry,state,journal,rpcPool,holdingRecords=createLocalDStablecoinRecords(journal),redeemDeployment=null,redeemPilot=null,vaultSummaryStore=null,confirm,chooseFee,exportFile,artifactBytes=null,metadata=readTokenMetadata,now=()=>Date.now(),recoveryFetch=globalThis.fetch,connectedOrigin=()=>null,localMakerRequest=()=>false,localDosPurchase=()=>null,localDosCancellation=()=>null}){
 const approvals=new Map();let busy=false;
 function selected(r){const l=registry.list(r.network),matches=l.wallets.filter(w=>w.address===r.source&&state.vault(w.id)?.publicKey===r.publicKey);
  if(matches.length!==1)throw Error('The app request wallet is not uniquely available in Desktop Wallet.');
  if([PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(r.profile)&&l.activeId!==matches[0].id)throw Error('Select and unlock the app request wallet first.');
  return matches[0];
 }
 function parent(r){return r.parent?journal.get(r.parent.requestId):null;}
 function checkStandalone(id){if(unresolvedWalletOperations(state.operations(id)).length)throw Error('Resume the saved wallet transaction before signing an app request.');}
 function burnGroup(r,owner){return kcc20BurnGroup(journal.list().filter(e=>e.owner===owner&&e.request.operationId===r.operationId));}
 function assertBurnCurrent(row){if(row.request.profile!==KCC20_BURN_PROFILE)return;const group=burnGroup(row.request,row.owner);
  if(group.accepted||group.current.request.requestId!==row.request.requestId)throw Error('This Burn operation is completed or has a newer saved request. Check its status.');
 }
 function unfinished(id){const rows=journal.list().filter(r=>r.owner===id&&r.status!=='cancelled'),completedBurns=new Set();
  for(const row of rows.filter(e=>e.request.profile===KCC20_BURN_PROFILE&&e.status==='accepted'&&e.result)){
   try{if(burnGroup(row.request,id).accepted)completedBurns.add(row.request.operationId);}catch{} // Invalid groups keep every reservation.
  }
  const terminal=r=>r.status==='accepted'||r.request.stage==='direct_buy'&&r.status==='rejected'&&!!r.result;
  const consumed=new Set(rows.filter(r=>terminal(r)&&r.result).map(r=>matchingSelfAuthorization(r.request,rows,id)).filter(Boolean));
  return rows.filter(r=>!(r.request.profile===D_STABLECOINS_PROFILE&&r.status==='rejected')&&!rejectedProgrammableKasRelease(r)&&!archivedProgrammableKasLock(r)&&!completedBurns.has(r.request.operationId)&&!([KCC20_DEPLOY_PROFILE,KCC20_ISSUE_PROFILE,KCC20_BURN_PROFILE,KCC20_OWNERSHIP_PROFILE,PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(r.request.profile)&&r.status==='accepted')&&!consumed.has(r.request.operationId)&&!rows.some(l=>l.request.operationId===r.request.operationId&&['reveal','offer_authorize','offer_buy','offer_cancel','direct_authorize','direct_buy'].includes(l.request.stage)&&terminal(l)));}
 function paymentReservations(id){return unfinished(id).filter(row=>row.result||(approvals.get(row.request.requestId)?.until||0)>now());}
 function paymentBlocked(row){
  return Error('Check the saved app operation '+row.request.stage.replaceAll('_',' ')+
   ' ('+row.request.requestId+') in Saved app signing requests before another wallet payment.');
 }
 function assertCanSpend(id){const [row]=paymentReservations(id);if(row)throw paymentBlocked(row);}
 async function kasSpendReservations({walletId,network,address}){
  const rows=paymentReservations(walletId),reserved=new Set();
  for(const row of rows){
   const {request,result}=row;
   if(!result||request.profile!==OFFER_PROFILE||request.stage!=='offer_cancel'||
      request.network!==network||request.source!==address||request.source!==request.terms?.maker||
      request.publicKey!==state.vault(walletId)?.publicKey)throw paymentBlocked(row);
   // A verified maker cancellation spends only its original token listing output.
   try{
    const review=await inspectAppRequest(k,request,{allowExpired:true,now:now()});
    if(review.requestHash!==row.requestHash||review.outpoints.length!==1)throw Error('Saved offer cancellation changed.');
    await verifyAppResult(k,request,result,{now:now()});
    reserved.add(review.outpoints[0]);
   }catch{throw paymentBlocked(row);}
  }
  if(canonical(paymentReservations(walletId))!==canonical(rows))throw Error('Saved app operations changed. Check Saved app signing requests and try again.');
  return reserved;
 }
 function appReservations(id,r){
  const rows=unfinished(id);
  if(![PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(r.profile))return rows;
  const keys=transactionInputKeys(r.transactions);
  const inputs=keys&&new Set(keys.flatMap(batch=>batch.keys));
  // Immutable signed offer rows reserve their inputs, even when confirmation is unknown.
  return rows.filter(row=>!disjointSignedOffer(row,r,inputs));
 }
 function checkCovenantReservations(id,r){
  if([PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(r.profile)&&appReservations(id,r).some(row=>row.request.operationId!==r.operationId))
   throw Error(appOperationPending);
 }
 async function proof(r,review,phase){
  if(r.profile===D_STABLECOINS_PROFILE){
   const rpc=await rpcPool.get(r.network);
   return requireDStablecoinInputs(k,rpc,r,review,{checkMarketHead:phase==='before'});
  }
  if(r.profile===PROGRAMMABLE_KAS_PROFILE){
   const rpc=await rpcPool.get(r.network);
   return requireProgrammableKasInputs({k,rpc,request:r,review});
  }
  if(r.profile===KCC20_ISSUE_PROFILE||r.profile===KCC20_BURN_PROFILE||r.profile===KCC20_OWNERSHIP_PROFILE){
   const burn=r.profile===KCC20_BURN_PROFILE;
   if(burn&&r.cancellation){
    const row=journal.get(r.requestId);assertBurnCurrent(row);
    const checked=await check(r.requestId);if(checked.status==='accepted')throw Error('This Burn operation is already accepted. No new signature saved.');
   }
   const source=await (burn?checkKcc20BurnSources:r.profile===KCC20_OWNERSHIP_PROFILE?checkKcc20OwnershipSource:checkKcc20IssueSource)({k,request:r,review,fetchImpl:recoveryFetch});
   if(source.status!=='accepted')throw Error(burn?'App input holder history is unavailable or changed. No signature saved.':'App input minter history is unavailable or changed. No signature saved.');
   const addresses=[...new Set([r.source,...(burn?review.sourceHolderAddresses:[review.sourceControllerAddress])])];
   const rpc=await rpcPool.get(r.network),response=await rpc.getUtxosByAddresses({addresses});
   if(!Array.isArray(response?.entries))throw Error('App input evidence is unavailable.');
   for(const [index,input] of JSON.parse(r.transactions[0]).inputs.entries()){
    const matches=response.entries.filter(e=>{const point=e?.outpoint;
     try{const p=point?.toJSON?.()??point;return p?.transactionId===input.transactionId&&p.index===input.index;}finally{point?.free?.();}});
    if(matches.length!==1||!(matches[0] instanceof k.UtxoEntryReference))throw Error('App input is spent, ambiguous, or unavailable.');
    const e=matches[0],entry=e.entry,script=e.scriptPublicKey;let covenant;
    try{
     if(!(entry instanceof k.UtxoEntry))throw Error('App input covenant evidence is unavailable.');
     covenant=entry.covenantId;const actual=script.toJSON();
     if(e.isCoinbase!==false||String(e.amount)!==input.utxo.amount||String(e.blockDaaScore)!==input.utxo.blockDaaScore||
      actual.version!==0||'0000'+actual.script!==input.utxo.scriptPublicKey||
      (index<(burn?review.holderInputCount:1)?String(covenant)!==r.assetCovenantId:covenant!==undefined))
      throw Error('App input differs from the public chain.');
    }finally{covenant?.free();script.free();entry.free();}
   }
   return;
  }
  if(r.profile==='oma-krc20-direct-offer-v1'){
   const rpc=await rpcPool.get(r.network),response=await rpc.getUtxosByAddresses({addresses:[r.source,review.p2shAddress]}),entries=response.entries||[],earlier=new Set();
   for(const [n,text] of r.transactions.entries()){
    const safe=JSON.parse(text),tx=k.Transaction.deserializeFromSafeJSON(text),inputs=tx.inputs;
    try{
     for(const [index,i] of safe.inputs.entries()){
      if(earlier.has(i.transactionId))continue; // Ordered dependency already validated against its exact planned output.
      const e=entries.find(e=>{const o=e.outpoint?.toJSON?.()??e.outpoint;return o?.transactionId===i.transactionId&&o.index===i.index;});
      if(!e||e.covenantId||String(e.amount)!==i.utxo.amount||!!e.isCoinbase!==i.utxo.isCoinbase||(r.stage==='direct_commit'&&String(e.blockDaaScore)!==i.utxo.blockDaaScore))throw Error('Direct input is spent, changed, or unavailable.');
      const u=inputs[index].utxo,spk=u.scriptPublicKey;try{const a=spk.toJSON(),b=e.scriptPublicKey?.toJSON?.()??e.scriptPublicKey;if(a.version!==b?.version||a.script!==b?.script)throw Error('Direct input script differs from the public chain.');}finally{spk.free();u.free();}
     }
     const plan=review.plans[n];
     if(!plan.partial){
      for(const index of plan.signIndexes)inputs[index].signatureScript='41'+'00'.repeat(64)+'01';tx.inputs=inputs;
      const required=k.calculateTransactionFee(r.network==='mainnet'?'mainnet':'testnet-10',tx),paid=safe.inputs.reduce((sum,i)=>sum+BigInt(i.utxo.amount),0n)-safe.outputs.reduce((sum,o)=>sum+BigInt(o.value),0n);
      if(required===undefined||paid<required)throw Error('Direct transaction fee is below the SDK minimum.');
     }
    }finally{inputs.forEach(i=>i.free());tx.free();}earlier.add(safe.id);
   }return;
  }
  if(r.profile===OFFER_PROFILE&&r.stage==='offer_authorize')return; // Exact locally signed list output; not published until this authorization is saved.
  if(r.profile===OFFER_PROFILE&&['offer_buy','offer_cancel'].includes(r.stage)){const evidence=await checkOfferListing(k,r,{fetchImpl:recoveryFetch});if(evidence.state!=='confirmed')throw Error('The exact token listing is not confirmed. No payment was signed.');}
  const rpc=await rpcPool.get(r.network),response=await rpc.getUtxosByAddresses({addresses:[r.source,...(['reveal','offer_list','offer_buy','offer_cancel'].includes(r.stage)?[review.p2shAddress]:[])]}),entries=response.entries||[];
  const tx=k.Transaction.deserializeFromSafeJSON(r.transactions[0]),inputs=tx.inputs;
  try{for(const [index,i] of JSON.parse(r.transactions[0]).inputs.entries()){
   // Only the parent commit output may change accepting DAG block during review.
   // Its outpoint, amount, non-coinbase status and script remain verified exactly.
   const e=entries.find(e=>{const o=e.outpoint?.toJSON?.()??e.outpoint;return o?.transactionId===i.transactionId&&o.index===i.index;});if(!e||e.covenantId||String(e.amount)!==i.utxo.amount||!!e.isCoinbase!==i.utxo.isCoinbase||(r.profile===KCC20_DEPLOY_PROFILE||!(['reveal','offer_list','offer_buy','offer_cancel'].includes(r.stage)&&index===0))&&String(e.blockDaaScore)!==i.utxo.blockDaaScore)throw Error('App input is spent, changed, or unavailable.');
   const utxo=inputs[index].utxo,expected=utxo.scriptPublicKey;try{const a=expected.toJSON(),b=e.scriptPublicKey?.toJSON?.()??e.scriptPublicKey;if(a.version!==b?.version||a.script!==b?.script)throw Error('App input script differs from the public chain.');}finally{expected.free();utxo.free();}
  }}finally{inputs.forEach(i=>i.free());tx.free();}
 }
 async function inspect(r){const w=selected(r);checkStandalone(w.id);const review=await inspectAppRequest(k,r,{now:now(),parentResult:parent(r),allowSavedRevealRecovery:true,artifactBytes});
  offerWhitelist(r,state.whitelist(w.id),now());
  const destination=r.profile===PROGRAMMABLE_KAS_PROFILE?programmableKasDestination(review):review.payload.to;
  if(destination&&!(r.profile==='oma-krc20-direct-offer-v1'&&r.stage==='direct_buy')){
   const g=walletWhitelistGateForSend({active:{network:r.network,whitelist:state.whitelist(w.id)},to:destination,nowMs:now()});
   if(!g.ok)throw Error(g.error);
  }
  return {w,review};
 }
 async function load(text,{localTransfer=false}={}){
  if(typeof text!=='string'||Buffer.byteLength(text)>512*1024)throw Error('App request file is too large.');const r=JSON.parse(text);if(r?.kind==='oma-app-result')throw Error('This is a signed result, not an unsigned request. Use the website Signed result file field; this file does not need signing again.');
  const pilotSetup=isLocalDStablecoinRedeemPilot(r)&&['create-family','open-vault'].includes(r.stage);
  if((r?.origin===D_STABLECOINS_WALLET_ORIGIN)!==(localTransfer||pilotSetup))throw Error('Start from Send, Swaps, or Redeem in OMA Desktop Wallet.');
  const {w,review}=await inspect(r),old=journal.get(r.requestId);
  if(old){if(old.requestHash!==review.requestHash||old.owner!==w.id)throw Error('App request ID was reused with changed contents.');if(old.status==='cancelled')throw Error('App request was cancelled.');return summary(old);}
  if(journal.list().some(row=>row.owner===w.id&&row.request.operationId===r.operationId&&
      ([PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(row.request.profile)||[PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(r.profile))))
   throw Error('A Programmable KAS operation already has a saved request.');
  // A saved signed final phase may be accepted even if its completion was missed.
  // Reuse the exact public proof check; unknown/pending evidence keeps its reservation.
  for(const e of appReservations(w.id,r).filter(e=>e.request.operationId!==r.operationId&&e.result&&(
   ['reveal','offer_authorize','offer_buy','offer_cancel','direct_authorize','direct_buy'].includes(e.request.stage)||
   e.request.profile===D_STABLECOINS_PROFILE||
   e.request.profile===PROGRAMMABLE_KAS_PROFILE&&e.request.source===r.source&&
   e.request.network===r.network&&e.request.publicKey===r.publicKey&&e.request.origin===r.origin||
   [KCC20_ISSUE_PROFILE,KCC20_DEPLOY_PROFILE,KCC20_BURN_PROFILE,KCC20_OWNERSHIP_PROFILE].includes(e.request.profile)&&
   e.request.stage===(e.request.profile===KCC20_ISSUE_PROFILE?'issue':e.request.profile===KCC20_BURN_PROFILE?'burn':e.request.profile===KCC20_OWNERSHIP_PROFILE?'change-owner':'deploy')&&
   e.request.source===r.source&&e.request.network===r.network&&e.request.publicKey===r.publicKey&&e.request.origin===r.origin))){
   try{await check(e.request.requestId);}catch{} // Keep the durable reservation on unavailable evidence.
  }
  const records=journal.list();
  for(const e of records){const q=e.request,approval=approvals.get(q.requestId);
   const hasCurrentApproval=approval&&(q.profile===PROGRAMMABLE_KAS_PROFILE?approval.until>=now():approval.until>now());
   if(e.owner===w.id&&q.source===r.source&&q.network===r.network&&q.publicKey===r.publicKey&&q.operationId!==r.operationId&&
      e.status==='prepared'&&e.result===null&&(['commit','offer_commit','direct_commit'].includes(q.stage)||[PROGRAMMABLE_KAS_PROFILE,D_STABLECOINS_PROFILE].includes(q.profile))&&
      Number.isSafeInteger(q.expiresAt)&&q.expiresAt<=now()&&!hasCurrentApproval&&
      records.filter(t=>t.owner===e.owner&&t.request.operationId===q.operationId).length===1)journal.put({...e,status:'cancelled'});
  }
  if(r.profile===KCC20_BURN_PROFILE&&r.cancellation){
   const group=burnGroup(r,w.id),child=group.child;
   kcc20BurnGroup([group.parent,{request:r,requestHash:review.requestHash,owner:w.id,status:'prepared',result:null}]);
   if(!group.accepted&&child&&!child.result&&child.status==='prepared'&&child.request.expiresAt<=now()&&!(approvals.get(child.request.requestId)?.until>now()))
    journal.put({...child,status:'cancelled'});
  }
  const pending=appReservations(w.id,r),linkedMaker=matchingSelfAuthorization(r,journal.list(),w.id);if(pending.some(e=>e.request.operationId!==r.operationId&&e.request.operationId!==linkedMaker))throw Error(appOperationPending);
  let recoveryGroup=null;
  if(r.profile===KCC20_BURN_PROFILE&&r.cancellation){
   const proposed={request:r,requestHash:review.requestHash,owner:w.id,status:'prepared',result:null};
   recoveryGroup=kcc20BurnGroup([...journal.list().filter(e=>e.owner===w.id&&e.request.operationId===r.operationId),proposed]);
   if(recoveryGroup.accepted||recoveryGroup.child!==proposed)throw Error('Burn cancellation already exists or the operation is accepted.');
   const checked=await check(recoveryGroup.parent.request.requestId);if(checked.status==='accepted')throw Error('Original Burn is already accepted.');
  }
  const retainedAuthorization=e=>!!r.renewal&&e.request.operationId===r.operationId&&!!e.result&&(
   canonical(e.request)===canonical(r.renewal.request)&&canonical(e.result)===canonical(r.renewal.result)||
   !!e.request.renewal&&canonical(e.request.renewal.request)===canonical(r.renewal.request));
  if(pending.some(e=>e.request.stage===r.stage&&!retainedAuthorization(e)&&!(recoveryGroup&&e.request.requestId===recoveryGroup.parent.request.requestId)))throw Error('A saved app phase already exists. Reuse its request instead of replacing it.');
  journal.put({request:r,requestHash:review.requestHash,owner:w.id,status:'prepared',result:null});return summary(journal.get(r.requestId));
 }
 async function loadAfterExpiredCovenant(prior,next){return exclusively(async()=>{
  const owner=selected(next).id;
  const eligible=prior.profile===PROGRAMMABLE_KAS_PROFILE&&next.profile===PROGRAMMABLE_KAS_PROFILE&&
   ['lock','release'].includes(prior.stage)&&prior.operationId!==next.operationId&&prior.requestId!==next.requestId&&
   ['origin','bindingId','network','source','publicKey'].every(field=>prior[field]===next[field])&&
   Number.isSafeInteger(prior.expiresAt)&&prior.expiresAt<=now();
  const approval=approvals.get(prior.requestId);
  if(!eligible||approval&&approval.until>=now())throw Error('The previous Covenant Tools request is still reserved.');
  const rows=journal.list().filter(row=>row.owner===owner&&row.request.operationId===prior.operationId);
  const previous=journal.get(prior.requestId);
  if(previous?(rows.length!==1||previous.owner!==owner||previous.result!==null||
     !['prepared','cancelled'].includes(previous.status)||canonical(previous.request)!==canonical(prior)) : rows.length!==0)
   throw Error('The previous Covenant Tools request is still reserved.');
  const replacement=await load(JSON.stringify(next));
  if(previous&&journal.get(prior.requestId)?.status!=='cancelled')throw Error('The previous Covenant Tools request is still reserved.');
  return replacement;
 });}
 async function walletTransferSources(query){
  const {network,id,token}=query;
  const prefix='D-STABLECOIN:';
  const familyId=token?.startsWith(prefix)?token.slice(prefix.length):'';
  if(network!=='testnet'||!redeemPilot||!/^[a-f0-9]{64}$/.test(familyId))
   throw Error('Select a confirmed Kraken demo Testnet-10 holding.');
  const identity=publicIdentity({network,id});
  const {sources}=await redeemPilot.holdings(identity.address);
  const holders=sources.filter(source=>source.point.utxo.covenantId===familyId)
   .sort((a,b)=>Number(BigInt(b.state.amount)-BigInt(a.state.amount)));
  if(!holders.length)throw Error('Refresh holdings and select a confirmed D-Stablecoin output.');
  return {identity,familyId,holders};
 }
 async function buildWalletTransfer(query){
  const {identity,familyId,holders}=await walletTransferSources(query);
  const {address:source,publicKey,network}=identity;
  checkStandalone(query.id);assertCanSpend(query.id);
  const requested=number(query.amount);
  const holder=holders.findLast(coin=>number(coin.state.amount)>=requested);
  if(!holder||requested===0n)throw Error('Choose an amount within one confirmed D-Stablecoin output. Use MAX to fill that amount.');
  const allowed=walletWhitelistGateForSend({active:{network,whitelist:state.whitelist(query.id)},to:query.to,nowMs:now()});
  if(!allowed.ok)throw Error(allowed.error);
  const spk=k.payToAddressScript(source);
  let script;
  try{const raw=spk.toJSON();script=raw.version.toString(16).padStart(4,'0')+raw.script;}finally{spk.free();}
  const rpc=await rpcPool.get(network);
  const entries=await readDStablecoinUtxos(k,rpc,[script]);
  const funding=entries.filter(point=>point.utxo.covenantId===null&&point.utxo.isCoinbase===false&&point.utxo.scriptPublicKey===script)
   .sort((a,b)=>Number(BigInt(b.utxo.amount)-BigInt(a.utxo.amount)))[0];
  if(!funding)throw Error('A confirmed ordinary Testnet-10 KAS output is required for fees.');
  const terms={familyId,coins:[holder],funding,amountRaw:query.amount,reserveSompi:'0',recipient:query.to};
  const createdAt=now();
  const requestFields={kind:'oma-app-request',version:1,profile:D_STABLECOINS_PROFILE,stage:'transfer',origin:D_STABLECOINS_WALLET_ORIGIN,
   network,source,publicKey,createdAt,expiresAt:createdAt+120000,requestId:randomUUID(),operationId:randomUUID(),
   quote:null,submitOnApproval:true};
  async function build(transactionTerms){
   const review=await composeDStablecoin(k,'transfer',source,publicKey,transactionTerms,null);
   const request={...requestFields,terms:transactionTerms,artifactSha256:review.artifactSha256,
    transactions:[JSON.stringify(review.transaction)]};
   return {request,review};
  }
  const standard=await build(terms);
  const {request,review}=query.comparePriority===true
   ?await chooseTransactionSpeed({k,rpc,standard,buildPriority:priorityFeeRate=>build({...terms,priorityFeeRate}),
    chooseFee,now,requirePriorityOption:true})
   :standard;
  const current=publicIdentity({network,id:query.id});
  if(current.address!==source||current.publicKey!==publicKey)throw Error('Selected wallet changed.');
  return {request,feeSompi:review.feeSompi};
 }
 function dk1LockRow(query){
  const identity=publicIdentity(query),row=journal.get(query.requestId);
  if(row?.owner!==query.id||row.request.stage!=='swap-lock'||row.request.source!==identity.address||
     row.request.publicKey!==identity.publicKey||row.request.network!==query.network)
   throw Error('Select a saved lock from the active maker wallet.');
  return {identity,row};
 }
 function dk1Previous(id,stage,transactionId){
  return journal.list().find(row=>row.owner===id&&row.request.stage===stage&&
   !['cancelled','rejected'].includes(row.status)&&!(row.status==='prepared'&&row.request.expiresAt<=now())&&
   row.request.terms.plan.locked.transactionId===transactionId);
 }
 async function dk1SwapRows(query){
  const identity=publicIdentity(query);
  const rows=journal.list().filter(row=>row.owner===query.id&&row.request.stage==='swap-lock'&&
   row.request.source===identity.address&&row.request.network===query.network&&
   !['cancelled','rejected'].includes(row.status)&&
   !(row.status==='prepared'&&!row.result&&row.request.expiresAt<=now()));
  const entries=rows.map(row=>{
    const entry=summary(row),{sale}=row.request.terms.plan;
    const refund=dk1Previous(query.id,'swap-refund',entry.transactionId);
    return {...entry,familyId:sale.familyId,amount:formatDStablecoinRaw(sale.amountRaw,6),price:units(sale.kasPriceSompi),
     listingDuration:dk1ListingDuration(row.request),refund:refund?summary(refund):null};
   });
  // This read cannot reserve or change a journal entry. Keep signing available while it runs.
  const checks=entries.flatMap((entry,index)=>entry.hasResult&&entry.refund?.status!=='accepted'
   ?[{entry,request:rows[index].request}]:[]);
  for(let offset=0;offset<checks.length;offset+=6){
   await Promise.all(checks.slice(offset,offset+6).map(async ({entry,request})=>{
    try{entry.listing=await checkDK1Lock(k,await rpcPool.get(query.network),request,recoveryFetch);}
    catch{entry.listing={status:'checking'};}
   }));
  }
  return entries;
 }
 const dk1MakerBatches=new Map();
 async function readBatchHolder(rpc,holders){
  if(!holders.length)return null;
  const live=await readDStablecoinUtxos(k,rpc,holders.map(({point})=>point.utxo.scriptPublicKey));
  return holders.find(({point})=>live.some(coin=>coin.transactionId===point.transactionId&&coin.index===point.index&&
   coin.utxo.scriptPublicKey===point.utxo.scriptPublicKey&&coin.utxo.amount===point.utxo.amount&&
   coin.utxo.covenantId===point.utxo.covenantId&&coin.utxo.isCoinbase===false))??null;
 }
 function isTransientMakerRead(error){
  return ['TimeoutError','AbortError'].includes(error?.name)||
   /tim(?:ed out|eout)|fetch failed|history is still updating|ECONNRESET|ETIMEDOUT/i.test(error?.message||'');
 }
 async function dk1Maker(query){
  const prefix='D-STABLECOIN:';
  const familyId=query.token?.startsWith?.(prefix)?query.token.slice(prefix.length):'';
  if(query.network!=='testnet'||!dStablecoinSwapFamily(familyId))throw Error('Select a verified Testnet-10 DK1 or DKD1 holding.');
  checkStandalone(query.id);
  const amount=number(query.amount),quantity=query.quantity??1;
  if(amount<=0n||!Number.isInteger(quantity)||quantity<1||quantity>10)
   throw Error('Choose a positive token amount and between 1 and 10 offers.');
  const identity=publicIdentity(query),rpc=await rpcPool.get('testnet');
  let previous=null;
  if(query.previousLock){
   const {row}=dk1LockRow({...query,requestId:query.previousLock});
   if(row.status!=='accepted'||!row.result||row.request.terms.plan.sale.familyId!==familyId)
    throw Error('Confirm the preceding lock for this family before creating the next offer.');
   previous=row.request;
  }
  const tracked=dk1MakerBatches.get(query.id);
  let remaining=tracked?.requestId===previous?.requestId?tracked?.holders:null;
  let holder;
  // Give the indexed node time to surface a confirmed change output before continuing.
  for(const pause of previous?[1_500,2_500,5_000,8_000]:[0]){
   if(pause)await sleep(pause);
   publicIdentity(query);
   try{
    if(previous){
     const change=await readDK1LockChange(k,rpc,previous);
     if(change&&number(change.state.amount)>=amount)holder=change;
    }
    if(!holder&&remaining){
     holder=await readBatchHolder(rpc,remaining.filter(coin=>number(coin.state.amount)>=amount));
    }
    if(!holder&&!remaining){
     const {holders}=await walletTransferSources(query);
     const available=holders.reduce((count,coin)=>count+number(coin.state.amount)/amount,0n);
     if(available<BigInt(quantity)){
      if(!previous)throw Error('Confirmed '+dStablecoinSwapSymbol(familyId)+' holdings cover '+available+' offers at this amount.');
     }else{
      // Start a batch from the largest holder and retain other confirmed inputs for later locks.
      holder=quantity>1?holders[0]:holders.findLast(coin=>number(coin.state.amount)>=amount);
      if(quantity>1)remaining=holders;
     }
    }
    if(holder)break;
   }catch(error){
    if(!previous||!isTransientMakerRead(error))throw error;
   }
  }
  if(!holder)throw Error('The next token input is still unavailable on Testnet-10. Check the saved locks and refresh holdings before making more offers.');
  const build=await prepareDK1MakerLock({k,rpc,identity,holder,amountRaw:query.amount,price:query.price,ttl:query.ttl,
   chooseFee:query.op==='dk1-swap-lock'?chooseFee:undefined,now});
  publicIdentity(query);
  return {...build,batchHolders:remaining?.filter(({point})=>point.transactionId!==holder.point.transactionId||
   point.index!==holder.point.index)};
 }
 async function dk1Refund(query){
  const {identity,row}=dk1LockRow(query);
  if(!row.result||!['signed','pending','unknown','accepted'].includes(row.status))
   throw Error('Verify the signed swap lock before refund.');
  const prior=dk1Previous(query.id,'swap-refund',summary(row).transactionId);
  if(prior)return summary(prior);
  const offer=await makeDStablecoinOpenOffer(k,row.request,row.result,{now:now()});
  const {request}=await prepareDK1OpenSpend({k,rpc:await rpcPool.get(query.network),identity,offer,refund:true,now,fetchImpl:recoveryFetch});
  // The reconstructed refund requires both exact lock outputs to be live.
  dk1LockRow(query);
  if(row.status!=='accepted')journal.put({...row,status:'accepted'});
  return load(JSON.stringify(request),{localTransfer:true});
 }
 async function beginDK1Buy(query,offer,{publishedAt,quote}={}){return exclusively(async()=>{
  const identity=publicIdentity(query);
  checkStandalone(query.id);
  const chooseBuyFee=chooseFee&&(async(options,standard)=>dk1Previous(query.id,'swap-buy',
   standard.terms.plan.locked.transactionId)?'standard':chooseFee(options));
  const {request}=await prepareDK1OpenSpend({k,rpc:await rpcPool.get(query.network),identity,offer,publishedAt,
   chooseFee:chooseBuyFee,now,fetchImpl:recoveryFetch});
  const {sale}=request.terms.plan;
  if(quote&&(quote.offerId!==offer.offerId||quote.asset?.familyId!==sale.familyId||
   quote.amount!==formatDStablecoinRaw(sale.amountRaw,6)||quote.askSompi!==sale.kasPriceSompi||
   quote.maker!==sale.makerAddress||quote.expiresAt!==(request.terms.listingExpiresAt||null)))
   throw Error('The D-Stablecoin purchase differs from the website quote. Refresh Offers.');
  const prior=dk1Previous(query.id,'swap-buy',request.terms.plan.locked.transactionId);
  return prior?summary(prior):load(JSON.stringify(request),{localTransfer:true});
 });}
 async function dk1PublishPacket(query){return exclusively(async()=>{
  const {row}=dk1LockRow(query),entry=summary(row);
  if(!['signed','pending','unknown','accepted'].includes(row.status)||!row.result||
     dk1Previous(query.id,'swap-refund',entry.transactionId))
   throw Error('Select a signed swap lock without a saved refund.');
  const offer=await makeDStablecoinOpenOffer(k,row.request,row.result,{now:now()});
  await readLiveDStablecoinOpenOffer(k,await rpcPool.get(query.network),offer,{allowExpired:true,fetchImpl:recoveryFetch,now:now()});
  dk1LockRow(query);
  if(row.status!=='accepted')journal.put({...row,status:'accepted'});
  return offer;
 });}
 function markDStablecoinAccepted(row,evidence){
  if(redeemDeployment?.matches(row.request))redeemDeployment.record(row,evidence);
  return summary(journal.put({...row,status:'accepted'}));
 }
 function savedRedeemDeployment(){
  return journal.list().find(row=>redeemDeployment.matches(row.request)&&
   !['cancelled','rejected'].includes(row.status)&&(row.status!=='prepared'||row.request.expiresAt>now()));
 }
 async function submitWalletTransfer(id){
  const row=journal.get(id),r=row?.request;
  const swap=isDStablecoinSwapStage(r?.stage);
  if(r?.origin!==D_STABLECOINS_WALLET_ORIGIN||r.profile!==D_STABLECOINS_PROFILE||!(r.stage==='transfer'||swap||isLocalDStablecoinRedeemPilot(r))||!row.result)
   throw Error('Select a saved wallet operation ready for submission.');
  const wallet=selected(r);
  if(wallet.id!==row.owner)throw Error('The saved transfer belongs to a different wallet.');
  if(row.status!=='signed')return check(id);
  checkStandalone(wallet.id);checkCovenantReservations(wallet.id,r);
  const review=await inspectAppRequest(k,r,{allowExpired:true,now:now()});
  await verifyAppResult(k,r,row.result,{now:now()});
  const rpc=await rpcPool.get(r.network);
  const transactionId=review.transaction.id;
  const accepted=await acceptedDStablecoinTransaction(rpc,JSON.parse(row.result.transactions[0]),recoveryFetch);
  if(accepted)return markDStablecoinAccepted(row,accepted);
  if(r.stage==='swap-buy'&&r.terms.listingExpiresAt&&r.terms.listingExpiresAt<=now())
   return summary(journal.put({...row,status:'rejected'}));
  try{await requireDStablecoinInputs(k,rpc,r,review);}
  catch(error){
   if(swap&&await hasAcceptedDK1SwapConflict(k,rpc,r,recoveryFetch))
    return summary(journal.put({...row,status:'rejected'}));
   throw error;
  }
  if(selected(r).id!==row.owner)throw Error('Selected wallet changed.');
  if(review.payload.to){
   const allowed=walletWhitelistGateForSend({active:{network:r.network,whitelist:state.whitelist(row.owner)},to:review.payload.to,nowMs:now()});
   if(!allowed.ok)throw Error(allowed.error);
  }
  checkStandalone(wallet.id);checkCovenantReservations(wallet.id,r);
  if(journal.get(id)?.status!=='signed')return check(id);
  const transaction=k.Transaction.deserializeFromSafeJSON(row.result.transactions[0]);
  try{
   journal.put({...row,status:'unknown'});
   const submitted=await rpc.submitTransaction({transaction});
   if(submitted?.transactionId!==transactionId)return summary(journal.get(id));
   return summary(journal.put({...row,status:'pending'}));
  }finally{transaction.free();}
 }
 function summary(row){return {id:row.request.requestId,operationId:row.request.operationId,createdAt:row.request.createdAt,stage:row.request.stage,operation:row.request.profile===D_STABLECOINS_PROFILE?'D-Stablecoin '+row.request.stage.replaceAll('-',' '):row.request.profile===PROGRAMMABLE_KAS_PROFILE?programmableKasOperation(row.request):row.request.profile===KCC20_OWNERSHIP_PROFILE?'KCC20 change ownership':row.request.profile===KCC20_BURN_PROFILE?(row.request.cancellation?'KCC20 cancel Burn':'KCC20 burn'):row.request.profile===KCC20_ISSUE_PROFILE?'KCC20 issue':row.request.profile===KCC20_DEPLOY_PROFILE?'KCC20 deploy':JSON.parse(row.request.payloadJson).op,source:row.request.source,network:row.request.network,status:row.request.stage==='direct_authorize'&&row.result&&row.status!=='accepted'?'authorized — awaiting purchase':row.status,hasResult:!!row.result,...(row.request.profile===D_STABLECOINS_PROFILE?{dStablecoin:true}:{}),...(row.request.origin===D_STABLECOINS_WALLET_ORIGIN?{localTransfer:row.request.stage==='transfer',localRedeemPilot:isLocalDStablecoinRedeemPilot(row.request),dk1Swap:isDStablecoinSwapStage(row.request.stage),...(isDStablecoinSwapStage(row.request.stage)?{sellSymbol:dStablecoinSwapSymbol(row.request.terms.plan.sale.familyId)}:{}),transactionId:JSON.parse(row.request.transactions[0]).id}:{}),...(rejectedProgrammableKasRelease(row)?{competingSpend:true}:{}),...(canArchiveExpiredLock(row)?{canArchiveExpiredLock:true}:{})};}
 function input(id){const row=journal.get(id);if(!row||row.status==='cancelled')throw Error('App request is unavailable.');const w=selected(row.request);checkStandalone(w.id);assertBurnCurrent(row);if(row.result)throw Error('App result is already saved. Export it instead of signing again.');checkCovenantReservations(w.id,row.request);return {request:row.request,parentResult:parent(row.request),whitelist:state.whitelist(w.id)};}
 async function review(r,requestHash,workerDeadline=null){
  const row=journal.get(r.requestId);if(!row||row.result||row.status==='cancelled'||await digest(r)!==row.requestHash||requestHash!==row.requestHash)throw Error('App review differs from the saved request.');
  assertBurnCurrent(row);
  if(workerDeadline!==null&&!Number.isSafeInteger(workerDeadline))throw Error('Invalid app approval deadline.');
  const recoverable=!!parent(r)?.result&&['reveal','offer_list','offer_authorize','direct_authorize'].includes(r.stage);
  // The native approval closes before the worker's 180-second reply wait so
  // the post-approval public-input check can complete within that same wait.
  const nativeDeadline=Math.min(now()+165000,workerDeadline===null?Infinity:workerDeadline-15000,recoverable?Infinity:r.expiresAt);
  const reviewProof=async phase=>{try{return await proof(row.request,review,phase);}catch(error){
   if(!String(error?.message||'').startsWith('Public blockchain connection unavailable (RPC_'))throw error;
   const code=/\((RPC_(?:TIMEOUT|RESOLVER|SOCKET|UNCLASSIFIED))\)/.exec(error.message)?.[1]||'RPC_UNCLASSIFIED';
   throw Error(`Public blockchain connection unavailable (${code}) ${phase} approval. No signature saved.`);
  }};
  let w,review;
  try{({w,review}=await inspect(row.request));}catch(error){
   const code=/^Public blockchain connection unavailable \((RPC_(?:TIMEOUT|RESOLVER|SOCKET|UNCLASSIFIED))\)/.exec(String(error?.message||''))?.[1];
   if(!code)throw error;
   throw Error(`Public blockchain connection unavailable (${code}) before approval. No signature saved.`);
  }
  checkCovenantReservations(w.id,row.request);
  const beforeEvidence=await reviewProof('before');
  const localBuy=r.profile===OFFER_PROFILE&&r.stage==='offer_buy'&&localDosPurchase(r.requestId);
  const websiteBuy=localBuy?.hosted===true;
  const cancellation=r.profile===OFFER_PROFILE&&r.stage==='offer_cancel'&&localDosCancellation(r.requestId);
  const homeCancel=cancellation&&!cancellation.local;
  const programmableKas=r.profile===PROGRAMMABLE_KAS_PROFILE,dStablecoin=r.profile===D_STABLECOINS_PROFILE;
  let quantity;const a=review.payload,kcc20Deploy=r.profile===KCC20_DEPLOY_PROFILE,kcc20Issue=r.profile===KCC20_ISSUE_PROFILE,kcc20Burn=r.profile===KCC20_BURN_PROFILE,kcc20Ownership=r.profile===KCC20_OWNERSHIP_PROFILE;
  if(programmableKas||dStablecoin)quantity=null;
  else if(kcc20Ownership)quantity=`KCC20 Change Ownership\nCurrent owner: ${review.source}\nNew owner: ${review.newOwnerAddress}\nName: ${review.name}\nSymbol: ${review.symbol}\nAsset covenant ID: ${review.assetCovenantId}\nMaximum supply (base units): ${review.maxSupplyRaw}\nLifetime issued (base units): ${review.issuedSupplyRaw}\nRemaining allowance (base units): ${review.remainingSupplyRaw}\nMinter carrier: ${units(review.controllerCarrierSompi)} KAS\nOrdinary KAS funding: ${units(review.fundingSompi)} KAS\nUnbound KAS change: ${units(review.changeSompi)} KAS\nFee: ${units(review.feeSompi)} KAS\nSource minter: ${review.sourceControllerOutpoint}\nTransaction ID: ${review.transactionId}`;
  else if(kcc20Burn)quantity=`${review.cancellation?'Cancel Burn and keep token':'KCC20 personal Burn'}\nName: ${review.name}\nSymbol: ${review.symbol}\nDecimals: ${review.decimals}\nDestroy (base units): ${review.burnAmountRaw}\nSelected source amount (base units): ${review.sourceAmountRaw}\nRemainder (base units): ${review.remainderAmountRaw}\nLifetime issuance and mint allowance remain unchanged.\nPolicy reference: ${review.policyHash??'none'}\nAsset covenant ID: ${review.assetCovenantId}\nSource holders: ${review.sourceHolderOutpoints.join(', ')}\nTransaction ID: ${review.transactionId}\nHolder inputs: ${review.holderInputCount}\nFunding inputs: ${review.inputCount-review.holderInputCount}\nSource holder carrier: ${units(review.holderCarrierSompi)} KAS\nRetained remainder carrier: ${units(review.remainderCarrierSompi)} KAS\nOrdinary KAS funding: ${units(review.fundingSompi)} KAS\nUnbound KAS return: ${units(review.changeSompi)} KAS`;
  else if(kcc20Issue)quantity=`KCC20 personal Issue\nName: ${review.name}\nSymbol: ${review.symbol}\nDecimals: ${review.decimals}\nIssue amount (base units): ${review.issueAmountRaw}\nMaximum supply (base units): ${review.maxSupplyRaw}\nLifetime issued before (base units): ${review.issuedSupplyBeforeRaw}\nLifetime issued after (base units): ${review.issuedSupplyAfterRaw}\nRemaining mint allowance (base units): ${review.remainingSupplyRaw}\nPolicy reference: ${review.policyHash??'none'}\nAsset covenant ID: ${review.assetCovenantId}\nSource minter: ${review.sourceControllerOutpoint}\nTransaction ID: ${review.transactionId}\nFunding inputs: ${review.inputCount-1}\nRetained minter carrier: ${units(review.controllerCarrierSompi)} KAS\nRecipient holder carrier: ${units(review.holderCarrierSompi)} KAS\nOrdinary KAS funding: ${units(review.fundingSompi)} KAS\nUnbound KAS change: ${units(review.changeSompi)} KAS`;
  else if(kcc20Deploy)quantity=`KCC20 personal Deploy\nName: ${review.name}\nSymbol: ${review.symbol}\nDecimals: ${review.decimals}\nMaximum supply (base units): ${review.maxSupplyRaw}\nInitial issue (base units): ${review.initialIssueRaw}\nPolicy reference: ${review.policyHash??'none'}\nGenesis covenant ID: ${review.assetCovenantId}\nTransaction ID: ${review.transactionId}\nFunding inputs: ${review.inputCount}\nProgram outputs: ${review.outputCount-1}\nKAS locked in genesis outputs: ${units(review.genesisKasSompi)} KAS\nUnbound KAS change: ${units(review.changeSompi)} KAS`;
  else if(r.profile==='oma-krc20-direct-offer-v1'){const t=r.terms;quantity=`KRC20 DIRECT SWAP: ${r.stage.replace('direct_','').toUpperCase()}\nToken: ${t.asset.ca?'CA:'+t.asset.ca:t.asset.tick}\nAmount (base units): ${t.amountRaw}\nFixed token recipient: ${t.recipient}\nSale price: ${units(t.askSompi)} KAS\nMaker settlement: ${units(review.settlementSompi)} KAS (price plus 0.34 KAS deposit)\nMaker payment address: ${t.maker}\nTransactions: ${r.transactions.length}\n${r.stage==='direct_authorize'?'Partial authorization only: this is not a completed sale or a transaction to broadcast. Expiring the website listing does not revoke it.':r.stage==='direct_buy'?'Only buyer funding inputs are signed. The maker signature and settlement are retained.':'Commit the transfer for this fixed recipient; the buyer later funds the sale.'}`;}
  else if(localBuy){
   const t=r.terms, tx=JSON.parse(r.transactions[0]);
   quantity=`Receive: ${localBuy.amount} ${t.asset.tick??localBuy.label}
${t.asset.ca?'Contract address: '+t.asset.ca+'\n':''}Pay seller: ${units(t.askSompi)} KAS
Seller: ${t.maker}
Token recipient: ${r.source}
Buyer carrier output: ${units(tx.outputs[1].value)} KAS
Your KAS change: ${units(tx.outputs[3].value)} KAS
Maker deposit returned to seller: ${units(r.listing.amountSompi)} KAS
Transaction: ${tx.id}`;
  }
  else if(cancellation){
   const {asset}=r.terms;
   quantity=`Return to maker: ${cancellation.amount} ${asset.tick??cancellation.label}
${asset.ca?'Contract address: '+asset.ca+'\n':''}Return address: ${r.source}
Listing output: ${r.listing.transactionId}:${r.listing.index}
Remaining KAS deposit returned: ${units(review.changeSompi)} KAS
Transaction: ${JSON.parse(r.transactions[0]).id}`;
  }
  else if(r.profile===OFFER_PROFILE){const t=r.terms;quantity=`KRC20 offer: ${r.stage.replace('offer_','').toUpperCase()}\nToken: ${t.asset.ca?'CA:'+t.asset.ca:t.asset.tick}\nAmount (base units): ${t.amountRaw}\nSale price: ${units(t.askSompi)} KAS\nSeller / KAS payment address: ${t.maker}\n${r.stage==='offer_buy'?'Token recipient and KAS change: '+r.source+'\nSeller deposit refund: '+units(r.listing.amountSompi)+' KAS':r.stage==='offer_cancel'?'Return tokens and remaining deposit to: '+r.source:r.stage==='offer_authorize'?'Standing sale authorization: any buyer may complete this exact price. The buyer receives the listed tokens. This signature is not a completed sale. Cancel the listing on-chain to revoke it.':'Prepare the listing for a later fixed-price sale.'}\n${t.expiresAt?'Offer display expiry: '+new Date(t.expiresAt).toISOString()+'. Expiry does not revoke a signed sale.':'No offer expiry.'}`;}
  else if(a.op==='deploy')quantity=`Name: ${a.name}\nMaximum supply (base units): ${a.max==='0'?'Unlimited':a.max}\nDecimals: ${a.dec}\nPremine (base units): ${a.pre||'0'}`;
  else if(a.op==='chown')quantity=`Contract: ${a.ca}\nNew owner: ${a.to}\nThis transfers token ownership and future issuer authority to the new owner.`;
  else{const m=await metadata({network:r.network,token:'CA:'+a.ca}),display=tokenDisplay(m,r.network,'CA:'+a.ca,a.amt);quantity=`Asset: ${display.label}\nContract: ${a.ca}\nAmount: ${display.amount} (${display.raw} base units; decimals ${display.decimals})`;}
  if(review.cancellation)quantity+='\nCancel the saved Burn by returning the same token and carrier to this wallet.\nOriginal request: '+review.cancellation.parentRequestId+'\nOriginal transaction: '+review.cancellation.parentTransactionId+'\nOriginal fee: '+units(review.cancellation.oldFeeSompi)+' KAS\nCancellation fee: '+units(review.cancellation.newFeeSompi)+' KAS\nThe original signed transaction remains preserved. Only one transaction can spend this input. The token is kept only after the cancellation is accepted.';
  if(r.renewal)quantity+='\nReauthorize existing offer: '+r.renewal.offerId+'\nOriginal expiry: '+new Date(r.renewal.request.terms.expiresAt).toISOString()+'\nNew expiry: '+new Date(r.terms.expiresAt).toISOString()+'\nSame offer and original deposit; no new commit. Previous signatures remain valid on chain.';
  if(r.profile===OFFER_PROFILE&&r.stage==='offer_buy'&&r.source===r.terms.maker)quantity+='\nSelf-purchase: buyer and seller are this same wallet. The listed tokens, sale payment and deposit return here; network fees still apply. This does not test a separate buyer wallet.';
  if(nativeDeadline<=now())throw Error('App approval timed out. No signature saved.');
  const localMaker=r.profile===OFFER_PROFILE&&['offer_commit','offer_list','offer_authorize'].includes(r.stage)&&localMakerRequest(r.requestId);
  const escrow=programmableKas&&r.policy===PROGRAMMABLE_KAS_ESCROW_REFUND;
  const delayedRecovery=programmableKas&&r.policy===PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY;
  const splitRelease=escrow||delayedRecovery;
  const timedKas=programmableKas&&!splitRelease&&programmableKasHasAbsoluteTimeLock(r.policy);
  const timedBranch=splitRelease&&(r.stage==='lock'||review.releaseRequiresDaa);
  if((timedKas||timedBranch)&&typeof beforeEvidence?.currentDaa!=='string')
   throw Error(programmableKasNames[r.policy]+' maturity could not be checked. No signature saved.');
  const relativeKas=programmableKas&&r.policy===PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK;
  if(relativeKas&&r.stage==='release'&&(typeof beforeEvidence?.currentDaa!=='string'||
     beforeEvidence.sourceDaa!==review.sourceDaa||beforeEvidence.targetDaa!==review.targetDaa))
   throw Error('Relative Sequence Lock KAS maturity could not be checked. No signature saved.');
  const allowedDestination=programmableKas&&programmableKasHasAllowedDestination(r.policy);
  const immediateRecovery=programmableKas&&r.policy===PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY;
  const covenantReview=dStablecoin?{...dStablecoinApprovalDetails(r,review,units),deadline:nativeDeadline}:programmableKas?{
   title:'Review Programmable KAS',
   message:programmableKasNetworkLabel(r.network)+' · '+(splitRelease&&r.stage==='release'
    ? programmableKasNames[r.policy]+' · '+releaseActions[review.releaseRole]
    : programmableKasOperation(r)),
   deadline:nativeDeadline,
   detail:[
    connectedOrigin(r.requestId)===r.origin?'Connected Token Depot website: '+r.origin:'Imported request from '+r.origin,
    (immediateRecovery||splitRelease?'Signing wallet: ':'From: ')+r.source,
    (escrow?'Buyer refund address: ':'Owner address: ')+review.ownerAddress,
    'Locked output address: '+review.lockedAddress,
    ...(allowedDestination?['Committed release destination: '+review.destinationAddress]:[]),
    ...(immediateRecovery?[
     'Recovery address: '+review.recoveryAddress,
     ...(r.stage==='lock'?['Either the owner or recovery wallet can release this KAS immediately.']:[
      'Release signer: '+(review.releaseRole==='owner'?'Owner wallet':'Recovery wallet'),
      'Release recipient: '+review.source,
     ]),
    ]:[]),
    ...(splitRelease?[
     escrow?'Seller release address: '+review.sellerAddress:'Recovery address: '+review.recoveryAddress,
     ...(r.stage==='lock'?[
      escrow?'The seller can release this KAS immediately.':'The owner can release this KAS immediately.',
     ]:[
      'Release signer: '+releaseRoles[review.releaseRole],
      'Release recipient: '+review.source,
     ]),
     ...(timedBranch?[
      (escrow?'Buyer refund':'Recovery release')+' requires a virtual DAA score above '+review.targetDaa+'.',
      'Current virtual DAA score: '+beforeEvidence.currentDaa,
      ...(r.stage==='lock'?['Requested delay: '+review.delayDaa+' DAA from '+review.startDaa]:[]),
     ]:[
      (escrow?'Buyer refund DAA target: ':'Recovery DAA target: ')+review.targetDaa,
      'This release has no waiting period.',
     ]),
    ]:[]),
    ...(timedKas?[
     'Release requires a virtual DAA score above '+review.targetDaa+'.',
     'Current virtual DAA score: '+beforeEvidence.currentDaa,
     ...(r.stage==='lock'?['Requested delay: '+review.delayDaa+' DAA from '+review.startDaa]:[]),
    ]:[]),
    ...(relativeKas?[
     'Required age: '+review.delayDaa+' DAA from the lock output’s block score.',
     ...(r.stage==='release'?[
      'Lock output DAA score: '+review.sourceDaa,
      'Release requires a virtual DAA score of at least '+review.targetDaa+'.',
      'Current virtual DAA score: '+beforeEvidence.currentDaa,
     ]:[]),
    ]:[]),
    ...(r.stage==='lock'?[
     'Amount to lock: '+units(review.amountSompi)+' KAS',
     (escrow?'Ordinary KAS change returned to buyer: ':allowedDestination||immediateRecovery||delayedRecovery?'Ordinary KAS change returned to owner: ':'Ordinary KAS change: ')+units(review.changeSompi)+' KAS',
     'Funding inputs: '+review.inputCount,
    ]:[
     'Protected source: '+review.sourceOutpoint,
     'Protected amount: '+units(review.amountSompi)+' KAS',
     (immediateRecovery||splitRelease?'Ordinary KAS sent to the signing wallet: ':allowedDestination?'Ordinary KAS sent to the committed destination: ':'Ordinary KAS returned to owner: ')+units(review.releaseSompi)+' KAS',
    ]),
    'Covenant ID: '+review.covenantId,
    'Network fee: '+units(review.feeSompi)+' KAS',
    'Transaction ID: '+review.transactionId,
    'Request: '+r.requestId,
    'Approve to sign this exact transaction on your Mac. The signed result is saved in Desktop Wallet. The website submits the signed transaction.',
   ].join('\n'),
  }:null;
  const approved=await confirm(covenantReview??{title:cancellation?'Review Open Swap cancellation':localBuy?'Review Open Swap purchase':'Review app request · local signing',message:`${r.network.toUpperCase()} · ${kcc20Deploy||kcc20Issue||kcc20Burn||kcc20Ownership?'KCC20 ':''}${review.cancellation?'CANCEL BURN · KEEP TOKEN':a.op.toUpperCase()+' · '+r.stage.toUpperCase()}`,deadline:nativeDeadline,detail:`${r.expiresAt<=now()?'Saved app reveal recovery: complete the existing commit. Inputs are rechecked; this approval does not create another commit.\n':''}${websiteBuy?'Connected Token Depot website: '+r.origin:localBuy||homeCancel?'Connected home DOS: '+r.origin:cancellation?'Created in OMA Desktop Wallet.':connectedOrigin(r.requestId)===r.origin?'Connected OMA website: '+r.origin:localMaker?'Created in OMA Desktop Wallet; website connection is not required.':'Imported request; source is not authenticated.\nClaimed site: '+r.origin}\nFrom: ${r.source}\n${a.to?'Recipient: '+a.to+'\n':''}${quantity}\nNetwork fee: ${units(review.feeSompi)} KAS${localBuy||cancellation||kcc20Deploy||kcc20Issue||kcc20Burn||kcc20Ownership?'':(r.profile===OFFER_PROFILE&&r.stage==='offer_authorize'||r.profile==='oma-krc20-direct-offer-v1'&&r.stage==='direct_authorize')?'\nPartial authorization only; the buyer funds the final sale transaction.':`\n${r.profile==='oma-krc20-direct-offer-v1'&&r.stage==='direct_buy'?"Maker's existing deposit (not a new buyer charge)":r.stage==='offer_commit'?'Listing deposit':'Commit deposit'}: ${units(r.depositSompi)} KAS\nChange / return: ${units(review.changeSompi)} KAS`}\nRequest: ${r.requestId}\nApprove to sign locally before the displayed review closes. ${homeCancel?'Desktop Wallet will save and submit this approved cancellation. Your DOS will verify the token return.':cancellation?'Desktop Wallet will save and submit the cancellation and verify the token return.':websiteBuy?'Desktop Wallet will save and submit this approved purchase and verify payment and token delivery.':localBuy?'Desktop Wallet will save and submit this approved purchase. Your DOS will verify payment and token delivery.':connectedOrigin(r.requestId)===r.origin?'The signed public result returns automatically to this website for submission.':localMaker?'Desktop Wallet saves and submits this offer after the three signing approvals.':'Export returns public signed bytes to the app; it does not broadcast.'} Signed transactions cannot be revoked by deleting this file.`});
  if(!approved)return {approved:false,requestHash};
  if((dStablecoin||programmableKas||kcc20Issue||kcc20Burn||kcc20Ownership)&&nativeDeadline<=now())throw Error('App approval timed out. No signature saved.');
  try{await inspect(row.request);}catch(error){
   const code=/^Public blockchain connection unavailable \((RPC_(?:TIMEOUT|RESOLVER|SOCKET|UNCLASSIFIED))\)/.exec(String(error?.message||''))?.[1];
   if(!code)throw error;
   throw Error(`Public blockchain connection unavailable (${code}) after approval. No signature saved.`);
  }
  await reviewProof('after');
  if((dStablecoin||programmableKas||kcc20Issue||kcc20Burn||kcc20Ownership)&&nativeDeadline<=now())throw Error('App approval timed out. No signature saved.');
  if(selected(row.request).id!==w.id)throw Error('Selected wallet changed.');
  if(programmableKas){
   checkCovenantReservations(w.id,row.request);
   const allowed=walletWhitelistGateForSend({active:{network:r.network,whitelist:state.whitelist(w.id)},to:programmableKasDestination(review),nowMs:now()});
   if(!allowed.ok)throw Error(allowed.error);
  }
  if(dStablecoin)checkCovenantReservations(w.id,row.request);
  approvals.set(r.requestId,{hash:requestHash,until:dStablecoin?Math.min(r.expiresAt,now()+60000):now()+60000});return {approved:true,requestHash};
 }
 async function save(result){const row=journal.get(result?.requestId);if(!row||row.status==='cancelled')throw Error('App result has no saved request.');const selectedWallet=selected(row.request);checkStandalone(selectedWallet.id);
  if(row.result){if(JSON.stringify(row.result)!==JSON.stringify(result))throw Error('App result changed after saving.');return summary(row);}
  const approval=approvals.get(result.requestId);if(!approval||approval.hash!==row.requestHash||approval.until<now())throw Error('App signing approval expired.');
  await verifyAppResult(k,row.request,result,{artifactBytes,now:now()});
  checkCovenantReservations(selectedWallet.id,row.request);
  journal.put({...row,status:'signed',result});approvals.delete(result.requestId);return summary(journal.get(result.requestId));
 }
 async function proveProgrammableKasConflict(id,winnerTransactionId){
  const row=journal.get(id);
  if(!isSignedProgrammableKasRelease(row)||row.status==='accepted'||row.status==='cancelled'||
     typeof winnerTransactionId!=='string'||!/^[0-9a-f]{64}$/.test(winnerTransactionId))
   throw Error('An exact saved Programmable KAS release is required for the competing-spend check.');
  selected(row.request);
  const proven=await verifyProgrammableKasCompetingRelease({k,request:row.request,result:row.result,winnerTransactionId,fetchImpl:recoveryFetch});
  if(proven!==true)throw Error('Competing spend is not yet independently verified. The signed release remains saved.');
  selected(row.request);
  return summary(journal.put({...row,status:'rejected'}));
 }
 function exactProgrammableKasArchive(row,requestId,requestHash,expected){
  return isSignedProgrammableKasArchivableLock(row)&&row.request.requestId===requestId&&row.result.requestId===requestId&&
   row.requestHash===requestHash&&row.result.requestHash===requestHash&&
   ['origin','source','network','publicKey'].every(field=>row.request[field]===expected[field]);
 }
 function hasProgrammableKasArchive(requestId,requestHash,expected){
  const row=journal.get(requestId);
  return archivedProgrammableKasLock(row)&&exactProgrammableKasArchive(row,requestId,requestHash,expected)&&
   selected(row.request).id===row.owner;
 }
 async function programmableKasArchiveEvidence(row){
  const unavailable=()=>Error('Programmable KAS archive could not be verified. The wallet still reserves the funding inputs.');
  let evidence,transactionId;
  try{
   const rpc=await rpcPool.get(row.request.network);
   evidence=await verifyProgrammableKasExpiredLockArchive({k,rpc,request:row.request,result:row.result,fetchImpl:recoveryFetch});
   transactionId=JSON.parse(row.result.transactions[0]).id;
  }catch{throw unavailable();}
  if(!evidence||Object.keys(evidence).sort().join(',')!=='currentDaa,status,targetDaa,transactionId'||
     evidence.status!=='expired-unsubmitted'||evidence.transactionId!==transactionId||
     evidence.targetDaa!==row.request.targetDaa||typeof evidence.currentDaa!=='string'||!/^(0|[1-9][0-9]*)$/.test(evidence.currentDaa)||
     BigInt(evidence.currentDaa)<BigInt(evidence.targetDaa))throw unavailable();
  return evidence;
 }
 // The paired website provides a separate archive authorization with exact
 // request and result binding. Independent network evidence is still required.
 async function proveProgrammableKasArchive(requestId,requestHash,expected,{required=true}={}){
  return exclusively(async()=>{
   const row=journal.get(requestId);
   if(!row&&!required)return null;
   if(!exactProgrammableKasArchive(row,requestId,requestHash,expected)||!['signed','unknown','archived'].includes(row.status)||
      selected(row.request).id!==row.owner)
    throw Error('Programmable KAS archive does not match the exact saved signed lock.');
   if(archivedProgrammableKasLock(row))return summary(row);
   await programmableKasArchiveEvidence(row);
   if(selected(row.request).id!==row.owner)throw Error('The selected archive wallet differs.');
   return summary(journal.put({...row,status:'archived'}));
  });
 }
 function localArchiveCandidate(row){
  return isSignedProgrammableKasArchivableLock(row)&&row.request.origin==='https://token-depot.com'&&['mainnet','testnet'].includes(row.request.network)&&
   ['signed','unknown'].includes(row.status)&&Number.isSafeInteger(row.request.expiresAt)&&
   now()-row.request.expiresAt>=programmableKasSubmissionCheckMs&&
   exactProgrammableKasArchive(row,row.request.requestId,row.requestHash,row.request);
 }
 function canArchiveExpiredLock(row){
  if(!localArchiveCandidate(row))return false;
  try{return selected(row.request).id===row.owner;}catch{return false;}
 }
 async function archiveExpiredLock(id){
  const candidate=(original=null)=>{
   const row=journal.get(id);
   // With no authenticated website disposition, wait until the site's signed
   // submission window has closed as well as proving the covenant DAA on-chain.
   if(!localArchiveCandidate(row)||row.request.requestId!==id||(original&&canonical(row)!==canonical(original)))
    throw Error('Only the exact saved signed lock can be archived after the website submission window closes.');
   if(selected(row.request).id!==row.owner)throw Error('The selected archive wallet differs.');
   return row;
  };
  const row=candidate();
  const evidence=await programmableKasArchiveEvidence(row);
  candidate(row);
  const approved=await confirm({title:'Review Programmable KAS',message:programmableKasNetworkLabel(row.request.network)+' · Archive expired lock',
   detail:`Owner address: ${row.request.ownerAddress}\nAmount: ${units(row.request.amountSompi)} KAS\nTransaction ID: ${evidence.transactionId}\nTarget DAA: ${evidence.targetDaa}\nCurrent DAA: ${evidence.currentDaa}\nRequest: ${id}\n\nArchiving releases the funding reservation in Desktop Wallet and keeps the signed record. Copies of the signed transaction can still be submitted while their inputs remain unspent.`});
  if(!approved)return summary(row);
  candidate(row);
  await programmableKasArchiveEvidence(row);
  return summary(journal.put({...candidate(row),status:'archived'}));
 }
 async function check(id){const row=journal.get(id);if(!row||!row.result&&row.request.profile!==KCC20_BURN_PROFILE)throw Error('App result has not been signed.');selected(row.request);
  if(row.request.profile===KCC20_BURN_PROFILE){
   const group=burnGroup(row.request,row.owner);if(!group.parent.result)throw Error('App result has not been signed.');
   for(const member of [group.parent,...group.children])if(member.result){
    await verifyAppResult(k,member.request,member.result,{artifactBytes,now:now()});
    const evidence=await (member.request.cancellation?reconcileKcc20Transfer:reconcileKcc20Burn)({k,network:member.request.network,text:member.result.transactions[0],fetchImpl:recoveryFetch});
    if(evidence.status==='accepted'||member.status==='accepted'){
     journal.put({...member,status:'accepted'});return summary(burnGroup(row.request,row.owner).accepted);
    }
   }
   // Checking an unsigned child must not change its state or discard its parent.
   if(row.result&&row.status!=='accepted')journal.put({...row,status:'unknown'});
   return summary(burnGroup(row.request,row.owner).current);
  }
  await verifyAppResult(k,row.request,row.result,{artifactBytes,now:now()});
  if(row.request.profile===PROGRAMMABLE_KAS_PROFILE){
   if(row.status==='accepted'||rejectedProgrammableKasRelease(row)||archivedProgrammableKasLock(row))return summary(row);
   let rpc;
   try{rpc=await rpcPool.get(row.request.network);}catch{/* Exact public history can still prove acceptance. */}
   const evidence=await reconcileProgrammableKas({k,rpc,request:row.request,result:row.result,fetchImpl:recoveryFetch});
   return summary(journal.put({...row,status:evidence.status==='accepted'?'accepted':'unknown'}));
  }
  if(row.request.profile===OFFER_PROFILE&&['offer_authorize','offer_buy','offer_cancel'].includes(row.request.stage)){const evidence=await checkOffer(k,row.request,row.result,{fetchImpl:recoveryFetch});return summary(journal.put({...row,status:evidence.state==='confirmed'?'accepted':'unknown'}));}
  if(row.request.profile==='oma-krc20-direct-offer-v1'){
   // A partial maker authorization is not a transaction submission. A consumed
   // deposit alone is not proof that the intended sale settled successfully.
   if(row.request.stage==='direct_authorize'){
    let proof=journal.settlement(id);const retainedProof=!!proof;
    if(!proof){
     // A wallet switch can leave the buyer result in this public journal before
     // the maker receives its completion. Reuse only one exact signed proof;
     // cached buyer status and a spent deposit are not settlement evidence.
     const matches=journal.list().filter(r=>r.status!=='cancelled'&&r.result&&r.request.profile===row.request.profile&&r.request.stage==='direct_buy'&&
      canonical(r.request.authorization?.request)===canonical(row.request)&&canonical(r.request.authorization?.result)===canonical(row.result));
     if(matches.length!==1)return summary(row);
     proof={request:matches[0].request,result:matches[0].result};
    }
    const evidence=await verifyDirectSettlement({k,authorization:row,proof,rpc:await rpcPool.get(row.request.network),fetchImpl:recoveryFetch});
    if(evidence.state==='confirmed'){
     if(!retainedProof)journal.putSettlement(id,proof);
     return summary(journal.put({...row,status:'accepted'}));
    }
    return retainedProof?summary(journal.put({...row,status:'unknown'})):summary(row);
   }
   if(row.request.stage==='direct_buy'){
    const evidence=await checkDirectPurchase({k,request:row.request,result:row.result,rpc:await rpcPool.get(row.request.network),fetchImpl:recoveryFetch});
    return summary(journal.put({...row,status:evidence.state==='confirmed'?'accepted':evidence.state==='rejected'?'rejected':'unknown'}));
   }
   const rpc=await rpcPool.get(row.request.network),evidence=[];
   for(const text of row.result.transactions)evidence.push(await reconcileTransaction({k,rpc,network:row.request.network,text,fetchImpl:recoveryFetch}));
   const status=evidence.every(e=>e.status==='accepted')?'accepted':evidence.every(e=>['accepted','pending'].includes(e.status))?'pending':'unknown';
   return summary(journal.put({...row,status}));
  }
  if(row.request.profile===KCC20_ISSUE_PROFILE){
   const evidence=await reconcileKcc20Issue({k,network:row.request.network,text:row.result.transactions[0],fetchImpl:recoveryFetch});
   return summary(journal.put({...row,status:evidence.status==='accepted'||row.status==='accepted'?'accepted':'unknown'}));
  }
  if(row.request.profile===D_STABLECOINS_PROFILE){
   if(['accepted','rejected'].includes(row.status))return summary(row);
   await verifyAppResult(k,row.request,row.result,{now:now()});
   const rpc=await rpcPool.get(row.request.network);
   if(row.request.stage==='swap-lock'){
    const listing=await checkDK1Lock(k,rpc,row.request,recoveryFetch);
    if(listing.status==='live')return summary(journal.put({...row,status:'accepted'}));
   }
   const signed=JSON.parse(row.result.transactions[0]);
   const evidence=await acceptedDStablecoinTransaction(rpc,signed,recoveryFetch);
   if(evidence)return markDStablecoinAccepted(row,evidence);
   if(row.request.stage==='mint-more'&&await hasAcceptedVaultExpansionConflict(k,rpc,signed,recoveryFetch))
    return summary(journal.put({...row,status:'rejected'}));
   if(!row.request.quote){
    if(isDStablecoinSwapStage(row.request.stage)&&await hasAcceptedDK1SwapConflict(k,rpc,row.request,recoveryFetch))
     return summary(journal.put({...row,status:'rejected'}));
    if(row.request.origin===D_STABLECOINS_WALLET_ORIGIN)return summary(row);
    return summary(journal.put({...row,status:'unknown'}));
   }
   const review=await inspectAppRequest(k,row.request,{allowExpired:true,now:now()});
   const {expired}=await requireDStablecoinInputs(k,rpc,row.request,review,{acceptExpired:true});
   return summary(journal.put({...row,status:expired?'rejected':'unknown'}));
  }
  if(row.request.profile===KCC20_OWNERSHIP_PROFILE){
   const evidence=await reconcileKcc20Transfer({k,network:row.request.network,text:row.result.transactions[0],fetchImpl:recoveryFetch});
   return summary(journal.put({...row,status:evidence.status==='accepted'||row.status==='accepted'?'accepted':row.status==='signed'?'signed':'unknown'}));
  }
  if(row.request.profile===KCC20_DEPLOY_PROFILE){
   const evidence=await reconcileKcc20Deploy({k,network:row.request.network,text:row.result.transactions[0],fetchImpl:recoveryFetch});
   return summary(journal.put({...row,status:evidence.status==='accepted'||row.status==='accepted'?'accepted':'unknown'}));
  }
  const rpc=await rpcPool.get(row.request.network),evidence=await reconcileTransaction({k,rpc,network:row.request.network,text:row.result.transactions[0],fetchImpl:recoveryFetch});
  const status=['accepted','pending'].includes(evidence.status)?evidence.status:'unknown';return summary(journal.put({...row,status}));
 }
 function savedDKD1Vaults(key){
  try{
   const saved=vaultSummaryStore?.read()[key];
   if(!saved||!Number.isSafeInteger(saved.verifiedAt)||saved.verifiedAt<=0||!Array.isArray(saved.vaults))
    return {vaults:[]};
   const unitsPattern=/^[0-9]{1,20}$/;
   const vaults=saved.vaults.map(({vaultId,debtRaw,reserveSompi})=>{
    if(typeof vaultId!=='string'||!hashPattern.test(vaultId)||typeof debtRaw!=='string'||!unitsPattern.test(debtRaw)||
       typeof reserveSompi!=='string'||!unitsPattern.test(reserveSompi))throw Error('Invalid saved vault summary.');
    return {vaultId,debtRaw,reserveSompi,symbol:'DKD1',decimals:DKD1_TESTNET_FAMILY.decimals};
   });
   return {vaults,verifiedAt:saved.verifiedAt};
  }catch{return {vaults:[]};}
 }
 async function walletVaults(query){
  const {network,id}=query;
  if(registry.list(network).activeId!==id)throw Error('Select the active wallet.');
  const identity=publicIdentity(query);
  if(query.op==='wallet-vaults-dkd1'||query.op==='wallet-vaults-preview'){
   if(network!=='testnet'||!redeemPilot)return {vaults:[]};
   const key=createHash('sha256').update('dkd1-vault-summary\n'+id+'\n'+identity.address).digest('hex');
   if(query.op==='wallet-vaults-preview')return savedDKD1Vaults(key);
   const vaults=await redeemPilot.ownedDKD1Vaults(identity.address);
   if(vaultSummaryStore){
    try{
     const summaries=vaultSummaryStore.read();
     if(vaults.length){
      summaries[key]={verifiedAt:now(),vaults:vaults.map(({vaultId,debtRaw,reserveSompi})=>({vaultId,debtRaw,reserveSompi}))};
      vaultSummaryStore.write(summaries);
     }else if(Object.hasOwn(summaries,key)){
      delete summaries[key];
      vaultSummaryStore.write(summaries);
     }
    }catch{/* The live verified result is usable even when preview storage is unavailable. */}
   }
   return {vaults};
  }
  const locks=journal.list().filter(({owner,request,result,status})=>owner===id&&result&&
   request.profile===PROGRAMMABLE_KAS_PROFILE&&request.stage==='lock'&&request.network===network&&
   request.source===identity.address&&request.publicKey===identity.publicKey&&['signed','pending','unknown','accepted'].includes(status));
  const [stable,kas]=await Promise.allSettled([
   network==='testnet'&&redeemPilot ? redeemPilot.ownedVaults(identity.address) : null,
   readLiveProgrammableKasLocks({k,network,rows:locks,getRpc:()=>rpcPool.get(network)}),
  ]);
  const vaults=stable.value?.rows??[],errors=[];
  if(stable.status==='rejected'||stable.value?.incomplete)errors.push(vaults.length
   ? 'Showing verified D-Stablecoin vaults. The full list is temporarily unavailable.'
   : 'Some D-Stablecoin vaults could not be verified.');
  if(kas.status==='rejected'||kas.value?.incomplete)errors.push('Some saved KAS locks could not be verified.');
  return {vaults,locks:(kas.value?.rows??[]).map(row=>({
   ...row,name:programmableKasNames[row.policy],
  })),errors};
 }
 async function exclusively(fn){if(busy)throw Error('An app request is already being checked.');busy=true;try{return await fn();}finally{busy=false;}}
 async function execute(q){
  const transferFields=['op','network','id','token','to','amount'];
  const makerFields=['op','network','id','token','amount','price','ttl'];
  const lockFields=['op','network','id','requestId'];
  const dk1LockFields=Object.hasOwn(q||{},'quantity')?[...makerFields,'quantity']:
   Object.hasOwn(q||{},'previousLock')?[...makerFields,'previousLock']:makerFields;
  const fields={'dk1-swap-estimate':makerFields,'dk1-swap-lock':dk1LockFields,'dk1-swap-refund':lockFields,
   'dk1-swap-lock-status':lockFields,'dk1-swap-list':['op','network','id'],'wallet-transfer-estimate':transferFields,'wallet-transfer-begin':Object.hasOwn(q||{},'comparePriority')?[...transferFields,'comparePriority']:transferFields,
   'wallet-vaults':['op','network','id'],'wallet-vaults-dkd1':['op','network','id'],'wallet-vaults-preview':['op','network','id'],
   'wallet-redeem-list':['op','network','id'],'wallet-redeem-begin':['op','network','id','familyId','vaultId','amountRaw'],
   'wallet-vault-action':['op','network','id','familyId','vaultId','stage','reserveSompi'],
   'wallet-family-deploy-status':['op','network','id'],'wallet-family-deploy-begin':['op','network','id','name','ticker','capRaw'],
   'wallet-family-deploy-export':['op','network','id'],
   'wallet-transfer-max':['op','network','id','token'],'wallet-transfer-submit':['op','id'],list:['op'],load:['op','text'],input:['op','id'],review:Object.hasOwn(q||{},'deadline')?['op','request','requestHash','deadline']:['op','request','requestHash'],save:['op','result'],export:['op','id'],check:['op','id'],'prove-programmable-kas-conflict':['op','id','winnerTransactionId'],'archive-expired-lock':['op','id'],cancel:['op','id'],settlement:['op','id','proof'],identity:['op','network','id']};
  if(!q||!Object.hasOwn(fields,q.op))throw Error('Unsupported app request action.');exact(q,fields[q.op]);
  if(q.op==='dk1-swap-list')return {rows:await dk1SwapRows(q)};
  if(['wallet-vaults','wallet-vaults-dkd1','wallet-vaults-preview'].includes(q.op))return walletVaults(q);
  return exclusively(async()=>{
  if(q.op==='list')return {requests:journal.list().map(summary)};
  if(q.op==='dk1-swap-estimate'||q.op==='dk1-swap-lock'){
   const {request,review,batchHolders}=await dk1Maker(q);
   if(q.op==='dk1-swap-estimate')return {feeSompi:review.feeSompi,refundFeeSompi:review.refundFeeSompi,
    tokenChangeRaw:review.tokenChangeRaw,authorityCarrierSompi:request.terms.plan.sale.authorityCarrierSompi};
   const saved=await load(JSON.stringify(request),{localTransfer:true});
   if(batchHolders)dk1MakerBatches.set(q.id,{requestId:saved.id,holders:batchHolders});
   else dk1MakerBatches.delete(q.id);
   return {request:saved};
  }
  if(q.op==='dk1-swap-refund')return {request:await dk1Refund(q)};
  if(q.op==='dk1-swap-lock-status'){
   const {row}=dk1LockRow(q);
   if(!row.result||!['signed','pending','unknown','accepted'].includes(row.status))
    throw Error('Select a signed D-Stablecoin lock.');
   const listing=await checkDK1Lock(k,await rpcPool.get(q.network),row.request,recoveryFetch);
   if(listing.status==='live'&&row.status!=='accepted'){
    await verifyAppResult(k,row.request,row.result,{now:now()});
    dk1LockRow(q);
    journal.put({...row,status:'accepted'});
    return {...listing,lockStatus:'accepted'};
   }
   return listing;
  }
  if(['wallet-family-deploy-status','wallet-family-deploy-begin','wallet-family-deploy-export'].includes(q.op)){
   if(!redeemDeployment||q.network!=='testnet')throw Error('Select the configured Testnet-10 deployment build.');
   const identity=publicIdentity(q),accepted=redeemDeployment.status(),saved=savedRedeemDeployment();
   if(q.op==='wallet-family-deploy-status')return {deployment:{...accepted,
    saved:saved?.owner===q.id?summary(saved):null,waitingOnOtherWallet:Boolean(saved&&saved.owner!==q.id)}};
   if(q.op==='wallet-family-deploy-export'){
    if(!accepted.family)throw Error('Confirm the new family before exporting its receipt.');
    return {exported:await exportFile('OMA-Redeem-Family.json',JSON.stringify(accepted.family,null,2))};
   }
   throw Error('Start v6 deployment on Token Depot and approve it in OMA Desktop.');
  }
  if(['wallet-redeem-list','wallet-redeem-begin','wallet-vault-action'].includes(q.op)){
   if(!redeemPilot||q.network!=='testnet')throw Error('Select the configured Testnet-10 Redeem pilot.');
   const identity=publicIdentity(q);
   if(q.op==='wallet-redeem-list')return {redeem:await redeemPilot.list(identity.address)};
   checkStandalone(q.id);assertCanSpend(q.id);
   const terms={familyId:q.familyId,vaultId:q.vaultId,chooseFee};
   const request=q.op==='wallet-vault-action'
    ? await redeemPilot.buildVaultAction(identity,{...terms,stage:q.stage,reserveSompi:q.reserveSompi})
    : await redeemPilot.build(identity,{...terms,amountRaw:q.amountRaw});
   const selectedIdentity=publicIdentity(q);
   if(selectedIdentity.address!==identity.address||selectedIdentity.publicKey!==identity.publicKey)throw Error('Selected wallet changed.');
   return {request:await load(JSON.stringify(request),{localTransfer:true})};
  }
  if(q.op==='wallet-transfer-max')return {amountRaw:(await walletTransferSources(q)).holders[0].state.amount};
  if(q.op==='wallet-transfer-estimate')return {feeSompi:(await buildWalletTransfer(q)).feeSompi};
  if(q.op==='wallet-transfer-begin'){
   if(Object.hasOwn(q,'comparePriority')&&typeof q.comparePriority!=='boolean')throw Error('Invalid fee selection.');
   const {request}=await buildWalletTransfer(q);
   return {request:await load(JSON.stringify(request),{localTransfer:true})};
  }
  if(q.op==='wallet-transfer-submit')return {request:await submitWalletTransfer(q.id)};
  if(q.op==='load')return {request:await load(q.text)};
  if(q.op==='input')return {input:input(q.id)};
  if(q.op==='review')return {result:await review(q.request,q.requestHash,q.deadline??null)};
  if(q.op==='save')return {request:await save(q.result)};
  if(q.op==='check')return {request:await check(q.id)};
  if(q.op==='prove-programmable-kas-conflict')return {request:await proveProgrammableKasConflict(q.id,q.winnerTransactionId)};
  if(q.op==='archive-expired-lock')return {request:await archiveExpiredLock(q.id)};
  if(q.op==='settlement'){
   const row=journal.get(q.id);if(!row?.result)throw Error('Saved Direct authorization required.');selected(row.request);
   const confirmation=await verifyDirectSettlement({k,authorization:row,proof:q.proof,rpc:await rpcPool.get(row.request.network),fetchImpl:recoveryFetch});
   if(confirmation.state==='confirmed'){journal.putSettlement(q.id,q.proof);journal.put({...row,status:'accepted'});}
   return {request:summary(journal.get(q.id)),confirmation};
  }
  if(q.op==='identity'){const v=state.vault(q.id);if(!v||selected({network:q.network,source:v.address,publicKey:v.publicKey}).id!==q.id)throw Error('Select an imported wallet first.');return {exported:await exportFile('OMA-public-wallet.json',JSON.stringify({kind:'oma-public-wallet',version:1,network:v.network,address:v.address,publicKey:v.publicKey},null,2))};}
  const row=journal.get(q.id);if(!row)throw Error('App request is unavailable.');selected(row.request);
  if(q.op==='cancel'){if(row.result)throw Error('A signed app transaction cannot be cancelled. Check its network status.');approvals.delete(q.id);journal.put({...row,status:'cancelled'});return {request:summary({...row,status:'cancelled'})};}
  if(q.op==='export'){if(!row.result)throw Error('App result is not signed.');return {exported:await exportFile('OMA-signed-'+row.request.requestId+'.json',JSON.stringify(row.result,null,2))};}
 });}
 function savedResult(id,expected=null){const row=journal.get(id);
  if(!row?.result||row.status==='cancelled'||archivedProgrammableKasLock(row)||expected&&['source','network','publicKey'].some(field=>row.request[field]!==expected[field]))return null;
  selected(row.request);return structuredClone(row.result);
 }
 function publicIdentity({network,id}){const v=state.vault(id);if(!v||v.network!==network||selected({network,source:v.address,publicKey:v.publicKey}).id!==id)throw Error('Select an imported wallet first.');return {kind:'oma-public-wallet',version:1,network:v.network,address:v.address,publicKey:v.publicKey};}
 return Object.freeze({execute,beginDK1Buy,dk1PublishPacket,assertCanSpend,kasSpendReservations,savedResult,publicIdentity,hasProgrammableKasArchive,proveProgrammableKasArchive,loadAfterExpiredCovenant});
}
