// Read-only Final KCC20 Holdings from this wallet's accepted Deploy journal.
// A journal row is only a candidate; exact history and the live original UTXO
// must agree with the pinned program before a positive balance is displayed.
import {inspectKcc20DeployRequest,verifyKcc20DeployResult,KCC20_DEPLOY_PROFILE} from './kcc20-deploy-request.mjs';
import {compiledProgram,loadPinnedKcc20Artifact} from './kcc20-program.mjs';
import {reconcileKcc20Deploy,reconcileKcc20Transfer,reconcileKcc20Issue,reconcileKcc20Burn,
  reconcileKcc20OpenMakerLock,reconcileKcc20OpenSpend} from './transaction-recovery.mjs';
import {inspectKcc20IssueRequest,verifyKcc20IssueResult,KCC20_ISSUE_PROFILE} from './kcc20-issue-request.mjs';

import {inspectKcc20BurnRequest,verifyKcc20BurnResult,KCC20_BURN_PROFILE} from './kcc20-burn-request.mjs';

const ID=/^[0-9a-f]{64}$/;
const deployCandidateStatus=new Set(['signed','unknown','accepted']);
const rawAmount=value=>typeof value==='string'&&/^(0|[1-9][0-9]*)$/.test(value)?BigInt(value):null;
const human=(raw,decimals)=>{
  const base=10n**BigInt(decimals),whole=raw/base,fraction=(raw%base).toString().padStart(decimals,'0').replace(/0+$/,'');
  return whole.toString()+(fraction?'.'+fraction:'');
};
const publicFields=value=>value?.toJSON?.()??value;
const bounded=async fn=>{
  let timer;
  try{return await Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Final KCC20 RPC timed out.')),8000);})]);}
  finally{clearTimeout(timer);}
};

export async function readAcceptedKcc20DeployHoldings({k,journal,rpcPool,artifactBytes,network,walletId,address,publicKey,now=Date.now(),recoveryFetch=globalThis.fetch}){
  if(!k||!journal||!rpcPool||!(artifactBytes instanceof Uint8Array)||!['mainnet','testnet'].includes(network)||
    typeof walletId!=='string'||!walletId||typeof address!=='string'||
    (publicKey!=null&&typeof publicKey!=='string')||!Number.isSafeInteger(now))throw Error('Final KCC20 Holdings inputs are unavailable.');
  const candidates=journal.list().filter(row=>deployCandidateStatus.has(row?.status)&&row.owner===walletId&&row.result&&
    row.request?.profile===KCC20_DEPLOY_PROFILE&&row.request.network===network&&
    row.request.source===address&&(publicKey==null||row.request.publicKey===publicKey));
  if(!candidates.length)return {rows:[],errors:[],sources:[],absentOriginals:[]};
  const rows=[],errors=[],sources=[],absentOriginals=[],seen=new Set(),networkId=network==='mainnet'?'mainnet':'testnet-10';
  let artifact;
  try{artifact=await loadPinnedKcc20Artifact(artifactBytes);}catch{throw Error('Final KCC20 program artifact differs from its pinned hash.');}
  for(const candidate of candidates){
    let proof;
    try{
      proof=await inspectKcc20DeployRequest(k,candidate.request,artifactBytes,{now,allowExpired:true});
      await verifyKcc20DeployResult(k,candidate.request,candidate.result,artifactBytes,{now});
    }catch{errors.push('A saved Final KCC20 Deploy could not be verified.');continue;}
    const id=proof.assetCovenantId;
    if(!ID.test(id)||seen.has(id)){errors.push('A saved Final KCC20 asset identity is inconsistent.');continue;}
    seen.add(id);
    const row={id:'KCC20:'+id,kind:'kcc20',assetCovenantId:id,name:proof.name,symbol:proof.symbol,
      decimals:proof.decimals,amount:null,amountRaw:null,verification:'unavailable'};
    rows.push(row);
    let accepted;
    try{accepted=await reconcileKcc20Deploy({k,network,text:candidate.result.transactions[0],fetchImpl:recoveryFetch});}
    catch{accepted=null;}
    if(accepted?.status!=='accepted'||accepted.transactionId!==proof.transactionId){
      errors.push('Final KCC20 accepted history is unavailable.');continue;
    }
    const amount=rawAmount(proof.initialIssueRaw);
    if(amount===0n){errors.push('Final KCC20 has no initial holder output to verify.');continue;}
    if(amount===null){errors.push('Final KCC20 holder amount is invalid.');continue;}
    let holder,addressObject,originalAbsent=false;
    try{
      const owner=new k.PublicKey(candidate.request.publicKey);
      let ownerHex;
      try{const x=owner.toXOnlyPublicKey();try{ownerHex=x.toString().toLowerCase();}finally{x.free();}}finally{owner.free();}
      holder=compiledProgram(k,artifact,'holder',ownerHex,BigInt(proof.maxSupplyRaw),amount,
        Uint8Array.from(proof.extensionCommitmentHex.match(/../g),pair=>parseInt(pair,16)));
      const script=holder.scriptPublicKey.toJSON();
      addressObject=k.addressFromScriptPublicKey(holder.scriptPublicKey,networkId);
      const holderAddress=addressObject?.toString();
      const safe=JSON.parse(candidate.result.transactions[0]);
      const expected=safe.outputs?.[1];
      if(!holderAddress||!expected||expected.scriptPublicKey!=='0000'+script.script||
        expected.covenant?.covenantId!==id||expected.covenant.authorizingInput!==0)throw Error('Final KCC20 holder state differs.');
      const rpc=await rpcPool.get(network);
      const response=await bounded(()=>rpc.getUtxosByAddresses({addresses:[holderAddress]}));
      if(!Array.isArray(response?.entries))throw Error('Final KCC20 UTXO response is unavailable.');
      const matches=response.entries.filter(entry=>{
        const point=publicFields(entry?.outpoint);
        return point?.transactionId===proof.transactionId&&point.index===1;
      });
      if(matches.length===0){originalAbsent=true;throw Error('Final KCC20 original holder is not current.');}
      if(matches.length!==1)throw Error('Final KCC20 original holder is ambiguous.');
      const entry=matches[0],actual=publicFields(entry.scriptPublicKey),covenant=entry.entry?.covenantId;
      if(entry.isCoinbase!==false||String(entry.amount)!==expected.value||actual?.version!==script.version||
        actual.script!==script.script||String(covenant)!==id)throw Error('Final KCC20 original holder differs from the public chain.');
      row.amountRaw=amount.toString();row.amount=human(amount,proof.decimals);row.verification='live-original-holder';
      const daa=String(entry.blockDaaScore);
      if(/^(0|[1-9][0-9]*)$/.test(daa))sources.push({assetCovenantId:id,network,walletId,address,publicKey,
        holder:{outpoint:{transactionId:proof.transactionId,index:1},carrierSompi:expected.value,
          amountRaw:amount.toString(),ownerHex,extensionCommitmentHex:proof.extensionCommitmentHex,
          scriptPublicKey:expected.scriptPublicKey,covenantId:id,blockDaaScore:daa,isCoinbase:false}});
    }catch{
      if(originalAbsent)absentOriginals.push(id);
      errors.push(`Final KCC20 original holder is unavailable or changed (${id}).`);
    }
    finally{addressObject?.free();holder?.scriptPublicKey.free();}
  }
  return {rows,errors,sources,absentOriginals};
}

// Saved transfers identify candidate successor scripts for wallets on this Mac.
// Every candidate still needs exact accepted history and an exact live outpoint.
export async function readKnownKcc20Holdings(args){
  const base=await readAcceptedKcc20DeployHoldings(args);
  const {k,journal,rpcPool,artifactBytes,network,walletId,address,publicKey,
    now=Date.now(),recoveryFetch=globalThis.fetch,operations=[]}=args;
  if(!Array.isArray(operations)||operations.length>200)throw Error('Final KCC20 local history is unavailable.');
  const issueRows=journal.list().filter(row=>deployCandidateStatus.has(row?.status)&&row.result&&
    row.request?.profile===KCC20_ISSUE_PROFILE&&row.request.network===network);
  const burnRows=journal.list().filter(row=>deployCandidateStatus.has(row?.status)&&row.result&&
    row.request?.profile===KCC20_BURN_PROFILE&&row.request.network===network&&row.request.source===address);
  if(!operations.length&&!issueRows.length&&!burnRows.length)return base;
  if(typeof address!=='string'||address.length>100||!k.Address.validate(address))throw Error('Final KCC20 public owner is unavailable.');
  const selectedAddress=new k.Address(address);
  let selectedHex;
  try{
    if(selectedAddress.version!=='PubKey'||selectedAddress.prefix!==(network==='mainnet'?'kaspa':'kaspatest'))
      throw Error('Final KCC20 public owner is unavailable.');
    const owner=k.XOnlyPublicKey.fromAddress(selectedAddress);
    try{selectedHex=owner.toString().toLowerCase();}finally{owner.free();}
  }finally{selectedAddress.free();}
  if(publicKey!=null){
    const owner=new k.PublicKey(publicKey),ownerAddress=owner.toAddress(network==='mainnet'?'mainnet':'testnet-10');
    try{if(ownerAddress.toString()!==address)return base;}
    finally{ownerAddress.free();owner.free();}
  }
  const artifact=await loadPinnedKcc20Artifact(artifactBytes),networkId=network==='mainnet'?'mainnet':'testnet-10';
  const known=new Map(base.rows.map(row=>[row.assetCovenantId,row]));
  const sources=[...base.sources],errors=[...base.errors],spent=new Set(),knownCandidates=new Map(),fullOutflows=new Set(),verifiedAbsentSuccessors=new Set();
  const originalOutpoints=new Map(),originalHolders=new Set(),zeroPremint=new Set(),metadata=new Map(),conflicts=new Set(),uncertain=new Set();
  const remember=(id,key)=>{
    if(!knownCandidates.has(id))knownCandidates.set(id,new Set());
    knownCandidates.get(id).add(key);
  };
  const deploys=journal.list().filter(row=>deployCandidateStatus.has(row?.status)&&row.result&&
    row.request?.profile===KCC20_DEPLOY_PROFILE&&row.request.network===network);
  // Resolve accepted Burn or cancellation inputs before older Issue/Send candidates.
  // Otherwise an earlier consumed lot could incorrectly poison a valid remainder.
  const acceptedBurns=new Map();
  for(const row of burnRows.slice(0,100)){
    let proof;
    try{
      proof=await inspectKcc20BurnRequest(k,row.request,artifactBytes,{now,allowExpired:true});
      await verifyKcc20BurnResult(k,row.request,row.result,artifactBytes,{now});
      const accepted=await (proof.cancellation?reconcileKcc20Transfer:reconcileKcc20Burn)({k,network,text:row.result.transactions[0],fetchImpl:recoveryFetch});
      if(accepted.status!=='accepted'||accepted.transactionId!==proof.transactionId)continue;
    }catch{continue;}
    acceptedBurns.set(row.request.requestId,proof);
    for(const [i,key] of proof.sourceHolderOutpoints.entries()){
      spent.add(key);remember(proof.assetCovenantId,key);
      if(proof.remainderAmountRaw==='0')fullOutflows.add(key);
      try{
        const rpc=await rpcPool.get(network),response=await bounded(()=>rpc.getUtxosByAddresses({addresses:[proof.sourceHolderAddresses[i]]}));
        if(!Array.isArray(response?.entries))throw Error('Missing Burn source evidence.');
        const points=new Set();
        for(const entry of response.entries){
          const point=entry?.outpoint;
          try{const p=publicFields(point),text=p?.transactionId+':'+p?.index;
            if(!ID.test(p?.transactionId)||!Number.isInteger(p?.index)||p.index<0||p.index>0xffffffff||points.has(text))throw Error('Invalid Burn source evidence.');
            points.add(text);
          }finally{point?.free?.();}
        }
        if(points.has(key))throw Error('Accepted Burn source remains live.');
        verifiedAbsentSuccessors.add(key);
      }catch{uncertain.add(proof.assetCovenantId);errors.push('Final KCC20 spent source absence could not be verified.');}
    }
  }
  for(const deploy of [...deploys,...issueRows,...burnRows].slice(0,200)){

    const issue=deploy.request.profile===KCC20_ISSUE_PROFILE,burn=deploy.request.profile===KCC20_BURN_PROFILE;
    let proof;
    try{
      if(burn){proof=acceptedBurns.get(deploy.request.requestId);if(!proof)continue;}else{
      proof=await (issue?inspectKcc20IssueRequest:inspectKcc20DeployRequest)(k,deploy.request,artifactBytes,{now,allowExpired:true});
      await (issue?verifyKcc20IssueResult:verifyKcc20DeployResult)(k,deploy.request,deploy.result,artifactBytes,{now});
      const accepted=await (issue?reconcileKcc20Issue:reconcileKcc20Deploy)({k,network,text:deploy.result.transactions[0],fetchImpl:recoveryFetch});
      if(accepted.status!=='accepted'||accepted.transactionId!==proof.transactionId)continue;}
    }catch{continue;}
    const id=proof.assetCovenantId;
    const facts=JSON.stringify([proof.name,proof.symbol,proof.decimals,burn?(metadata.has(id)?JSON.parse(metadata.get(id))[3]:null):proof.maxSupplyRaw,proof.policyHash,proof.extensionCommitmentHex]);
    if(metadata.has(id)&&metadata.get(id)!==facts){conflicts.add(id);errors.push('Known Final KCC20 metadata conflicts.');continue;}
    metadata.set(id,facts);
    if(!issue&&!burn&&deploy.owner===walletId&&deploy.request.source===address&&rawAmount(proof.initialIssueRaw)>0n){
      remember(id,proof.transactionId+':1');originalHolders.add(id);originalOutpoints.set(id,proof.transactionId+':1');
    }
    if(!issue&&!burn&&deploy.owner===walletId&&deploy.request.source===address&&rawAmount(proof.initialIssueRaw)===0n)zeroPremint.add(id);
    const matching=operations.filter(op=>op?.intent?.network===network&&op.intent.token==='KCC20:'+id&&
      op.build?.sourceProof?.assetCovenantId===id&&op.phases?.kcc20_submit?.transaction&&
      op.phases?.kcc20_submit?.transaction===op.phases?.kcc20_signed?.transaction);
    const makerLocks=operations.filter(op=>op?.intent?.network===network&&op.intent.token==='KCC20:'+id&&
      op.intent.walletId===walletId&&op.intent.address===address&&
      op.build?.stage==='kcc20_open_maker_public_build'&&op.build.sourceProof?.assetCovenantId===id&&
      op.phases?.kcc20_open_maker_submit?.transaction&&
      op.phases.kcc20_open_maker_submit.transaction===op.phases?.kcc20_open_maker_signed?.transaction);
    const buyerClaims=operations.filter(op=>op?.intent?.network===network&&op.intent.token==='KCC20:'+id&&
      op.intent.walletId===walletId&&op.intent.address===address&&op.intent.recipientAddress===address&&
      op.build?.stage==='kcc20_open_claim_public_build'&&op.build.assetCovenantId===id&&
      op.build.plan?.recipientAddress===address&&op.build.plan.assetCovenantId===id&&
      op.phases?.kcc20_open_spend_submit?.branch==='claim'&&op.phases.kcc20_open_spend_submit.transaction&&
      op.phases.kcc20_open_spend_submit.transaction===op.phases?.kcc20_open_spend_signed?.transaction);
    const makerRefunds=operations.filter(op=>op?.intent?.network===network&&op.intent.token==='KCC20:'+id&&
      op.intent.walletId===walletId&&op.intent.address===address&&
      op.build?.stage==='kcc20_open_refund_public_build'&&op.build.assetCovenantId===id&&
      op.phases?.kcc20_open_spend_submit?.branch==='refund'&&op.phases.kcc20_open_spend_submit.transaction&&
      op.phases.kcc20_open_spend_submit.transaction===op.phases?.kcc20_open_spend_signed?.transaction);
    const verifiedMakerLocks=new Map();
    const candidates=[];
    if(issue&&proof.recipientAddress===address){
      const safe=JSON.parse(deploy.result.transactions[0]),output=safe.outputs[1];
      remember(id,proof.transactionId+':1');
      candidates.push({transactionId:proof.transactionId,index:1,carrierSompi:output.value,issue:true,
        state:{amountRaw:proof.issueAmountRaw,ownerHex:proof.recipientOwnerHex,extensionCommitmentHex:proof.extensionCommitmentHex,
          scriptPublicKey:output.scriptPublicKey,covenantId:id,authorizingInput:0}});
    }
    if(burn&&proof.remainderAmountRaw!=='0'){
      const output=JSON.parse(deploy.result.transactions[0]).outputs[0];remember(id,proof.transactionId+':0');
      candidates.push({transactionId:proof.transactionId,index:0,carrierSompi:output.value,issue:true,
        state:{amountRaw:proof.remainderAmountRaw,ownerHex:proof.ownerHex,extensionCommitmentHex:proof.extensionCommitmentHex,
          scriptPublicKey:output.scriptPublicKey,covenantId:id,authorizingInput:0}});
    }
    if(!matching.length&&!makerLocks.length&&!buyerClaims.length&&!candidates.length&&!burn)continue;
    for(const op of matching){
      const text=op.phases.kcc20_submit.transaction;
      let safe;
      try{
        safe=JSON.parse(text);
        if(safe.id!==op.phases.kcc20_submit.transactionId||!Array.isArray(safe.inputs)||safe.inputs.length<2||safe.inputs.length>9||
          safe.inputs[0].utxo?.covenantId!==id||safe.inputs.slice(1).some(input=>input.utxo?.covenantId!==null)||
          safe.inputs[0].transactionId!==op.build.sourceProof.holder.outpoint.transactionId||
          safe.inputs[0].index!==op.build.sourceProof.holder.outpoint.index||
          safe.outputs?.length!==op.build.tokenOutputs.length+1||
          ![1,2].includes(op.build.tokenOutputs.length))continue;
        const accepted=await reconcileKcc20Transfer({k,network,text,fetchImpl:recoveryFetch});
        if(accepted.status!=='accepted'||accepted.transactionId!==safe.id)continue;
        const next=op.build.tokenOutputs;
        if(next.some((state,index)=>state.covenantId!==id||state.authorizingInput!==0||
          safe.outputs[index]?.scriptPublicKey!==state.scriptPublicKey||
          safe.outputs[index]?.covenant?.covenantId!==id||
          safe.outputs[index]?.covenant?.authorizingInput!==0))continue;
        const spentKey=safe.inputs[0].transactionId+':'+safe.inputs[0].index;
        spent.add(spentKey);
        const fullAmount=rawAmount(op.intent.amount);
        if(next.length===1&&next[0].ownerHex!==selectedHex&&
          fullAmount!==null&&fullAmount===rawAmount(op.build.sourceProof.holder.amountRaw))fullOutflows.add(spentKey);
        for(let index=0;index<next.length;index++)if(next[index].ownerHex===selectedHex){
          remember(id,safe.id+':'+index);
          candidates.push({transactionId:safe.id,index,carrierSompi:safe.outputs[index].value,state:next[index]});
        }
      }catch{continue;}
    }
    for(const op of makerLocks){
      try{
        const text=op.phases.kcc20_open_maker_submit.transaction,safe=JSON.parse(text);
        const holder=op.build.sourceProof.holder,sourceRaw=rawAmount(holder.amountRaw),
          saleRaw=rawAmount(op.intent.amountRaw),changeRaw=sourceRaw!==null&&saleRaw!==null?sourceRaw-saleRaw:-1n;
        if(!ID.test(safe.id)||safe.id!==op.phases.kcc20_open_maker_submit.transactionId||
          sourceRaw===null||saleRaw===null||saleRaw<=0n||changeRaw<0n||
          holder.ownerHex!==selectedHex||holder.extensionCommitmentHex!==proof.extensionCommitmentHex||
          safe.inputs?.[0]?.transactionId!==holder.outpoint.transactionId||
          safe.inputs[0].index!==holder.outpoint.index||safe.inputs[0].utxo?.covenantId!==id||
          safe.inputs[0].utxo.scriptPublicKey!==holder.scriptPublicKey||
          safe.outputs?.length!==(changeRaw?4:3)||safe.outputs[0]?.covenant?.covenantId!==id||
          safe.outputs[0].covenant.authorizingInput!==0||
          safe.outputs[0].scriptPublicKey!==op.build.lockedHolderScriptPublicKey||
          safe.outputs[1]?.covenant!==null||
          safe.outputs[1].scriptPublicKey!==op.build.authorityScriptPublicKey||
          String(safe.outputs[1].value)!==op.intent.authorityCarrierSompi||
          (changeRaw?(op.build.tokenChangeRaw!==changeRaw.toString()||
            safe.outputs[2]?.covenant?.covenantId!==id||safe.outputs[2].covenant.authorizingInput!==0||
            safe.outputs[3]?.covenant!==null):safe.outputs[2]?.covenant!==null))
          throw Error('Changed maker lock.');
        const accepted=await reconcileKcc20OpenMakerLock({k,network,text,fetchImpl:recoveryFetch});
        if(accepted.status!=='accepted'||accepted.transactionId!==safe.id)continue;
        verifiedMakerLocks.set(op.id,{safe,text,amountRaw:op.intent.amountRaw});
        const spentKey=holder.outpoint.transactionId+':'+holder.outpoint.index;
        spent.add(spentKey);remember(id,spentKey);
        if(!changeRaw){fullOutflows.add(spentKey);continue;}
        const remainder=compiledProgram(k,artifact,'holder',selectedHex,changeRaw,changeRaw,
          Uint8Array.from(proof.extensionCommitmentHex.match(/../g),pair=>parseInt(pair,16)));
        try{if(safe.outputs[2].scriptPublicKey!=='0000'+remainder.scriptPublicKey.toJSON().script||
          safe.outputs[2].scriptPublicKey!==op.build.tokenChangeScriptPublicKey||
          safe.outputs[2].value!==safe.outputs[0].value)throw Error('Changed maker remainder.');}
        finally{remainder.scriptPublicKey.free();}
        remember(id,safe.id+':2');
        candidates.push({transactionId:safe.id,index:2,carrierSompi:safe.outputs[2].value,issue:true,
          state:{amountRaw:changeRaw.toString(),ownerHex:selectedHex,
            extensionCommitmentHex:proof.extensionCommitmentHex,
            scriptPublicKey:safe.outputs[2].scriptPublicKey,covenantId:id,authorizingInput:0}});
      }catch{uncertain.add(id);errors.push('A known Final KCC20 maker remainder could not be verified.');}
    }
    for(const op of buyerClaims){
      try{
        const text=op.phases.kcc20_open_spend_submit.transaction,safe=JSON.parse(text),
          amount=rawAmount(op.intent.amountRaw),plan=op.build.plan;
        if(!ID.test(safe.id)||safe.id!==op.phases.kcc20_open_spend_submit.transactionId||
          safe.id!==op.phases.kcc20_open_spend_signed.transactionId||
          amount===null||amount<=0n||op.build.amountRaw!==op.intent.amountRaw||
          op.build.recipientOwnerHex!==selectedHex||
          plan.extensionCommitmentHex!==proof.extensionCommitmentHex||
          safe.inputs?.length<3||safe.inputs.length>10||safe.outputs?.length!==4||
          safe.inputs[0]?.transactionId!==op.build.makerLockTransactionId||
          safe.inputs[0].index!==0||safe.inputs[0].utxo?.covenantId!==id||
          safe.inputs[1]?.transactionId!==op.build.makerLockTransactionId||
          safe.inputs[1].index!==1||safe.inputs[1].utxo?.covenantId!==null||
          safe.outputs[1]?.covenant?.covenantId!==id||
          safe.outputs[1].covenant.authorizingInput!==0||
          safe.outputs[1].scriptPublicKey!==op.build.recipientHolderScriptPublicKey)
          throw Error('Changed buyer claim.');
        const accepted=await reconcileKcc20OpenSpend({k,network,text,branch:'claim',fetchImpl:recoveryFetch});
        if(accepted.status!=='accepted'||accepted.transactionId!==safe.id)continue;
        remember(id,safe.id+':1');
        candidates.push({transactionId:safe.id,index:1,carrierSompi:safe.outputs[1].value,issue:true,
          state:{amountRaw:amount.toString(),ownerHex:selectedHex,
            extensionCommitmentHex:proof.extensionCommitmentHex,
            scriptPublicKey:safe.outputs[1].scriptPublicKey,covenantId:id,authorizingInput:0}});
      }catch{uncertain.add(id);errors.push('A known Final KCC20 buyer claim could not be verified.');}
    }
    const acceptedRefunds=new Map();
    for(const op of makerRefunds){
      const lock=verifiedMakerLocks.get(op.intent.makerOperationId);
      if(!lock)continue;
      try{
        const submitted=op.phases.kcc20_open_spend_submit,signed=op.phases.kcc20_open_spend_signed;
        const text=submitted.transaction,safe=JSON.parse(text),plan=op.build.plan;
        const amount=rawAmount(op.intent.amountRaw),output=safe.outputs?.[0];
        if(!ID.test(safe.id)||safe.id!==submitted.transactionId||safe.id!==signed.transactionId||
          submitted.reviewHash!==signed.reviewHash||
          amount===null||amount<=0n||op.intent.amountRaw!==lock.amountRaw||op.build.amountRaw!==op.intent.amountRaw||
          op.intent.makerLockTransactionId!==lock.safe.id||op.build.makerLockTransactionId!==lock.safe.id||
          plan?.makerLockTransaction!==lock.text||plan.makerAddress!==address||
          plan.extensionCommitmentHex!==proof.extensionCommitmentHex||op.build.recipientOwnerHex!==selectedHex||
          safe.inputs?.length!==2||safe.outputs?.length!==2||
          !safe.inputs.every((input,index)=>{
            const locked=lock.safe.outputs[index];
            return input.transactionId===lock.safe.id&&input.index===index&&
              input.utxo?.amount===locked.value&&input.utxo?.scriptPublicKey===locked.scriptPublicKey&&
              input.utxo?.covenantId===(locked.covenant?.covenantId??null);
          })||output?.covenant?.covenantId!==id||output.covenant.authorizingInput!==0||
          output.scriptPublicKey!==op.build.recipientHolderScriptPublicKey||
          output.value!==lock.safe.outputs[0].value)
          throw Error('Changed maker refund.');
        const accepted=await reconcileKcc20OpenSpend({k,network,text,branch:'refund',fetchImpl:recoveryFetch});
        if(accepted.status!=='accepted'||accepted.transactionId!==safe.id)continue;
        if(acceptedRefunds.has(lock.safe.id)&&acceptedRefunds.get(lock.safe.id)!==safe.id){
          conflicts.add(id);
          errors.push('Final KCC20 refund history conflicts for one maker lock.');
          continue;
        }
        acceptedRefunds.set(lock.safe.id,safe.id);
        remember(id,safe.id+':0');
        candidates.push({transactionId:safe.id,index:0,carrierSompi:output.value,issue:true,
          state:{amountRaw:amount.toString(),ownerHex:selectedHex,
            extensionCommitmentHex:proof.extensionCommitmentHex,scriptPublicKey:output.scriptPublicKey,
            covenantId:id,authorizingInput:0}});
      }catch{uncertain.add(id);errors.push('A known Final KCC20 maker refund could not be verified.');}
    }
    if(!known.has(id))known.set(id,{id:'KCC20:'+id,kind:'kcc20',assetCovenantId:id,
      name:proof.name,symbol:proof.symbol,decimals:proof.decimals,
      amount:null,amountRaw:null,verification:'unavailable'});
    for(const candidate of candidates){
      const key=candidate.transactionId+':'+candidate.index,wasSpent=spent.has(key);
      let program,holderAddress;
      const unavailable=()=>{if(candidate.issue)uncertain.add(id);};
      try{
        const state=candidate.state,raw=rawAmount(state.amountRaw);
        if(raw===null||raw<=0n||state.extensionCommitmentHex!==proof.extensionCommitmentHex){unavailable();continue;}
        const extension=Uint8Array.from(state.extensionCommitmentHex.match(/../g),pair=>parseInt(pair,16));
        program=compiledProgram(k,artifact,'holder',state.ownerHex,raw,raw,extension);
        const expected=program.scriptPublicKey.toJSON();
        if(state.scriptPublicKey!=='0000'+expected.script){unavailable();continue;}
        holderAddress=k.addressFromScriptPublicKey(program.scriptPublicKey,networkId);
        const response=await bounded(async()=>{
          const rpc=await rpcPool.get(network);
          return rpc.getUtxosByAddresses({addresses:[holderAddress.toString()]});
        });
        if(!Array.isArray(response?.entries)){unavailable();continue;}
        const matches=response.entries.filter(entry=>{
          const point=publicFields(entry?.outpoint);
          return point?.transactionId===candidate.transactionId&&point.index===candidate.index;
        });
        if(matches.length===0&&wasSpent){verifiedAbsentSuccessors.add(key);continue;}
        if(wasSpent||matches.length!==1){unavailable();continue;}
        const entry=matches[0],script=publicFields(entry.scriptPublicKey),daa=String(entry.blockDaaScore);
        if(entry.isCoinbase!==false||String(entry.amount)!==String(candidate.carrierSompi)||
          script?.version!==expected.version||script.script!==expected.script||
          String(entry.entry?.covenantId)!==id||!/^(0|[1-9][0-9]*)$/.test(daa)){unavailable();continue;}
        sources.push({assetCovenantId:id,network,walletId,address,publicKey,
          holder:{outpoint:{transactionId:candidate.transactionId,index:candidate.index},
            carrierSompi:String(candidate.carrierSompi),amountRaw:raw.toString(),ownerHex:selectedHex,
            extensionCommitmentHex:state.extensionCommitmentHex,scriptPublicKey:state.scriptPublicKey,
            covenantId:id,blockDaaScore:daa,isCoinbase:false}});
      }catch{if(candidate.issue)uncertain.add(id);errors.push('A known Final KCC20 successor could not be verified.');}
      finally{holderAddress?.free();program?.scriptPublicKey.free();}
    }
  }
  const unique=new Map();
  for(const source of sources){
    const key=source.assetCovenantId+':'+source.holder.outpoint.transactionId+':'+source.holder.outpoint.index;
    const prior=unique.get(key);
    if(prior&&JSON.stringify(Object.entries(prior.holder).sort())!==JSON.stringify(Object.entries(source.holder).sort()))conflicts.add(source.assetCovenantId);
    else unique.set(key,source);
  }
  const current=[...unique.values()].filter(source=>!conflicts.has(source.assetCovenantId)&&!uncertain.has(source.assetCovenantId)&&
    !spent.has(source.holder.outpoint.transactionId+':'+source.holder.outpoint.index));
  const omitted=new Set();
  for(const row of known.values()){
    const held=current.filter(source=>source.assetCovenantId===row.assetCovenantId);
    if(held.length){const total=held.reduce((sum,source)=>sum+BigInt(source.holder.amountRaw),0n);
      row.amountRaw=total.toString();row.amount=human(total,row.decimals);row.verification='live-known-holder';}
    else{
      const candidates=knownCandidates.get(row.assetCovenantId);
      const allSpent=candidates?.size&&[...candidates].every(key=>spent.has(key))&&
        [...candidates].some(key=>fullOutflows.has(key));
      const original=originalHolders.has(row.assetCovenantId);
      const receivedProof=!original&&[...candidates||[]].every(key=>verifiedAbsentSuccessors.has(key));
      if(!conflicts.has(row.assetCovenantId)&&!uncertain.has(row.assetCovenantId)&&allSpent&&(base.absentOriginals.includes(row.assetCovenantId)||receivedProof)){
        omitted.add(row.assetCovenantId);continue;
      }
      row.amountRaw=null;row.amount=null;row.verification='unavailable';
    }
  }
  // Only exact accepted original-spend evidence plus a verified live successor
  // resolves this warning. An absent, changed or offline proof alone cannot.
  const resolvedOriginals=new Set(base.absentOriginals.filter(id=>spent.has(originalOutpoints.get(id))&&
    current.some(source=>source.assetCovenantId===id)));
  let resolvedZeroPremint=[...zeroPremint].filter(id=>omitted.has(id)||rawAmount(known.get(id)?.amountRaw)>0n).length;
  return {rows:[...known.values()].filter(row=>!omitted.has(row.assetCovenantId)),
    errors:errors.filter(message=>{
      if(message==='Final KCC20 has no initial holder output to verify.'&&resolvedZeroPremint>0){resolvedZeroPremint--;return false;}
      return ![...omitted,...resolvedOriginals].some(id=>message===`Final KCC20 original holder is unavailable or changed (${id}).`);
    }),sources:current};
}
