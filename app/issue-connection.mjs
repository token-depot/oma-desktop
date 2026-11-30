import { expansionArtifact } from "./d-stablecoins-expansion-artifact.mjs";
import { demoArtifact } from './d-stablecoins-demo-artifact.mjs';
import {fallbackArtifactSha256,feedArtifactSha256,krakenArtifactSha256,precisionArtifactSha256} from './d-stablecoins-program.mjs';
import {redeemArtifact} from './d-stablecoins-redeem-artifact.mjs';
import {D_STABLECOINS_PROFILE,stages as dStablecoinStages} from './d-stablecoins-request.mjs';
import {DIRECT_PROFILE} from './direct-offer-request.mjs';
import {OFFER_PROFILE,OFFER_STAGES} from './offer-request.mjs';
import {KCC20_DEPLOY_PROFILE} from './kcc20-deploy-request.mjs';
import {KCC20_ISSUE_PROFILE} from './kcc20-issue-request.mjs';
import {KCC20_BURN_PROFILE,kcc20BurnRecoveryDetails} from './kcc20-burn-request.mjs';
import {KCC20_OWNERSHIP_PROFILE} from './kcc20-ownership-request.mjs';
import {PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK,PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION,
 PROGRAMMABLE_KAS_ALLOWED_DESTINATION,PROGRAMMABLE_KAS_ESCROW_REFUND,PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY,
 PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY,PROGRAMMABLE_KAS_PROFILE,PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK} from './programmable-kas-request.mjs';
import {canonical} from './transaction-review.mjs';
// Main-process transport only. Keys, unlock secrets and browser cookies never enter this module.
import {randomBytes,createHash} from 'node:crypto';
import {digest} from './transaction-review.mjs';
import {boundedJSON} from './issue-confirmation.mjs';
export function parseIssueLink(url){
 if(typeof url!=='string'||!/^oma-issue:\/\/(?:handoff|pair)\/[A-Za-z0-9_-]{43}$/.test(url))throw Error('Invalid OMA Issue launch link.');
 return url.slice(url.startsWith('oma-issue://pair/')?'oma-issue://pair/'.length:'oma-issue://handoff/'.length);
}
const programmableKasProtocols=[
 [PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK,'absoluteTimeLockProtocol','absoluteTimeLock','Absolute Time Lock KAS'],
 [PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK,'relativeSequenceLockProtocol','relativeSequenceLock','Relative Sequence Lock KAS'],
 [PROGRAMMABLE_KAS_ALLOWED_DESTINATION,'allowedDestinationProtocol','allowedDestination','Allowed Destination KAS'],
 [PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION,'timeLockAllowedDestinationProtocol','timeLockAllowedDestination','Time Lock + Allowed Destination KAS'],
 [PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY,'immediateRecoveryProtocol','immediateRecovery','Immediate Recovery KAS'],
 [PROGRAMMABLE_KAS_ESCROW_REFUND,'escrowRefundProtocol','escrowRefund','Escrow / Refund KAS'],
 [PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY,'ownerReleaseDelayedRecoveryProtocol','ownerReleaseDelayedRecovery','Owner Release + Delayed Recovery KAS'],
];
const programmableKasMainnetProtocol='programmableKasMainnetProtocol';
const programmableKasProtocolKeys=['programmableKasProtocol',...programmableKasProtocols.map(([,field])=>field),'expiredLockArchiveProtocol',programmableKasMainnetProtocol];
const supportedProgrammableKasNetwork=(network,capabilities)=>network==='testnet'||network==='mainnet'&&capabilities?.mainnet===true;
const archivedLockMessage='The lock window closed before submission. The signed record is retained.';
const pairedBrowser=id=>['com.apple.Safari','com.google.Chrome'].includes(id)?id:null;
const token=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{43}$/.test(id);
const transactionKey=id=>typeof id==='string'&&/^[0-9a-f]{64}$/.test(id);
const requestKey=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
export function createIssueConnection({origin,appSigning,confirm,notify=()=>{},fetchImpl=globalThis.fetch,now=()=>Date.now(),interval=3000,heartbeatInterval=5000,automaticEnabled=true,saveAutomatic=()=>{},store=null,walletState=()=>({identity:null,readiness:'locked'}),connectionKey=null,privateOpenOffers=()=>[],appearanceChanged=null,allowPairIdentity=()=>true,allowRequest=()=>true,returnToBrowser=null}){
 const u=new URL(origin);if(u.origin!==origin||u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','127.0.0.2','localhost'].includes(u.hostname)))throw Error('Invalid OMA origin.');
 if(typeof automaticEnabled!=='boolean')throw Error('Invalid automatic handoff setting.');
 let automatic=automaticEnabled,pendingLink=null,pendingCandidate=null,linkEpoch=0;
 const deferredLinks=new Map();
 const pausedMessage='Automatic app handoff is off. Use the manual file fallback or enable automatic requests in this wallet.';
 const storeKey=createHash('sha256').update(connectionKey===null?origin:origin+'\n'+connectionKey).digest('hex');
 let connection=null,timer=null,heartbeatTimer=null,heartbeatBusy=false,busy=false,opening=false,trusted=false,publicState={connected:false,automaticEnabled:automatic,message:automatic?'Automatic app connection is idle.':pausedMessage};
 function persistPair(c){if(!store)return;const records=store.read();if(c)records[storeKey]={ticket:c.ticket,client:c.client,expiresAt:c.expiresAt,origin,...(c.identity?{identity:c.identity}:{})};else delete records[storeKey];store.write(records);}
 if(automatic&&store){try{const c=store.read()[storeKey],keys=Object.keys(c||{}).sort().join(',');if(c&&['client,expiresAt,origin,ticket','client,expiresAt,identity,origin,ticket'].includes(keys)&&c.origin===origin&&/^[A-Za-z0-9_-]{43}$/.test(c.ticket)&&/^[A-Za-z0-9_-]{43}$/.test(c.client)&&Number.isSafeInteger(c.expiresAt)&&c.expiresAt>now()&&(!c.identity||c.identity.kind==='oma-public-wallet'&&c.identity.version===1&&['mainnet','testnet'].includes(c.identity.network)&&typeof c.identity.address==='string'&&/^(02|03)[0-9a-f]{64}$/.test(c.identity.publicKey)))connection={...c,pair:true};}catch{}}
 const emit=patch=>{publicState={...publicState,...patch,walletAddress:connection?.identity?.address||null,walletNetwork:connection?.identity?.network||null};notify(structuredClone(publicState));};
 async function post(c,op,result,progress){
  const kind=c.pair?{claim:'pair_claim',poll:'pair_poll',heartbeat:'pair_heartbeat',appearance:'pair_appearance',result:'pair_result',progress:'pair_progress',ack:'pair_ack',maker:'pair_maker',nav:'pair_nav',publish:'pair_publish',privateOpenOffers:'pair_final_maker_history',finalOpenResult:'pair_final_open_result',finalRefundResult:'pair_final_refund_result',disconnect:'pair_disconnect'}[op]:op;
  const body={op:kind,ticket:c.ticket,client:c.client,...(result?{result}:{}),...(progress||{}),...(c.pair&&['poll','heartbeat'].includes(op)?walletState(c.identity||null):{})};
  const negotiate=c.pair&&origin==='https://token-depot.com'&&['poll','heartbeat'].includes(op);
  const sentProtocols=negotiate&&c.programmableKasProtocol===1
   ? programmableKasProtocolKeys.filter(field=>c[field]===1&&
     (field!==programmableKasMainnetProtocol||c.identity?.network==='mainnet')) : [];
  const familyProtocol='dStablecoinFamilyProtocol', vaultMintProtocol='dStablecoinVaultMintProtocol';
  const namedFamilyProtocol='dStablecoinNamedFamilyProtocol';
  const approvalProtocol='dStablecoinApprovalSubmitProtocol';
  const precisionProtocol='dStablecoinPrecisionProtocol';
  const mainnetFallbackProtocol='dStablecoinMainnetFallbackProtocol';
  const krakenQuoteProtocol='dStablecoinKrakenQuoteProtocol';
  const familyFeedProtocol='dStablecoinFamilyFeedProtocol';
  const usdOracleProtocol='dStablecoinUsdOracleProtocol', vaultFundingProtocol='dStablecoinVaultFundingProtocol';
  const krakenDemoProtocol='dStablecoinKrakenDemoProtocol';
  const expansionProtocol='dStablecoinVaultExpansionProtocol';
  const redeemProtocol='dStablecoinRedeemProtocol', redeemPrecisionProtocol='dStablecoinRedeemPrecisionProtocol';
  if(negotiate&&c.identity?.network==='testnet'&&c[familyProtocol]===1){
   sentProtocols.push(familyProtocol);
   if(c[vaultMintProtocol]===1)sentProtocols.push(vaultMintProtocol);
   if(c[namedFamilyProtocol]===1)sentProtocols.push(namedFamilyProtocol);
   if(c[approvalProtocol]===1)sentProtocols.push(approvalProtocol);
   if(c[precisionProtocol]===1)sentProtocols.push(precisionProtocol);
   if(c[mainnetFallbackProtocol]===1)sentProtocols.push(mainnetFallbackProtocol);
   if(c[krakenQuoteProtocol]===1)sentProtocols.push(krakenQuoteProtocol);
   if(c[familyFeedProtocol]===1)sentProtocols.push(familyFeedProtocol);
   if(c[usdOracleProtocol]===1)sentProtocols.push(usdOracleProtocol);
   if(c[usdOracleProtocol]===1&&c[vaultFundingProtocol]===1)sentProtocols.push(vaultFundingProtocol);
   if(redeemArtifact&&c[vaultFundingProtocol]===1&&c[redeemProtocol]===1){
    sentProtocols.push(redeemProtocol);
    if(c[redeemPrecisionProtocol]===1)sentProtocols.push(redeemPrecisionProtocol);
   }
   if(c[vaultFundingProtocol]===1&&c[krakenDemoProtocol]===1){
    sentProtocols.push(krakenDemoProtocol);
    if(c[expansionProtocol]===1)sentProtocols.push(expansionProtocol);
   }
  }
  const signal=AbortSignal.timeout(op==='heartbeat'?4000:12000);
  const send=()=>{
   if(c.disconnected&&op!=='disconnect')throw Error('App connection closed.');
   return fetchImpl(origin+'/desktop-issue-relay',{
    method:'POST',credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},
    body:JSON.stringify({...body,...Object.fromEntries(sentProtocols.map(field=>[field,1]))}),signal,
   });
  };
  let response=await send();
  // Presence may be retried with an older set of supported fields after rollback.
  while(sentProtocols.length&&response.status===403){
   const field=sentProtocols.pop();
   c[field]=null;
   if(field==='programmableKasProtocol')for(const optional of programmableKasProtocolKeys.slice(1))c[optional]=null;
   await response.body?.cancel().catch(()=>{});
   response=await send();
  }
  if(appearanceChanged&&c.pair&&response.status===403&&['poll','heartbeat','appearance'].includes(op)){
   const error=Error('App connection unavailable.');error.pairDenied=true;throw error;
  }
  const data=await boundedJSON(response,op==='appearance'?4096:1024*1024);
  if(data.ok!==true)throw Error('App connection unavailable.');
  if(!negotiate)return data;
  c[familyProtocol]=data[familyProtocol]===1?1:null;
  c[vaultMintProtocol]=c[familyProtocol]===1&&data[vaultMintProtocol]===1?1:null;
  c[namedFamilyProtocol]=c[familyProtocol]===1&&data[namedFamilyProtocol]===1?1:null;
  c[approvalProtocol]=c[familyProtocol]===1&&data[approvalProtocol]===1?1:null;
  c[precisionProtocol]=c[approvalProtocol]===1&&data[precisionProtocol]===1?1:null;
  c[mainnetFallbackProtocol]=c[precisionProtocol]===1&&data[mainnetFallbackProtocol]===1?1:null;
  c[krakenQuoteProtocol]=c[mainnetFallbackProtocol]===1&&data[krakenQuoteProtocol]===1?1:null;
  c[familyFeedProtocol]=c[krakenQuoteProtocol]===1&&data[familyFeedProtocol]===1?1:null;
  c[usdOracleProtocol]=c[familyFeedProtocol]===1&&data[usdOracleProtocol]===1?1:null;
  c[vaultFundingProtocol]=c[usdOracleProtocol]===1&&data[vaultFundingProtocol]===1?1:null;
  c[krakenDemoProtocol]=c[vaultFundingProtocol]===1&&data[krakenDemoProtocol]===1?1:null;
  c[expansionProtocol]=c[krakenDemoProtocol]===1&&data[expansionProtocol]===1?1:null;
  c[redeemProtocol]=redeemArtifact&&c[vaultFundingProtocol]===1&&data[redeemProtocol]===1?1:null;
  c[redeemPrecisionProtocol]=c[redeemProtocol]===1&&data[redeemPrecisionProtocol]===1?1:null;
  c.programmableKasProtocol=data.programmableKasProtocol===1?1:null;
  c[programmableKasMainnetProtocol]=c.programmableKasProtocol===1&&data[programmableKasMainnetProtocol]===1?1:null;
  const programmableKasCapabilities={
   dStablecoinVaultMint:op==='poll'&&sentProtocols.includes(vaultMintProtocol)&&c[vaultMintProtocol]===1,
   dStablecoinNamedFamily:op==='poll'&&sentProtocols.includes(namedFamilyProtocol)&&c[namedFamilyProtocol]===1,
   dStablecoinApproval:op==='poll'&&sentProtocols.includes(approvalProtocol)&&c[approvalProtocol]===1,
   dStablecoinPrecision:op==='poll'&&sentProtocols.includes(precisionProtocol)&&c[precisionProtocol]===1,
   dStablecoinMainnetFallback:op==='poll'&&sentProtocols.includes(mainnetFallbackProtocol)&&c[mainnetFallbackProtocol]===1,
   dStablecoinKrakenQuote:op==='poll'&&sentProtocols.includes(krakenQuoteProtocol)&&c[krakenQuoteProtocol]===1,
   dStablecoinFamilyFeed:op==='poll'&&sentProtocols.includes(familyFeedProtocol)&&c[familyFeedProtocol]===1,
   dStablecoinUsdOracle:op==='poll'&&sentProtocols.includes(usdOracleProtocol)&&c[usdOracleProtocol]===1,
   dStablecoinVaultFunding:op==='poll'&&sentProtocols.includes(vaultFundingProtocol)&&c[vaultFundingProtocol]===1,
   dStablecoinKrakenDemo:op==='poll'&&sentProtocols.includes(krakenDemoProtocol)&&c[krakenDemoProtocol]===1,
   dStablecoinVaultExpansion:op==='poll'&&sentProtocols.includes(expansionProtocol)&&c[expansionProtocol]===1,
   dStablecoinRedeem:op==='poll'&&sentProtocols.includes(redeemProtocol)&&c[redeemProtocol]===1,
   dStablecoinRedeemPrecision:op==='poll'&&sentProtocols.includes(redeemPrecisionProtocol)&&c[redeemPrecisionProtocol]===1,
   dStablecoinFamily:op==='poll'&&sentProtocols.includes(familyProtocol)&&c[familyProtocol]===1,
   mainnet:op==='poll'&&sentProtocols.includes(programmableKasMainnetProtocol)&&c[programmableKasMainnetProtocol]===1
  };
  for(const [,field,capability] of programmableKasProtocols){
   c[field]=c.programmableKasProtocol===1&&data[field]===1?1:null;
   // The delivering poll itself must have echoed this policy's capability.
   programmableKasCapabilities[capability]=op==='poll'&&sentProtocols.includes(field)&&c[field]===1;
  }
  c.expiredLockArchiveProtocol=c.ownerReleaseDelayedRecoveryProtocol===1&&data.expiredLockArchiveProtocol===1?1:null;
  programmableKasCapabilities.expiredLockArchive=programmableKasCapabilities.ownerReleaseDelayedRecovery&&
   sentProtocols.includes('expiredLockArchiveProtocol')&&c.expiredLockArchiveProtocol===1;
  return {...data,programmableKasCapabilities};
 }
 async function reportProgress(c,data,state){
  if(!automatic||connection!==c||data.progressSupported!==true)return false;
  const progress={requestId:data.request.requestId,requestHash:data.requestHash,state},key=JSON.stringify(progress);
  if(c.progressKey===key&&now()-(c.progressAt||0)<15000)return true;
  // Feedback is optional and never gates signing or changes its evidence. Keep
  // failed reports retryable while preserving the original local intake error.
  try{await post(c,'progress',null,progress);c.progressKey=key;c.progressAt=now();return true;}catch{return false;}
 }
 function scope(c,r,capabilities={}){
  if(r?.profile===D_STABLECOINS_PROFILE){
   const supported=r.submitOnApproval===true
    ?capabilities.dStablecoinApproval&&dStablecoinStages.includes(r.stage)
    :r.stage==='create-family'&&capabilities.dStablecoinFamily&&(!r.terms?.metadata||capabilities.dStablecoinNamedFamily)||
     r.stage==='open-vault'&&capabilities.dStablecoinVaultMint;
   if(!c.pair||!supported||origin!=='https://token-depot.com'||r.origin!==origin||
      (r.artifactSha256===precisionArtifactSha256&&!capabilities.dStablecoinPrecision)||
      (r.artifactSha256===fallbackArtifactSha256&&!capabilities.dStablecoinMainnetFallback)||
      (r.artifactSha256===krakenArtifactSha256&&!capabilities.dStablecoinKrakenQuote)||
      (r.artifactSha256===feedArtifactSha256&&!capabilities.dStablecoinFamilyFeed)||
      (r.artifactSha256===demoArtifact.sha256&&!capabilities.dStablecoinKrakenDemo)||
      (r.artifactSha256===expansionArtifact.sha256&&!capabilities.dStablecoinVaultExpansion)||
      ((r.artifactSha256===redeemArtifact?.sha256||r.quote?.schema===4)&&!capabilities.dStablecoinRedeem)||
      (r.stage==='create-family'&&r.artifactSha256===redeemArtifact?.sha256&&
       r.terms?.metadata?.decimals!==6&&!capabilities.dStablecoinRedeemPrecision)||
      (r.stage==='add-collateral'&&!capabilities.dStablecoinVaultFunding)||
      (r.quote?.schema===2&&(!capabilities.dStablecoinUsdOracle||
       !(r.stage==='redeem'||r.stage==='open-vault'&&capabilities.dStablecoinVaultFunding)))||
      (r.quote?.schema===3&&(!capabilities.dStablecoinVaultFunding||!['redeem','open-vault'].includes(r.stage)))||
      r.network!=='testnet'||c.identity?.network!==r.network||
      c.identity.address!==r.source||c.identity.publicKey!==r.publicKey||
      !Array.isArray(r.transactions)||r.transactions.length!==1)
    throw Error('D-Stablecoin connection scope rejected.');
   const expected={profile:r.profile,operationId:r.operationId,requestId:r.requestId,source:r.source,
    publicKey:r.publicKey,network:r.network,stage:r.stage,request:canonical(r)};
   if(c.scope&&canonical(c.scope)!==canonical(expected))throw Error('App connection changed its action or wallet.');
   c.scope??=expected;
   c.phases??={};c.phases[r.stage]=r.requestId;
   return;
  }

  if(r?.profile===PROGRAMMABLE_KAS_PROFILE){
   if(!c.pair||c.programmableKasProtocol!==1||r.origin!==origin||origin!=='https://token-depot.com'||
      !['mainnet','testnet'].includes(r.network)||c.identity?.network!==r.network||c.identity?.address!==r.source||
      c.identity?.publicKey!==r.publicKey||!['lock','release'].includes(r.stage)||!Array.isArray(r.transactions)||r.transactions.length!==1)
    throw Error('Programmable KAS connection scope rejected.');
   if(!supportedProgrammableKasNetwork(r.network,capabilities))throw Error('Mainnet Covenant Tools requires a fresh supported website pairing.');
   const policy=programmableKasProtocols.find(([name])=>name===r.policy);
   if(policy&&capabilities[policy[2]]!==true)
    throw Error(policy[3]+' requires a fresh supported website pairing.');
   const expected={profile:r.profile,operationId:r.operationId,requestId:r.requestId,source:r.source,
    publicKey:r.publicKey,network:r.network,stage:r.stage,request:canonical(r)};
   if(c.scope&&canonical(c.scope)!==canonical(expected))throw Error('App connection changed its action or wallet.');
   c.scope??=expected;
   c.phases??={};c.phases[r.stage]=r.requestId;
   return;
  }
  const issue=r?.profile===KCC20_ISSUE_PROFILE,deploy=r?.profile===KCC20_DEPLOY_PROFILE;
  const burn=!issue&&!deploy&&r?.profile===KCC20_BURN_PROFILE,ownership=r?.profile===KCC20_OWNERSHIP_PROFILE,kcc20=issue||deploy||burn||ownership;
  if(!r||r.origin!==origin||!(kcc20||[OFFER_PROFILE,DIRECT_PROFILE].includes(r.profile)||['issue','burn','deploy','chown'].includes(JSON.parse(r.payloadJson).op)))throw Error('App connection scope rejected.');
  const expected={operationId:r.operationId,source:r.source,network:r.network,publicKey:r.publicKey,...(kcc20?
   {profile:r.profile,token:r.token,program:r.program,transactions:r.transactions,requestId:r.requestId,...(issue?{assetCovenantId:r.assetCovenantId,recipientAddress:r.recipientAddress}:burn?{assetCovenantId:r.assetCovenantId,holders:r.holders,cancellationParentId:r.cancellation?.request?.requestId||null}:ownership?{assetCovenantId:r.assetCovenantId,newOwnerAddress:r.newOwnerAddress}:{})}:
   [OFFER_PROFILE,DIRECT_PROFILE].includes(r.profile)?{profile:r.profile,terms:r.terms}:{payloadJson:r.payloadJson})};
  if(c.scope&&JSON.stringify(c.scope)!==JSON.stringify(expected))throw Error('App connection changed its action or wallet.');
  c.scope??=expected;
  if(kcc20){
   const phase=issue?'issue':burn?'burn':ownership?'change-owner':'deploy';
   if(r.stage!==phase||!Array.isArray(r.transactions)||r.transactions.length!==1)throw Error('Unsupported KCC20 phase.');
   c.phases??={};if(c.phases[phase]&&c.phases[phase]!==r.requestId)throw Error('KCC20 request changed.');
   c.phases[phase]=r.requestId;return;
  }
  if([OFFER_PROFILE,DIRECT_PROFILE].includes(r.profile)){
   if(!(r.profile===DIRECT_PROFILE?['direct_commit','direct_authorize','direct_buy']:OFFER_STAGES).includes(r.stage))throw Error('Unsupported offer phase.');
   c.phases??={};if(c.phases[r.stage]&&c.phases[r.stage]!==r.requestId)throw Error('Offer phase changed.');
   const parentStage=r.stage==='direct_authorize'?'direct_commit':r.stage==='offer_list'?'offer_commit':r.stage==='offer_authorize'?'offer_list':null;
   if(parentStage&&c.phases[parentStage]&&c.phases[parentStage]!==r.parent?.requestId)throw Error('Offer parent changed.');
   c.phases[r.stage]=r.requestId;return;
  }
  if(r.stage==='commit'){if(c.commitId&&c.commitId!==r.requestId)throw Error('App commit changed.');c.commitId=r.requestId;}
  else if(r.stage==='reveal'){c.commitId??=r.parent?.requestId;if(!c.commitId||r.parent?.requestId!==c.commitId||c.revealId&&c.revealId!==r.requestId)throw Error('App reveal changed.');c.revealId=r.requestId;}
  else throw Error('Unsupported App phase.');
 }
 async function verifyCompetingSpend(c,request,{requestId,requestHash,winnerTransactionId},capabilities,required){
  if(!c.pair||origin!=='https://token-depot.com'||c.programmableKasProtocol!==1||request.origin!==origin||
     !supportedProgrammableKasNetwork(request.network,capabilities)||c.identity?.address!==request.source||c.identity?.network!==request.network||
     c.identity?.publicKey!==request.publicKey||!transactionKey(requestHash)||!transactionKey(winnerTransactionId))
   throw Error('Programmable KAS competing spend does not match the paired wallet.');
  const result=appSigning.savedResult(requestId,request);
  if(!result&&!required)return;
  if(result?.requestId!==requestId||result.requestHash!==requestHash)
   throw Error('Programmable KAS competing spend does not match the saved result.');
  const key=requestId+':'+requestHash+':'+winnerTransactionId;
  if(c.verifiedCompetingSpend===key)return;
  const checked=await appSigning.execute({op:'prove-programmable-kas-conflict',id:requestId,winnerTransactionId});
  if(checked.request?.id!==requestId||checked.request.stage!=='release'||checked.request.status!=='rejected'||
     checked.request.competingSpend!==true||checked.request.source!==request.source||checked.request.network!==request.network)
   throw Error('Programmable KAS competing spend has not been independently verified.');
  c.verifiedCompetingSpend=key;
 }
 async function verifyArchive(c,notice,expected,capabilities,{required=false}={}){
  if(!notice||Object.getPrototypeOf(notice)!==Object.prototype||Object.keys(notice).sort().join(',')!=='requestHash,requestId'||
     !requestKey(notice.requestId)||!transactionKey(notice.requestHash))
   throw Error('Invalid Programmable KAS archive notice.');
  if(!c.pair||origin!=='https://token-depot.com'||capabilities?.expiredLockArchive!==true||
     expected.origin!==origin||!supportedProgrammableKasNetwork(expected.network,capabilities)||c.identity?.address!==expected.source||
     c.identity?.network!==expected.network||c.identity?.publicKey!==expected.publicKey||
     !matchesIdentity(walletState(c.identity).identity)||!allowPairIdentity(c.identity))
   throw Error('Programmable KAS archive does not match the paired wallet or supported connection.');
  return appSigning.proveProgrammableKasArchive(notice.requestId,notice.requestHash,expected,{required});
 }
 function emitArchive(row){
  emit({connected:true,completed:true,intakeBlocked:null,requestId:row.id,operationId:row.operationId,source:row.source,
   network:row.network,stage:'lock',profile:PROGRAMMABLE_KAS_PROFILE,hasResult:true,reviewPaused:false,
   confirmation:{state:'archived'},message:archivedLockMessage});
 }
 function completeLocalArchive(request,requestHash){
  if(!appSigning.hasProgrammableKasArchive?.(request.requestId,requestHash,request))return false;
  emitArchive({id:request.requestId,operationId:request.operationId,source:request.source,network:request.network});
  return true;
 }
 async function consume(c,data,capabilities={}){
  if(!automatic||connection!==c)return true;
  const r=data.request;
  const programmableKas=r?.profile===PROGRAMMABLE_KAS_PROFILE;
  const dStablecoinFamily=r?.profile===D_STABLECOINS_PROFILE;
  if(!allowRequest(r))throw Error('The connected site cannot request this operation.');
  if(data.requestHash!==await digest(r))throw Error('App request hash changed.');
  const unboundPair={pair:c.pair,programmableKasProtocol:c.programmableKasProtocol,identity:c.identity};
  if(programmableKas||dStablecoinFamily)scope(unboundPair,r,capabilities);
  if(Object.hasOwn(data,'priorProgrammableKasConflict')){
   const prior=data.priorProgrammableKasConflict;
   if(!prior||Object.getPrototypeOf(prior)!==Object.prototype||Object.keys(prior).sort().join(',')!=='requestHash,requestId,winnerTransactionId'||
      !requestKey(prior.requestId)||prior.requestId===r.requestId)throw Error('Invalid prior Programmable KAS competing spend.');
   await verifyCompetingSpend(c,r,prior,capabilities,false);
  }
  if(Object.hasOwn(data,'priorProgrammableKasArchive')){
   const prior=data.priorProgrammableKasArchive;
   if(prior?.requestId===r.requestId)throw Error('Invalid prior Programmable KAS archive.');
   await verifyArchive(c,prior,r,capabilities);
  }
  if(c.pair&&c.scope&&c.scope.operationId!==r.operationId){
   let priorComplete=c.posted&&c.sentId===c.requestId;
   let loadedHash=null;
   if(!priorComplete&&programmableKas&&c.scope.profile===PROGRAMMABLE_KAS_PROFILE){
    try{
     const prior=JSON.parse(c.scope.request);
     const selected=walletState(c.identity);
     if(Number.isSafeInteger(prior.expiresAt)&&prior.expiresAt<=now()&&selected.readiness==='ready'&&matchesIdentity(selected.identity)){
      // Release the transport scope only after the native journal accepts the fresh exact request.
      await appSigning.loadAfterExpiredCovenant(prior,r);
      priorComplete=true;loadedHash=data.requestHash;
     }
    }catch{/* A saved result, linked request, or current review keeps its original scope. */}
   }
   const priorKcc20Stage=c.scope.profile===KCC20_ISSUE_PROFILE?'issue':c.scope.profile===KCC20_DEPLOY_PROFILE?'deploy':c.scope.profile===KCC20_BURN_PROFILE?'burn':c.scope.profile===KCC20_OWNERSHIP_PROFILE?'change-owner':null;
   const kcc20Prior=priorKcc20Stage&&(dStablecoinFamily||[KCC20_ISSUE_PROFILE,KCC20_DEPLOY_PROFILE,KCC20_BURN_PROFILE,KCC20_OWNERSHIP_PROFILE].includes(r.profile))&&
    c.scope.requestId===c.requestId&&c.phases?.[priorKcc20Stage]===c.requestId;
   const offerPrior=c.scope.profile===OFFER_PROFILE&&r.profile===OFFER_PROFILE&&
    c.phases?.offer_authorize===c.requestId&&c.sentId===c.requestId;
   const krc20Prior=!c.scope.profile&&!!c.scope.payloadJson&&!!c.commitId&&c.revealId===c.requestId;
   const covenantPrior=c.scope.profile===PROGRAMMABLE_KAS_PROFILE&&c.scope.requestId===c.requestId&&
    c.phases?.[c.scope.stage]===c.requestId;
   const familyPrior=c.scope.profile===D_STABLECOINS_PROFILE&&c.scope.requestId===c.requestId&&
    c.phases?.[c.scope.stage]===c.requestId;
   if(familyPrior&&!appSigning.savedResult(c.requestId)){
    const previous=JSON.parse(c.scope.request);
    priorComplete=Number.isSafeInteger(previous.expiresAt)&&previous.expiresAt<=now();
   }
   if(!priorComplete&&(offerPrior||kcc20Prior||krc20Prior||covenantPrior||familyPrior)&&r.origin===origin&&
      c.scope.source===r.source&&c.scope.network===r.network&&c.scope.publicKey===r.publicKey){
    // The next request can arrive before this poll sees the previous completion,
    // including a result reply lost after server receipt. Keep the prior scope
    // until Desktop has independently verified its saved transaction's outcome.
    if(!programmableKas&&(kcc20Prior||krc20Prior||covenantPrior||familyPrior)){
     scope(unboundPair,r,capabilities);
    }
    try{const checked=await appSigning.execute({op:'check',id:c.requestId});
     priorComplete=(checked.request?.id===c.requestId||priorKcc20Stage==='burn'&&!!c.scope.cancellationParentId&&checked.request?.id===c.scope.cancellationParentId)&&checked.request.operationId===c.scope.operationId&&
      checked.request.stage===(covenantPrior||familyPrior?c.scope.stage:krc20Prior?'reveal':kcc20Prior?priorKcc20Stage:'offer_authorize')&&
      (checked.request.status==='accepted'||familyPrior&&['open-vault','mint-more','redeem'].includes(c.scope.stage)&&checked.request.status==='rejected'||covenantPrior&&(checked.request.competingSpend===true&&checked.request.status==='rejected'||
       c.scope.stage==='lock'&&checked.request.status==='archived'))&&
      (!(kcc20Prior||krc20Prior||covenantPrior||familyPrior)||checked.request.source===c.scope.source&&checked.request.network===c.scope.network)&&
      (!krc20Prior||checked.request.operation===JSON.parse(c.scope.payloadJson).op);
    }catch{/* Keep the old scope and retry after public status is available. */}
   }
   if(priorComplete){c.scope=null;c.phases=null;c.commitId=null;c.revealId=null;c.loadedHash=loadedHash;c.ackHash=null;c.sentId=null;c.posted=false;}
   else{
    await reportProgress(c,data,'blocked_existing_operation');
    emit({connected:true,completed:false,message:priorKcc20Stage||krc20Prior||covenantPrior?'Checking the previous saved operation before loading this request. No new approval is ready yet.':'Checking the previous saved offer before loading this request. No new approval is ready yet.'});
    return true;
   }
  }
  if(c.scope?.profile===KCC20_BURN_PROFILE&&r.profile===KCC20_BURN_PROFILE&&c.scope.operationId===r.operationId&&c.scope.requestId!==r.requestId){
   if(c.scope.source!==r.source||c.scope.network!==r.network||c.scope.publicKey!==r.publicKey)throw Error('Burn cancellation wallet changed.');
   if(data.confirmation?.state==='confirmed'){
    const checked=await appSigning.execute({op:'check',id:c.requestId});
    if(checked.request?.status!=='accepted'||checked.request.id!==r.requestId||checked.request.operationId!==r.operationId)throw Error('Burn cancellation acceptance is not verified.');
   }else{
    const link=kcc20BurnRecoveryDetails(r);
    if(!link||![c.scope.requestId,c.scope.cancellationParentId].includes(link.parentRequestId))throw Error('Burn cancellation parent changed.');
    // The native journal validates the exact saved parent and single active child
    // before this transport may change its immutable request binding.
    await appSigning.execute({op:'load',text:JSON.stringify(r)});
   }
   c.scope=null;c.phases=null;c.loadedHash=data.requestHash;c.ackHash=null;c.sentId=null;c.reviewFailureId=null;
  }
  scope(c,r,capabilities);
  c.expiresAt=c.pair?Math.max(c.expiresAt||0,data.expiresAt):data.expiresAt;
  if(programmableKas&&data.confirmation?.state==='archived'){
   if(r.stage!=='lock'||r.policy!==PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY||
      Object.keys(data.confirmation).join(',')!=='state')
    throw Error('Invalid Programmable KAS archive confirmation.');
   const archived=await verifyArchive(c,{requestId:r.requestId,requestHash:data.requestHash},r,capabilities,{required:true});
   emitArchive(archived);
   return false;
  }
  if(programmableKas&&completeLocalArchive(r,data.requestHash))return false;
  if(programmableKas&&data.confirmation?.state==='rejected'){
   if(r.stage!=='release'||Object.keys(data.confirmation).sort().join(',')!=='state,winnerTransactionId')
    throw Error('Invalid Programmable KAS competing-spend confirmation.');
   c.requestId=r.requestId;
   await verifyCompetingSpend(c,r,{requestId:r.requestId,requestHash:data.requestHash,winnerTransactionId:data.confirmation.winnerTransactionId},capabilities,true);
   emit({connected:true,completed:true,intakeBlocked:null,requestId:r.requestId,operationId:r.operationId,source:r.source,network:r.network,
    stage:r.stage,profile:r.profile,hasResult:true,reviewPaused:false,confirmation:data.confirmation,
    message:'Another confirmed transaction spent this protected output. Your signed release is retained.'});
   return false;
  }
  if(c.pair&&!appSigning.savedResult(r.requestId)&&walletState(data.identity).readiness!=='ready'){
   await reportProgress(c,data,'blocked_wallet_selection');
   emit({paired:true,connected:false,readiness:'locked',message:'Unlock the matching wallet, then continue in the website app. No signing approval opened.'});
   return true;
  }
  // A saved local result is reused after a lost reply; signing is never repeated automatically.
  let result;
  try{
   result=appSigning.savedResult(r.requestId);
   if((programmableKas||dStablecoinFamily)&&data.confirmation?.state==='confirmed'&&!result)
    throw Error('App confirmation lacks the saved local result.');
   // Load once per immutable phase; polling must not compete with native review/save.
   if(!result&&c.loadedHash!==data.requestHash){
    await reportProgress(c,data,'loading');
    await appSigning.execute({op:'load',text:JSON.stringify(r)});c.loadedHash=data.requestHash;
   }
  }catch(error){
   const state=error.message==='Finish or cancel the existing app operation before importing a new one.'?'blocked_existing_operation':error.message==='Select and unlock the app request wallet first.'?'blocked_wallet_selection':'blocked_request';
   await reportProgress(c,data,state);
   if(error.message==='Resume the saved wallet transaction before signing an app request.'){
    emit({intakeBlocked:'wallet_operation',requestId:null,operationId:null,hasResult:false,completed:false,
     message:'A saved wallet transaction needs a status check. Open Local transaction history and recovery, then use Check Status. This app request is retained.'});
    return true;
   }
   if(programmableKas&&state==='blocked_existing_operation'){
    emit({intakeBlocked:'app_operation',requestId:null,operationId:null,hasResult:false,completed:false});
    return true;
   }
   if(programmableKas&&error.message==='Destination is not allowed by the active wallet whitelist.'){
    emit({intakeBlocked:'whitelist_destination',requestId:null,operationId:null,hasResult:false,completed:false});
    return true;
   }
   if(programmableKas&&error.message==='Whitelist is active, but no listed address has matured for 24 hours yet.'){
    emit({intakeBlocked:'whitelist_maturity',requestId:null,operationId:null,hasResult:false,completed:false});
    return true;
   }
   throw error;
  }
  if(c.pair&&c.ackHash!==data.requestHash){await post(c,'ack',null,{requestId:r.requestId,requestHash:data.requestHash,state:'received'});c.ackHash=data.requestHash;}
  if(c.reviewFailureId&&c.reviewFailureId!==r.requestId)c.reviewFailureId=null;
  if(!result)await reportProgress(c,data,c.reviewFailureId===r.requestId?'blocked_request':'awaiting_review');
  if(!automatic||connection!==c)return true;
  // A local archive can finish while an acknowledgement or progress post is in flight.
  if(programmableKas&&completeLocalArchive(r,data.requestHash))return false;
  c.requestId=r.requestId;
  emit({connected:true,intakeBlocked:null,...(publicState.requestId!==r.requestId?{completed:false}:{}),requestId:r.requestId,operationId:r.operationId,source:r.source,network:r.network,stage:r.stage,profile:r.profile,hasResult:!!result,reviewPaused:c.reviewFailureId===r.requestId&&!result,
   confirmation:programmableKas&&data.confirmation?.state==='confirmed'?null:data.confirmation,
   message:data.confirmation?.state==='confirmed'?(programmableKas?'Checking the exact saved Programmable KAS transaction.':'App transaction successful. Token operation confirmed.'):result?'Signed locally. Returning result to the website.':'App request received. Review it in Desktop Wallet; unlock the matching wallet if needed.'});
  if(r.profile===DIRECT_PROFILE&&r.stage==='direct_buy'&&data.confirmation?.state==='rejected'){
   const checked=await appSigning.execute({op:'check',id:r.requestId});
   if(checked.request?.status!=='rejected')throw Error('Token rejection is not yet independently verified. Saved purchase retained.');
   emit({connected:false,completed:false,message:'Token transfer rejected. Signed records retained; this purchase will not retry.'});return false;
  }
  if(automatic&&result&&c.sentId!==r.requestId&&!((r.profile===KCC20_BURN_PROFILE||programmableKas||dStablecoinFamily)&&data.confirmation?.state==='confirmed')){
   await post(c,'result',result);
   c.sentId=r.requestId;
   const automaticSubmission=dStablecoinFamily&&r.submitOnApproval===true;
   emit({message:automaticSubmission?'Approval sent to Token Depot. Checking Testnet-10 confirmation.':'Signed result delivered. Waiting for the website to submit and confirm.'});
   const browser=automaticSubmission&&data.makerTarget===true&&data.browserPresent===true&&pairedBrowser(data.browserAppId);
   if(browser&&returnToBrowser)void Promise.resolve().then(()=>returnToBrowser(browser)).catch(()=>{});
  }
  if(r.profile===DIRECT_PROFILE&&r.stage==='direct_authorize'){
   if(data.settlement){
    const verified=await appSigning.execute({op:'settlement',id:r.requestId,proof:data.settlement});
    if(verified.confirmation?.state==='confirmed'){emit({completed:true,message:'Direct sale successful. Buyer payment and token transfer confirmed.'});return false;}
    emit({message:'Direct sale evidence received. Waiting for payment and token confirmation.'});
   }else if(data.confirmation?.state==='posted'){c.posted=true;emit({message:'Direct offer posted. Waiting for the fixed recipient to purchase; no sale has completed yet.'});}
   return true;
  }
  if(data.confirmation?.state==='confirmed'){
   if(dStablecoinFamily){
    const checked=await appSigning.execute({op:'check',id:r.requestId});
    if(checked.request?.id!==r.requestId||checked.request.operationId!==r.operationId||
       checked.request.stage!==r.stage||checked.request.status!=='accepted'||
       checked.request.source!==r.source||checked.request.network!==r.network)
     throw Error('D-Stablecoin acceptance is not independently verified.');
    const label={'create-family':'family deployment','open-vault':'vault mint','mint-more':'mint more from vault',transfer:'transfer',redeem:'redemption',repay:'debt repayment','add-collateral':'vault top-up',close:'vault closure'}[r.stage];
    emit({completed:true,confirmation:data.confirmation,message:`D-Stablecoin ${label} confirmed.`});return false;
   }
   if(programmableKas){
    const checked=await appSigning.execute({op:'check',id:r.requestId});
    if(checked.request?.id!==r.requestId||checked.request.status!=='accepted'||checked.request.operationId!==r.operationId||
       checked.request.stage!==r.stage||checked.request.source!==r.source||checked.request.network!==r.network)
     throw Error('Programmable KAS acceptance is not independently verified.');
    emit({completed:true,confirmation:data.confirmation,message:'Programmable KAS transaction confirmed.'});return false;
   }
   if(r.profile===KCC20_BURN_PROFILE||r.profile===KCC20_OWNERSHIP_PROFILE){
    const checked=await appSigning.execute({op:'check',id:r.requestId});
    if(checked.request?.id!==r.requestId||checked.request.status!=='accepted'||checked.request.operationId!==r.operationId)throw Error('KCC20 acceptance is not independently verified.');
   }else try{await appSigning.execute({op:'check',id:r.requestId});}catch{}
   emit({completed:true,message:r.cancellation?'Burn cancelled. Token retained in this wallet.':'App transaction successful. Token operation confirmed.'});return false;
  }
  return true;
 }
 function updatePairState(c,data){
  c.identity=data.identity;const selected=walletState(c.identity),matching=!!selected.identity&&!!data.identity&&['network','address','publicKey'].every(k=>selected.identity[k]===data.identity[k]);
  c.expiresAt=Math.max(c.expiresAt||0,data.expiresAt);c.makerTarget=data.makerTarget===true;c.browserPresent=data.browserPresent===true;persistPair(c);
  if(appearanceChanged)c.appearanceDestination=c.makerTarget;
  appearanceChanged?.();
  emit({paired:true,connected:matching&&c.browserPresent,browserPresent:c.browserPresent,makerTarget:c.makerTarget,readiness:matching?selected.readiness:'wrong_wallet',message:!c.browserPresent?'Website tab is not responding. Return to the approved OMA tab; its pairing is retained.':!matching?'Unlock the website’s matching wallet in Desktop Wallet.':selected.readiness==='ready'?'Website connected to its unlocked wallet.':'Website connected. Unlock this wallet to review requests.'});
 }
 async function syncPrivateOpenOffers(c){
  if(connection!==c||c.identity?.network!=='testnet'||!canMaker(c.identity)||c.historyBusy||
     now()<(c.historyRetryAt??0))return;
  c.historyBusy=true;
  try{
   const offers=privateOpenOffers(c.identity);
   if(!offers.length)return;
   const digest=createHash('sha256').update(JSON.stringify(offers)).digest('hex');
   if(c.historyDigest===digest)return;
   for(let offset=0;offset<offers.length;offset+=20){
    if(connection!==c||!canMaker(c.identity)||!privateOpenOffers(c.identity).length)return;
    await post(c,'privateOpenOffers',null,{offers:offers.slice(offset,offset+20)});
   }
   c.historyDigest=digest;
  }catch{c.historyRetryAt=now()+15000;}
  finally{c.historyBusy=false;}
 }
 function schedule(){clearTimeout(timer);if(connection&&automatic)timer=setTimeout(()=>void tick(),interval);timer?.unref?.();}
 function scheduleHeartbeat(){clearTimeout(heartbeatTimer);if(connection?.pair&&automatic&&connection.expiresAt>now())heartbeatTimer=setTimeout(()=>void heartbeat(),heartbeatInterval);heartbeatTimer?.unref?.();}
 async function heartbeat(){
  const c=connection;if(!c?.pair||!automatic||heartbeatBusy){scheduleHeartbeat();return;}
  heartbeatBusy=true;
  try{
   // This public-presence request never waits for offer confirmation or loads
   // signing work. It continues while the separate request poll is busy.
   const selection=appearanceChanged&&walletState(c.identity);
   const data=await post(c,'heartbeat');
   if(connection===c){
    c.expiresAt=Math.max(c.expiresAt||0,data.expiresAt);persistPair(c);
    if(appearanceChanged){
     c.appearanceHeartbeat=matchesIdentity(selection.identity)&&['locked','ready'].includes(selection.readiness);
     appearanceChanged();
    }
   }
  }catch(error){
   if(error.pairDenied&&connection===c){c.appearanceHeartbeat=false;appearanceChanged?.();}
   // A missed heartbeat remains recoverable. It does not change request intake.
  }
  finally{heartbeatBusy=false;scheduleHeartbeat();}
 }
 async function tick(){if(busy||opening||!connection||!automatic){schedule();return;}busy=true;const c=connection;
  try{if(c.expiresAt&&c.expiresAt<=now())throw Error('Expired');const data=await post(c,'poll');
   if(c.pair&&connection===c){updatePairState(c,data);void syncPrivateOpenOffers(c);}
   if(c.pair){
    const intent=data.finalOpenBuyIntent;
    if(intent&&typeof intent.id==='string'&&typeof intent.offerBlob==='string'&&data.identity?.address===walletState(data.identity)?.identity?.address){
     c.finalOpenBuyId=intent.id;
     if(publicState.finalOpenBuyIntent?.id!==intent.id)emit({finalOpenBuyIntent:{id:intent.id,offerId:intent.offerId,offerBlob:intent.offerBlob,identity:data.identity}});
    }else if(publicState.finalOpenBuyIntent)emit({finalOpenBuyIntent:null});
    const refund=data.finalOpenRefundIntent;
    if(refund&&token(refund.id)&&/^[0-9a-f]{24}$/.test(refund.offerId||'')&&data.identity?.address===walletState(data.identity)?.identity?.address){
     c.finalOpenRefundId=refund.id;
     if(publicState.finalOpenRefundIntent?.id!==refund.id)emit({finalOpenRefundIntent:{id:refund.id,offerId:refund.offerId,identity:data.identity}});
    }else if(publicState.finalOpenRefundIntent)emit({finalOpenRefundIntent:null});
   }
   if(!data.request&&publicState.intakeBlocked)emit({intakeBlocked:null});
   if(!data.request&&automatic&&connection===c&&Object.hasOwn(data,'priorProgrammableKasArchive')){
    const archived=await verifyArchive(c,data.priorProgrammableKasArchive,{origin,source:c.identity?.address,
     publicKey:c.identity?.publicKey,network:c.identity?.network},data.programmableKasCapabilities);
    if(archived&&(!c.scope||c.scope.requestId===archived.id)){
     c.scope=null;c.phases=null;c.loadedHash=null;c.requestId=null;c.sentId=null;
     emitArchive(archived);
    }
   }
   if(data.request&&automatic&&connection===c&&!await consume(c,data,data.programmableKasCapabilities)){if(c.pair){c.scope=null;c.phases=null;c.commitId=null;c.revealId=null;c.loadedHash=null;c.requestId=null;c.sentId=null;}else{connection=null;clearTimeout(timer);}}
  }
  catch(error){if(automatic&&connection===c){
   if(error.pairDenied){c.appearanceHeartbeat=false;appearanceChanged?.();}
   if(c.pair)c.makerTarget=false;
   emit({connected:false,message:'App connection: '+error.message+' Saved requests remain available. Use Reconnect apps or Open Desktop Wallet on the website.'});if(c.pair&&/expired|rejected|changed/i.test(error.message)){connection=null;persistPair(null);}}}
  finally{busy=false;if(connection===c&&c.expiresAt&&c.expiresAt<=now()){connection=null;if(c.pair)persistPair(null);appearanceChanged?.();emit({paired:false,connected:false,requestId:null,operationId:null,completed:false,message:'Website pairing expired. Reconnect the intended website tab.'});}schedule();drainDeferredLinks();}
 }
 // Intake is serialized with polling and connection consent. A duplicate link
 // shares its queued claim; a bounded queue never silently replaces another link.
 function deferLink(url,approvedIdentity=null){
  if(deferredLinks.has(url))return deferredLinks.get(url).promise;
  if(deferredLinks.size>=8)throw Error('Too many pending app connections. Saved requests remain available.');
  let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  deferredLinks.set(url,{promise,resolve,reject,approvedIdentity});return promise;
 }
 function drainDeferredLinks(){
  if(busy||opening||!automatic||!deferredLinks.size)return;
  const [url,waiting]=deferredLinks.entries().next().value;deferredLinks.delete(url);
  void connect(url,waiting.approvedIdentity).then(waiting.resolve,waiting.reject);
 }
 async function connect(url,approvedIdentity=null){
  const ticket=parseIssueLink(url),pair=url.startsWith('oma-issue://pair/');if(!automatic){if(approvedIdentity!==null)throw Error('Enable automatic app handoff in OMA Desktop Wallet, then connect this tab again.');pendingLink=url;emit({connected:false,message:pausedMessage});return;}if(opening||busy)return deferLink(url,approvedIdentity);if(connection?.ticket===ticket){await tick();return {browserAppId:connection.browserAppId||null};}
  opening=true;const epoch=linkEpoch;const current=()=>{if(epoch!==linkEpoch)throw Error('App connection reset before intake completed.');};try{
   const c=pendingCandidate?.ticket===ticket?pendingCandidate:{ticket,client:randomBytes(32).toString('base64url'),pair};
   pendingCandidate=c;
   const data=await post(c,'claim');
   if(pair&&epoch!==linkEpoch)void post(c,'disconnect').catch(()=>{});
   current();if(!pair)scope(c,data.request);
   if(pair){
    if(!allowPairIdentity(data.identity)){await post(c,'disconnect').catch(()=>{});throw Error('This connection is for Testnet-10 only.');}
    if(connection?.scope&&!connection.posted&&connection!==c)throw Error('Finish the connected app operation before switching wallets. Saved requests remain available.');
    const approved=approvedIdentity!==null&&data.identity&&
      ['kind','version','network','address','publicKey'].every(key=>approvedIdentity[key]===data.identity[key])&&
      walletState(data.identity).readiness==='ready';
    if(approvedIdentity!==null&&!approved){await post(c,'disconnect').catch(()=>{});throw Error('The approved site wallet changed before app pairing.');}
    if(!approved&&!await confirm({title:'Connect OMA website',message:'Allow this website to check this wallet’s connection?',detail:`Website: ${origin}\nWallet: ${data.identity.address}\nNetwork: ${data.identity.network}\nPublic wallet status and exact requests are exchanged. On Testnet-10, My Swaps also receives private Final KCC20 offer details for this paired account. Each financial phase still needs its own local approval.`})){await post(c,'disconnect').catch(()=>{});throw Error('Connection declined.');}
    current();if(!automatic){pendingLink=url;return;}pendingLink=null;pendingCandidate=null;connection=c;c.identity=data.identity;c.expiresAt=data.expiresAt;c.browserAppId=pairedBrowser(data.browserAppId);persistPair(c);emit({paired:true,connected:false,message:'Connecting selected wallet to website…'});scheduleHeartbeat();schedule();void tick();return {browserAppId:c.browserAppId};
   }
   // A posted maker may hand over to its taker after wallet selection changes.
   // Use only this connection's acknowledged authorization; reading the old
   // wallet through savedResult would fail the new selected-wallet guard.
   const postedMaker=connection?.posted&&connection.scope?.profile===DIRECT_PROFILE&&connection.sentId===connection.requestId&&connection.phases?.direct_authorize===connection.requestId;
   if(connection&&connection.scope?.operationId!==c.scope.operationId&&!postedMaker)throw Error('Finish the connected app operation first.');
   if(!automatic){pendingCandidate=c;pendingLink=url;return;}
   if(!trusted){if(!await confirm({title:'Connect OMA apps',message:'Allow this OMA website to deliver app requests?',detail:`Website: ${origin}\nAction: ${data.request.profile===KCC20_ISSUE_PROFILE?'KCC20 ISSUE':data.request.profile===KCC20_BURN_PROFILE?'KCC20 BURN':data.request.profile===KCC20_OWNERSHIP_PROFILE?'KCC20 CHANGE OWNERSHIP':data.request.profile===KCC20_DEPLOY_PROFILE?'KCC20 DEPLOY':[OFFER_PROFILE,DIRECT_PROFILE].includes(data.request.profile)?'KRC20 OFFER':JSON.parse(data.request.payloadJson).op.toUpperCase()}\nOperation: ${data.request.operationId}\nWallet: ${data.request.source}\nNetwork: ${data.request.network}\nKeys and passphrases stay on this desktop. Every financial phase requires your local approval. Signed public results return to this website for submission.`}))throw Error('Connection declined.');current();trusted=true;}
   if(!automatic){pendingCandidate=c;pendingLink=url;return;}
   current();pendingLink=null;pendingCandidate=null;connection=c;emit({completed:false});try{if(!await consume(c,data))connection=null;}catch(error){emit({connected:false,message:'App request could not load: '+error.message+' Saved requests remain available.'});}schedule();
  }finally{opening=false;drainDeferredLinks();}
 }
 async function setAutomatic(enabled){
  if(typeof enabled!=='boolean')throw Error('Invalid automatic handoff setting.');
  saveAutomatic(enabled);automatic=enabled;clearTimeout(timer);clearTimeout(heartbeatTimer);if(!enabled&&connection?.pair){await post(connection,'disconnect').catch(()=>{});connection=null;persistPair(null);}
  appearanceChanged?.();
  emit({automaticEnabled:automatic,connected:automatic&&!!connection,message:automatic?'Automatic app connection is idle.':pausedMessage});
  if(automatic){scheduleHeartbeat();if(pendingLink&&!opening){const url=pendingLink;await connect(url);}else if(connection)await tick();drainDeferredLinks();}
  return structuredClone(publicState);
 }
 async function disconnect(websiteLogout=false){
  const connections=[...new Set([connection,pendingCandidate].filter(Boolean))];
  for(const c of connections)c.disconnected=true;
  linkEpoch++;
  for(const waiting of deferredLinks.values())waiting.reject(Error('App connection reset; deferred request cancelled.'));
  deferredLinks.clear();connection=null;pendingLink=null;pendingCandidate=null;
  clearTimeout(timer);clearTimeout(heartbeatTimer);
  persistPair(null);
  appearanceChanged?.();
  emit({paired:false,connected:false,browserPresent:false,readiness:null,intakeBlocked:null,
   requestId:null,operationId:null,completed:false,hasResult:false,reviewPaused:false,
   finalOpenBuyIntent:null,finalOpenRefundIntent:null,message:'App connection closed. Saved requests are available after reconnecting.'});
  const remote=await Promise.allSettled(connections.filter(c=>c.pair).map(async c=>{
   if(websiteLogout&&origin==='https://token-depot.com'&&c.identity){
    try{
     const reply=await post(c,'disconnect',null,{websiteLogout:true});
     if(typeof reply.websiteLogoutProof==='string'&&/^[0-9]{13}\.[A-Za-z0-9_-]{43}$/.test(reply.websiteLogoutProof)){
      return {proof:reply.websiteLogoutProof,walletAddress:c.identity.address,
       browserAppId:pairedBrowser(reply.browserAppId)||c.browserAppId||null,activeTab:reply.activeTab===true};
     }
     return null;
    }catch{/* The ordinary disconnect still works against an older site release. */}
   }
   await post(c,'disconnect');
   return null;
  }));
  const disconnected=remote.every(reply=>reply.status==='fulfilled');
  return websiteLogout?{disconnected,websiteLogouts:remote.flatMap(reply=>
   reply.status==='fulfilled'&&reply.value?[reply.value]:[])}:disconnected;
 }
 function stop(){clearTimeout(timer);clearTimeout(heartbeatTimer);connection=null;}
 function start(){if(connection&&automatic){scheduleHeartbeat();void tick();}}
 function walletChanged(){if(connection?.pair&&automatic&&!busy&&!opening)void tick();}
 function matchesIdentity(identity){return !!connection?.identity&&!!identity&&['kind','version','network','address','publicKey'].every(key=>identity[key]===connection.identity[key]);}
 function appearanceSource(identity){
  const c=connection;
  if(!automatic||!c?.pair||!c.appearanceHeartbeat||!c.appearanceDestination||!c.browserPresent||
     c.expiresAt<=now()||!matchesIdentity(identity))return null;
  return {key:storeKey,expiresAt:c.expiresAt,read:async()=> {
   const data=await post(c,'appearance');
   return data.appearance;
  }};
 }
 function websitePresence(identity){return automatic&&!!connection?.pair&&connection.expiresAt>now()&&matchesIdentity(identity)&&connection.browserPresent===true;}
 async function websiteLogin(){
  const c=connection;
  if(!automatic||!c?.pair||!c.identity||c.expiresAt<=now())return null;
  try{
   const data=await post(c,'poll');
   if(connection!==c||!matchesIdentity(data.identity)||data.browserPresent!==true||
      !Number.isSafeInteger(data.expiresAt)||data.expiresAt<=now())return null;
   return {walletAddress:c.identity.address,browserAppId:pairedBrowser(data.browserAppId)||c.browserAppId||null,
    activeTab:data.makerTarget===true};
  }catch{return null;}
 }
 function canMaker(identity){
  if(!websitePresence(identity)||!connection.makerTarget||!publicState.connected||publicState.readiness!=='ready')return false;
  const selected=walletState(connection.identity);
  return selected.readiness==='ready'&&!!selected.identity&&['kind','version','network','address','publicKey'].every(key=>identity[key]===connection.identity[key]&&selected.identity[key]===identity[key]);
 }
 async function refreshMaker(identity){
  const c=connection;
  if(!automatic||!c?.pair||c.expiresAt<=now()||!matchesIdentity(identity))return false;
  try{const data=await post(c,'poll');if(connection!==c)return false;updatePairState(c,data);return canMaker(identity);}
  catch{if(connection===c){c.makerTarget=false;c.browserPresent=false;emit({connected:false,browserPresent:false,message:'Website pairing unavailable. Connect the intended website tab again; saved requests remain available.'});}return false;}
 }
 async function sendMaker(context){
  if(!canMaker(context?.identity))throw Error('Connect and unlock this Active Wallet in its website tab before using Swap.');
  const current=connection;
  const result=await post(current,'maker',null,{asset:context.asset,name:context.name,amount:context.amount});
  if(connection!==current||!/^[A-Za-z0-9_-]{43}$/.test(result.makerIntentId||''))throw Error('Swap tab handoff was not confirmed. Return to the paired website tab and retry.');
  return {delivered:true,makerIntentId:result.makerIntentId,browserAppId:pairedBrowser(result.browserAppId)};
 }
 async function sendNav(context){
  if(!canMaker(context?.identity))throw Error('Connect and unlock this Active Wallet in its website tab before opening an app.');
  if(!['offers','deploy','issue','covenants','energy','settings'].includes(context?.app))throw Error('Unsupported OMA app.');
  const current=connection;
  const result=await post(current,'nav',null,{app:context.app});
  if(connection!==current||!/^[A-Za-z0-9_-]{43}$/.test(result.navIntentId||''))throw Error('Website navigation was not confirmed. Return to the paired tab and retry.');
  return {delivered:true,navIntentId:result.navIntentId,browserAppId:pairedBrowser(result.browserAppId)};
 }
 function offerPublisher(identity){
  const current=connection;
  return async offerBlob=>{
   if(connection!==current||!canMaker(identity))
    throw Error('Reconnect this wallet to the publishing website. The offers stay saved locally.');
   if(typeof offerBlob!=='string'||!offerBlob||offerBlob.length>512*1024)throw Error('Invalid saved Open offer.');
   const receipt=await post(current,'publish',null,{offerBlob});
   if(connection!==current||!/^[0-9a-f]{24}$/.test(receipt.offerId||'')||!Number.isFinite(Date.parse(receipt.publishedAt)))
    throw Error('Publish result is unresolved. Retry the same saved offer to recover its receipt.');
   return {offerId:receipt.offerId,publishedAt:receipt.publishedAt};
  };
 }
 async function reportFinalOpenBuy({id,status,transactionId=null}){
  const c=connection;
  if(!c?.pair||c.finalOpenBuyId!==id||!token(id)||
    !['reviewing','pending','accepted','paused'].includes(status)||
    (transactionId!==null&&!/^[0-9a-f]{64}$/.test(transactionId)))
    throw Error('Final KCC20 purchase no longer matches this website connection. The wallet operation remains saved.');
  await post(c,'finalOpenResult',null,{id,status,transactionId});
  return {reported:true};
 }
 async function reportFinalOpenRefund({id,status,transactionId=null}){
  const c=connection;
  if(!c?.pair||c.finalOpenRefundId!==id||!token(id)||
    !['reviewing','pending','accepted','paused'].includes(status)||
    (transactionId!==null&&!/^[0-9a-f]{64}$/.test(transactionId)))
    throw Error('Final KCC20 refund no longer matches this website connection. The wallet operation remains saved.');
  await post(c,'finalRefundResult',null,{id,status,transactionId});
  return {reported:true};
 }
 async function restart(){
  if(busy||opening)throw Error('An app connection request is processing. Try again when it finishes.');
  const previous=connection;linkEpoch++;clearTimeout(timer);clearTimeout(heartbeatTimer);connection=null;pendingLink=null;pendingCandidate=null;
  if(previous&&automatic&&previous.expiresAt>now()){
   connection=previous;previous.loadedHash=null;previous.reviewFailureId=null;scheduleHeartbeat();await tick();
   // Retrying public presence must not revoke an approved ticket because a
   // browser is absent, a wallet is locked, or intake is temporarily blocked.
  }else if(previous?.pair){persistPair(null);emit({paired:false,connected:false,intakeBlocked:null,requestId:null,operationId:null,completed:false,message:'Website pairing expired. Reconnect the intended website tab.'});}
  return structuredClone(publicState);
 }
 async function reportReviewFailure(id){
  const c=connection;
  if(typeof id!=='string'||!c||c.requestId!==id||publicState.requestId!==id||!(c.ackHash||c.loadedHash)||publicState.hasResult)return false;
  c.reviewFailureId=id;
  const reported=await reportProgress(c,{request:{requestId:id},requestHash:c.ackHash||c.loadedHash,progressSupported:true},'blocked_request');
  emit({reviewPaused:true,message:'App review paused. Check saved status, then click Retry saved request here if this request is still valid.'});
  return reported;
 }
 async function retryReview(id){
  const c=connection;
  if(typeof id!=='string'||!c||c.reviewFailureId!==id||c.requestId!==id||publicState.requestId!==id)return null;
  if(busy||opening)throw Error('An app connection request is processing. Try again when it finishes.');
  if(appSigning.savedResult(id))throw Error('This request already has a saved signed result. Check its status in the originating website app.');
  const {input}=await appSigning.execute({op:'input',id});
  if(input?.request?.requestId!==id||input.request.operationId!==publicState.operationId||input.request.source!==publicState.source||input.request.network!==publicState.network||input.request.stage!==publicState.stage)throw Error('Saved app request changed. Check status before retrying.');
  const recoverable=!!input.parentResult&&['reveal','offer_list','offer_authorize','direct_authorize'].includes(input.request.stage);
  if(input.request.expiresAt<=now()&&!recoverable)throw Error('This unsigned approval request expired. Check its saved status in the originating website app before cancelling an unsigned attempt; do not sign this expired request again.');
  c.reviewFailureId=null;c.progressKey=null;
  await tick();
  if(connection!==c||c.requestId!==id||!publicState.connected||publicState.hasResult){
   if(connection===c&&c.requestId===id&&!publicState.hasResult){c.reviewFailureId=id;emit({reviewPaused:true});}
   throw Error('Saved request changed or wallet connection is unavailable. Check status before retrying.');
  }
  return structuredClone(publicState);
 }
 return Object.freeze({connect,tick,disconnect,stop,start,walletChanged,restart,reportReviewFailure,retryReview,setAutomatic,canMaker,appearanceSource,websitePresence,websiteLogin,refreshMaker,sendMaker,sendNav,offerPublisher,publishOffer:({identity,offerBlob})=>offerPublisher(identity)(offerBlob),reportFinalOpenBuy,matchesFinalOpenBuy:id=>connection?.finalOpenBuyId===id,reportFinalOpenRefund,matchesFinalOpenRefund:id=>connection?.finalOpenRefundId===id,status:()=>structuredClone(publicState),connectedOrigin:id=>connection?.requestId===id?origin:null});
}

// Each approved website login keeps its own scoped ticket and poller. Existing
// single-ticket records remain readable through the legacy controller.
export function createIssueConnections(options){
 const {origin,store,notify=()=>{},now=()=>Date.now()}=options;
 const controllers=new Map();let automatic=options.automaticEnabled,lastState=null;
 const make=(ticket,key)=>{
  const connectionId=createHash('sha256').update(ticket).digest('hex').slice(0,16);
  const controller=createIssueConnection({...options,connectionKey:key,automaticEnabled:automatic,notify:state=>{lastState={...state,connectionId};notify(lastState);}});
  controllers.set(ticket,controller);return controller;
 };
 make('legacy',null);
 if(store){
  const records=store.read();
  for(const row of Object.values(records))if(row?.origin===origin&&row.expiresAt>now()&&/^[A-Za-z0-9_-]{43}$/.test(row.ticket)&&controllers.size<32){
   const key=createHash('sha256').update(origin+'\n'+row.ticket).digest('hex');
   if(records[key]===row)make(row.ticket,row.ticket);
  }
 }
 async function connect(url,approvedIdentity=null){
  const ticket=parseIssueLink(url);
  let controller=controllers.get(ticket);
  if(!controller){if(controllers.size>=32)throw Error('Too many app connections. Restart Desktop Wallet after saved requests are settled.');controller=make(ticket,ticket);}
  return controller.connect(url,approvedIdentity);
 }
 async function setAutomatic(enabled){
  if(typeof enabled!=='boolean')throw Error('Invalid automatic handoff setting.');
  automatic=enabled;options.saveAutomatic(enabled);
  for(const controller of controllers.values())await controller.setAutomatic(enabled);
  return status();
 }
 const status=()=>structuredClone(lastState||controllers.get('legacy').status());
 async function offerPublisher(identity,homePublish=null){
  const all=[...controllers.values()],ready=await Promise.all(all.map(c=>c.refreshMaker(identity)));
  const matches=all.filter((_,index)=>ready[index]);
  if(!matches.length&&homePublish)return homePublish;
  if(matches.length!==1)throw Error(matches.length?'More than one website tab uses this wallet. Choose one Active Wallet tab before Publish.':'Connect and unlock this wallet in its website tab before Publish. The offers stay saved locally.');
  return matches[0].offerPublisher(identity);
 }
 return Object.freeze({connect,connectApproved:(url,identity)=>connect(url,identity),status,setAutomatic,
  tick:async()=>{for(const c of controllers.values())await c.tick();return status();},
  start:()=>{for(const c of controllers.values())c.start();},
  stop:()=>{for(const c of controllers.values())c.stop();},
  walletChanged:()=>{for(const c of controllers.values())c.walletChanged();},
  restart:async()=>{for(const c of controllers.values())if(!c.status().reviewPaused)await c.restart();return status();},
  appearanceSource:identity=>{
   const sources=[...controllers.values()].map(c=>c.appearanceSource(identity)).filter(Boolean);
   return sources.length===1?sources[0]:null;
  },
  reportReviewFailure:async id=>{for(const c of controllers.values())if(await c.reportReviewFailure(id))return true;return false;},
  retryReview:async id=>{for(const c of controllers.values()){const state=await c.retryReview(id);if(state)return state;}throw Error('This saved request is not paused in the connected wallet. Check status before retrying.');},
  disconnect:async(websiteLogout=false)=>{
   const entries=[...controllers];
   for(const [ticket] of entries)if(ticket!=='legacy')controllers.delete(ticket);
   const remote=await Promise.allSettled(entries.map(([,controller])=>controller.disconnect(websiteLogout)));
   if(!websiteLogout)return remote.every(reply=>reply.status==='fulfilled'&&reply.value===true);
   const completed=remote.flatMap(reply=>reply.status==='fulfilled'?[reply.value]:[]);
   return {disconnected:completed.length===remote.length&&completed.every(reply=>reply.disconnected),
    websiteLogouts:completed.flatMap(reply=>reply.websiteLogouts)};
  },
  websiteLogin:async walletAddress=>{
   const logins=(await Promise.all([...controllers.values()].map(controller=>controller.websiteLogin()))).filter(Boolean);
   return logins.find(login=>login.walletAddress===walletAddress&&login.activeTab)||
    logins.find(login=>login.walletAddress===walletAddress)||logins.find(login=>login.activeTab)||logins[0]||null;
  },
  sendMaker:async context=>{
   const all=[...controllers.values()],ready=await Promise.all(all.map(c=>c.refreshMaker(context?.identity)));
   const matches=all.filter((_,index)=>ready[index]);
   if(matches.length>1)throw Error('More than one current Swap destination uses this wallet. Click Connect Active Wallet in the intended website tab and retry.');
   if(!matches.length){if(!all.some(c=>c.websitePresence(context?.identity)))return {loginRequired:true};throw Error('Click Connect Active Wallet in the intended website tab, approve it if prompted, and unlock this wallet before Swap.');}
   return matches[0].sendMaker(context);
  },
  sendNav:async context=>{
   if(!['offers','deploy','issue','covenants','energy','settings'].includes(context?.app))throw Error('Unsupported OMA app.');
   const all=[...controllers.values()],ready=await Promise.all(all.map(c=>c.refreshMaker(context?.identity)));
   const matches=all.filter((_,index)=>ready[index]);
   if(matches.length>1)throw Error('More than one current website tab uses this wallet. Click Connect Active Wallet in the intended tab and retry.');
   if(!matches.length){if(!all.some(c=>c.websitePresence(context?.identity)))return {loginRequired:true};throw Error('Click Connect Active Wallet in the intended website tab, approve it if prompted, and unlock this wallet before opening an app.');}
   return matches[0].sendNav(context);
  },
  offerPublisher,
  publishOffer:async ({identity,offerBlob},homePublish=null)=>
   (await offerPublisher(identity,homePublish))(offerBlob),
  reportFinalOpenBuy:async context=>{
   for(const c of controllers.values())if(c.matchesFinalOpenBuy(context?.id))return c.reportFinalOpenBuy(context);
   throw Error('Final KCC20 purchase connection is unavailable. The wallet operation remains saved.');
  },
  reportFinalOpenRefund:async context=>{
   for(const c of controllers.values())if(c.matchesFinalOpenRefund(context?.id))return c.reportFinalOpenRefund(context);
   throw Error('Final KCC20 refund connection is unavailable. The wallet operation remains saved.');
  },
  connectedOrigin:id=>{for(const c of controllers.values()){const origin=c.connectedOrigin(id);if(origin)return origin;}return null;}
 });
}
