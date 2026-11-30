import {readDStablecoinPricePreview} from './d-stablecoins-price-preview.mjs';
import {fetchAddressQr} from './qr-image.mjs';
import {createPublicRuntime} from './public-runtime.mjs';
import {exactFields,networkKey} from './wallet-registry.mjs';
import {creationBackup} from './creation-backup.mjs';
import {cleanEnvelope} from './signer-core.mjs';
import {readKnownKcc20Holdings} from './kcc20-native-holdings.mjs';
export function selectedSnapshot(list){
 if(!list.activeId)return {mode:'empty',network:list.network,walletId:null,address:null,rows:[],message:'No wallet on this network yet. Use Create a Wallet to create or import one.',errors:[],observedAt:null,coverage:'',hasKeyfile:false,whitelist:[],readOnly:true};
 const w=list.wallets.find(w=>w.id===list.activeId);if(!w)throw Error('Choose a wallet from this network.');
 return {mode:'watch',network:list.network,walletId:w.id,sourceWalletId:w.sourceWalletId||null,address:w.address,rows:[{id:'KAS',name:'KAS',amount:null,decimals:8}],message:'Click Refresh to read public holdings.',errors:[],observedAt:null,coverage:'Public KAS and KRC20 holdings.',readOnly:true};
}
const FIELDS={qr:['op','network','id'],bindRecovered:['op','identity','envelope'],creationBackup:['op','kind','envelope','recovery'],creationBind:['op','identity','envelope'],list:['op','network'],add:['op','network','address'],select:['op','network','id'],remove:['op','network','id'],refresh:['op','network','id'],
 holdings:['op','network','id','section'],
 'd-stablecoin-price-preview':['op','feed'],
 bind:['op','identity','envelope'],whitelist:['op','network','id'],whitelistChange:['op','network','id','address','action'],
 estimate:['op','query'],begin:['op','query'],stage:['op','id','body'],review:['op','review','transactions'],resume:['op','id'],cancel:['op','id'],
 max:['op','network','id'],kcc20Max:['op','network','id','token'],status:['op','network','id'],recheckRecovery:['op','network','id'],copy:['op','network','id'],
 batchLoad:['op','network','id','csv','tokenMeta','amountDisplay'],batchNew:['op','id'],batchNext:['op','id'],batchStatus:['op','network','id'],batchExport:['op','id']};
export function createWalletRuntime({registry,fetchImpl,state,k,chain,broadcast,appJournal=null,rpcPool=null,kcc20ArtifactBytes=null,redeemPilot=null,recoveryFetch=globalThis.fetch,confirm=async()=>false,copy=()=>{},exportFile=async()=>false}){
 const publicRuntime=createPublicRuntime({fetchImpl,testnetBalance:address=>chain.balance('testnet',address)});
 const verifiedStablecoinRows=new Map();
 const stablecoinReads=new Map();
 function selected(network,id){const list=registry.list(network),w=list.wallets.find(w=>w.id===id);if(!w||list.activeId!==id)throw Error('Select the matching local wallet first.');return w;}
 function validAddress(a,n){if(typeof a!=='string'||!k.Address.validate(a)||!a.startsWith(n==='mainnet'?'kaspa:':'kaspatest:'))throw Error('Invalid wallet address or network.');}
 async function readFinalHoldings(list,wallet) {
  if (!state || !k || !appJournal || !rpcPool || !kcc20ArtifactBytes) return {rows:[],errors:[]};
  const coverage = 'Public KAS and KRC20 holdings. Final KCC20 shows live verified holders known from this Desktop Wallet’s Deploy, Issue, Send and Open swap history; externally received tokens may need discovery.';
  try {
   const operations = list.wallets.flatMap(w => state.operations(w.id))
    .filter(op => op?.intent?.token?.startsWith('KCC20:') &&
      (op.phases?.kcc20_submit || op.phases?.kcc20_open_maker_submit ||
       ['claim','refund'].includes(op.phases?.kcc20_open_spend_submit?.branch))).slice(-200);
   const {rows, errors} = await readKnownKcc20Holdings({k,journal:appJournal,rpcPool,artifactBytes:kcc20ArtifactBytes,
    network:list.network,walletId:wallet.id,address:wallet.address,publicKey:state.vault(wallet.id)?.publicKey,
    operations,recoveryFetch});
   return {rows,errors,coverage};
  } catch {
   return {rows:[],errors:['Final KCC20 Holdings are unavailable. Retry Refresh.'],coverage};
  }
 }
 async function readStablecoinHoldings(network,wallet) {
  if(network!=='testnet'||!redeemPilot) return {rows:[],errors:[]};
  const {id,address}=wallet;
  const read=Symbol();
  stablecoinReads.set(id,read);
  try {
   const {rows,incomplete}=await redeemPilot.holdings(address);
   if(stablecoinReads.get(id)===read&&!incomplete) verifiedStablecoinRows.set(id,{rows,observedAt:Date.now()});
   return {rows,errors:incomplete?['D-Stablecoin discovery is incomplete. Showing holdings verified on Testnet-10.']:[]};
  } catch {
   const previous=verifiedStablecoinRows.get(id);
   const rows=previous ? previous.rows.map(row=>({...row,
    verification:'last-verified-d-stablecoin-holder',lastVerifiedAt:previous.observedAt})) : [];
   return {rows,errors:['D-Stablecoin holdings are unavailable. Retry Refresh.']};
  } finally {
   if(stablecoinReads.get(id)===read) stablecoinReads.delete(id);
  }
 }
 return Object.freeze({async execute(q,{guard}={}){
  if(!q||!Object.hasOwn(FIELDS,q.op))throw Error('Unsupported wallet operation.');exactFields(q,FIELDS[q.op]);if(q.network)networkKey(q.network);
  if(q.op==='d-stablecoin-price-preview')return {preview:await readDStablecoinPricePreview(q.feed,{fetchImpl})};
  if (q.op==='holdings') {
   const wallet = selected(q.network,q.id);
   if (k) validAddress(wallet.address,q.network);
   if (q.section==='kcc20') return readFinalHoldings(registry.list(q.network),wallet);
   if (q.section==='d-stablecoins') return readStablecoinHoldings(q.network,wallet);
   return publicRuntime.readHoldingsSection({mode:'watch',network:q.network,address:wallet.address},q.section);
  }
  if(['list','add','select','remove','refresh'].includes(q.op)){
   if(q.op==='add'&&k)validAddress(q.address,q.network);
   if(q.op==='remove'&&state?.vault(q.id))throw Error('This wallet has a saved public identity. Keep it in the list.');
   const list=q.op==='add'?registry.add(q.network,q.address):q.op==='select'?registry.select(q.network,q.id):q.op==='remove'?registry.remove(q.network,q.id):registry.list(q.network);
   let snapshot=selectedSnapshot(list);
   if(q.op==='remove'){verifiedStablecoinRows.delete(q.id);stablecoinReads.delete(q.id);}
   if(q.op==='refresh'){
    if(q.id!==list.activeId)throw Error('Wallet selection changed. Refresh the selected wallet.');
    if(snapshot.mode==='watch'){
     if(k)validAddress(snapshot.address,q.network);
     const wallet = list.wallets.find(row => row.id===list.activeId);
     const [regular, final, stablecoins] = await Promise.all([
      publicRuntime.readSnapshot({mode:'watch',network:q.network,address:wallet.address}),
      readFinalHoldings(list,wallet),readStablecoinHoldings(q.network,wallet),
     ]);
     snapshot = {...regular,walletId:list.activeId,coverage:final.coverage ?? regular.coverage,
      rows:[...regular.rows,...final.rows,...stablecoins.rows],
      errors:[...regular.errors,...final.errors,...stablecoins.errors]};
    }
   }
   if(state&&snapshot.mode==='watch'){
    const v=state.vault(list.activeId);snapshot.sourceWalletId=v?.sourceWalletId||list.wallets.find(w=>w.id===list.activeId)?.sourceWalletId||null;snapshot.hasKeyfile=!!v;
    snapshot.whitelistLoaded=true;snapshot.whitelist=state.whitelist(list.activeId).by_network[q.network].entries;snapshot.operations=chain.status(list.activeId);
   }
   return {list,snapshot};
  }
  if(!state||!k||!chain)throw Error('Wallet capability is unavailable.');
  if(q.op==='qr'){const w=selected(q.network,q.id);validAddress(w.address,q.network);return {image:await fetchAddressQr(w.address,q.network,fetchImpl)};}
  if(q.op==='creationBackup'){const backup=creationBackup(k,q);return {exported:await exportFile(backup.name,backup.text,guard)};}
  if(q.op==='bind'||q.op==='creationBind'||q.op==='bindRecovered'){
   exactFields(q.identity,['sourceWalletId','network','address','publicKey']);const i=q.identity;networkKey(i.network);validAddress(i.address,i.network);
   if(typeof i.publicKey!=='string'||!/^(02|03)[0-9a-f]{64}$/.test(i.publicKey))throw Error('Invalid public key.');
   const pub=new k.PublicKey(i.publicKey),a=pub.toAddress(i.network==='mainnet'?'mainnet':'testnet-10');try{if(a.toString()!==i.address)throw Error('Public identity mismatch.');}finally{a.free();pub.free();}
   const envelope=cleanEnvelope(q.envelope);
   if(q.op==='creationBind'){
    if(envelope.network!==i.network||envelope.wallet_id!==i.sourceWalletId)throw Error('Wallet creation identity mismatch.');
    creationBackup(k,{op:'creationBackup',kind:'keyfile',envelope,recovery:null});
    const existing=registry.list(i.network).wallets.find(w=>w.address===i.address),vault=existing&&state.vault(existing.id);
    if(vault&&vault.sourceWalletId!==i.sourceWalletId)throw Error('Wallet already exists on this Mac. Use its existing keyfile to unlock it; it was not replaced.');
   }
   if(q.op==='bindRecovered'){
    if(envelope.network!==i.network||envelope.wallet_id!==i.sourceWalletId)throw Error('Wallet recovery identity mismatch.');
    const wallets=registry.list(i.network).wallets;
    const known=wallets.find(w=>(state.vault(w.id)?.sourceWalletId||w.sourceWalletId)===i.sourceWalletId);
    if(known&&known.address!==i.address)throw Error('Recovery passphrase does not match this wallet’s saved address. Enter the original passphrase.');
    const existing=wallets.find(w=>w.address===i.address),vault=existing&&state.vault(existing.id);
    if(vault&&vault.sourceWalletId!==i.sourceWalletId)throw Error('This address already has a different saved wallet identity. Existing keyfile preserved.');
    if(!await confirm({title:'Confirm recovered OMA wallet',message:'Does this match your original wallet address?',detail:`Network: ${i.network}\nWallet ID: ${i.sourceWalletId}\nAddress: ${i.address}\n${known?'The address matches this Mac’s saved public wallet record.':'Compare this address with your original wallet before importing. A recovery file cannot verify the passphrase on its own; a different passphrase produces a different address.'}\nApprove to save only the public wallet identity on this Mac. Keep the recovery file; it is required to unlock again.`}))throw Error('Wallet recovery import cancelled. Existing wallets were preserved.');
   }
   guard?.();
   const list=registry.add(i.network,i.address);state.bind(list.activeId,i,envelope);return {list,snapshot:selectedSnapshot(list)};
  }
  if(['whitelist','whitelistChange','max','kcc20Max','status','copy','batchLoad','batchStatus'].includes(q.op))selected(q.network,q.id);
  if(q.op==='whitelist')return {whitelist:state.whitelist(q.id).by_network[q.network].entries};
  if(q.op==='whitelistChange'){
   validAddress(q.address,q.network);if(!['add','remove'].includes(q.action))throw Error('Invalid whitelist action.');
   if(!await confirm({title:'Change local send whitelist',message:`${q.action==='add'?'Add':'Remove'} this ${q.network} recipient?`,detail:q.address+'\nThe existing OMA 24-hour delay applies.'}))throw Error('Whitelist change cancelled.');
   return {whitelist:state.changeWhitelist(q.id,q.network,q.address,q.action).by_network[q.network].entries};
  }
  if(q.op==='estimate')return {estimate:await chain.estimate(q.query)};
  if(q.op==='begin')return {intent:await chain.begin(q.query)};
  if(q.op==='stage'){
   if(q.body?.stage==='kcc20_submit_once'){
    const op=state.operation(q.id);
    if(!op?.intent?.token?.startsWith('KCC20:')||op.status!=='signed'||
      op.phases?.kcc20_signed?.status!=='signed')throw Error('Final KCC20 signed result is unavailable.');
    if(q.body.token!==op.intent.token||q.body.to!==op.intent.to||q.body.amount!==op.intent.amount)
     throw Error('Final KCC20 submission request changed.');
    const wallet=selected(op.intent.network,op.intent.walletId);
    if(wallet.address!==op.intent.address)throw Error('Final KCC20 wallet identity changed.');
   }
   return {result:await chain.stage(q.id,q.body)};
  }
  if(q.op==='review')return {result:await chain.review(q.review,q.transactions)};
  if(q.op==='resume')return {intent:chain.resume(q.id)};
  if(q.op==='cancel'){chain.cancel(q.id);return {};}
  if(q.op==='max')return {amountSompi:await chain.max(q.network,q.id)};
  if(q.op==='kcc20Max')return {amountRaw:await chain.kcc20Max(q.network,q.id,q.token)};
  if(q.op==='status')return {operations:chain.status(q.id),openRecovery:chain.openRecovery?.(q.id)??[]};
  if(q.op==='recheckRecovery'){
   selected(q.network,q.id);
   await chain.recheckUnresolved(q.id);
   return {openRecovery:chain.openRecovery(q.id)};
  }
  if(q.op==='copy'){copy(selected(q.network,q.id).address);return {copied:true};}
  if(q.op==='batchLoad')return {batch:await broadcast.load(q)};
  if(q.op==='batchNew')return {batch:await broadcast.newCampaign(q.id)};
  if(q.op==='batchNext')return await broadcast.next(q.id);
  if(q.op==='batchStatus')return {batches:broadcast.list(q.id)};
  if(q.op==='batchExport')return {exported:await exportFile('OMA-broadcast-results.json',JSON.stringify(broadcast.get(q.id),null,2)+'\n')};
 }});
}
