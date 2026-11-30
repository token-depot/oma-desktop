import {installOmaQR} from './engine/wallet-qr.mjs';
import {SKINS} from './appearance-policy.mjs';
import engine from './engine/send-engine.mjs';
import {analyzeOpenSwapRequest} from './open-maker-analyzer.mjs';
import {dStablecoinSwapFamily} from './d-stablecoins-request.mjs';
const $=id=>document.getElementById(id),api=async q=>{const r=await window.omaDesktop.wallet(q);if(!r.ok)throw Error(r.error||'Wallet operation failed.');return r;};
let list=null,snapshot=null,generation=0,working=false,unlocked=null,maxMode=false,batch=null,selectedSlotKey=null;
let analyzedOfferKey='';
let homeDosPublishReady=false;
const signerSlots=new Map();
function label(row, ticker, assetId) {
 if (row.id === 'KAS') return 'KAS';
 const type = row.kind === 'kcc20' ? 'KCC20' : row.kind === 'd-stablecoin' ? 'D-STABL' : 'KRC20';
 const shortId = assetId ? `${assetId.slice(0, 8)}…${assetId.slice(-6)}` : '—';
 return `${ticker || '—'} - ${type} - ${shortId}`;
}
const publicSelection=()=>!!list?.activeId;
const finalKcc20Selected=()=>$('tokenSelect').value.startsWith('KCC20:');
const dStablecoinSelected=()=>$('tokenSelect').value.startsWith('D-STABLECOIN:');
const canSwapDStablecoin=row=>list?.network==='testnet'&&row?.id.startsWith('D-STABLECOIN:')&&
 row.verification==='live-d-stablecoin-holder'&&!!dStablecoinSwapFamily(row.id.slice('D-STABLECOIN:'.length));
const ctx=()=>({network:list.network,id:list.activeId});
const units=(v,d=8)=>{const n=BigInt(v),s=10n**BigInt(d),f=(n%s).toString().padStart(d,'0').replace(/0+$/,'');return (n/s).toString()+(f?'.'+f:'');};
function message(text){$('previewStatus').textContent=text;}
const swapAmount=()=>$('wAmt').value.trim().replace(/^\.(?=\d)/,'0.');
function controls(){
 redeemControls();
 const selectedRow = snapshot?.rows?.find(row => row.id === $('tokenSelect').value);
 const unavailableSwap=selectedRow?.kind==='d-stablecoin'&&!canSwapDStablecoin(selectedRow);
 const offeredAmount=swapAmount();
 $('sendPriorityOptions').hidden=!dStablecoinSelected();
 $('sendComparePriority').disabled=working;
 for(const id of ['networkSelect','walletSelect','btnCreateWalletMenu','btnRefresh','btnMax','btnSend','btnWhitelistAdd','btnWhitelistRefresh','btnBulkHelperLoad','btnBulkHelperExecute','btnBulkHelperClear','btnFeeEstimate','btnCopyAddress','btnAddressQr','btnBatchNew','btnBatchExport'])$(id).disabled=working;
 if(!working){for(const id of ['btnMax','btnSend','btnWhitelistAdd','btnWhitelistRefresh','btnFeeEstimate','btnCopyAddress','btnAddressQr','btnBatchNew','btnBatchExport'])$(id).disabled=!publicSelection();
 $('btnSend').disabled=!unlocked||!publicSelection()||selectedRow?.kind==='kcc20'&&
  (selectedRow.amount===null||!selectedRow.verification?.startsWith('live-'));
 $('btnBulkHelperExecute').disabled=!unlocked||!batch||batch.status==='complete'||finalKcc20Selected()||dStablecoinSelected();}
 for(const b of $('appRequestList').querySelectorAll('button'))b.disabled=working;
 $('automaticAppRequests').disabled=working;$('appConnectionRestart').disabled=working;
 $('appRequestsMore').disabled=working||!publicSelection();
 for(const id of ['appIdentityExport','appRequestLoad','appRequestsRefresh'])$(id).disabled=working||!publicSelection();
 for(const b of $('operationList').querySelectorAll('button'))b.disabled=working;
 for(const b of $('whitelistBody').querySelectorAll('button'))b.disabled=working||b.dataset.removed==='true';
 $('btnBatchExport').disabled=working||!batch;
 $('btnBatchNew').disabled=working||!batch||batch.status!=='complete';
 $('btnBulkHelperLoad').disabled ||=finalKcc20Selected()||dStablecoinSelected();
 $('btnSwaps').disabled=working||!publicSelection()||!snapshot?.hasKeyfile||
  (finalKcc20Selected()&&!snapshot?.rows?.find(row=>row.id===$('tokenSelect').value)?.verification?.startsWith('live-'))||
  (!unavailableSwap&&$('tokenSelect').value!=='KAS'&&(!/^\d+(\.\d+)?$/.test(offeredAmount)||!/[1-9]/.test(offeredAmount)));
 for(const id of ['openOfferAnalyze','openOfferResume'])$(id).disabled=working||!unlocked;
 for(const id of ['walletVaultActionReview','walletVaultActionCancel','walletVaultActionAmount'])$(id).disabled=working;
 $('openOfferAnalyze').disabled ||=openOfferInput?.kind==='kas'||openOfferInput?.unavailable;
 $('openOfferMake').disabled=working||!unlocked||!analyzedOfferKey;
 $('openOfferUnlock').hidden=!!unlocked;
 $('openOfferUnlock').disabled=working;
 $('btnKeyfileUnlock').disabled=working||!publicSelection()||!!unlocked;
 $('btnKeyfileClear').disabled=working||!unlocked;
 for(const button of $('openOfferQueue').querySelectorAll('button'))button.disabled=working||
  (button.dataset.offerAction==='publish'?button.dataset.lockPending==='true'||!connectedForPublish(button.dataset.offerMode,button.dataset.sellSymbol):!unlocked);
 $('walletSelect').disabled=working||!list?.wallets.length;
 $('keyfileStatus').textContent=unlocked?'Unlocked':publicSelection()?'Locked':'';
}
function refreshSignerState(wallets){
 signerSlots.clear();
 for(const wallet of wallets)signerSlots.set(wallet.id,wallet.identity);
 unlocked=signerSlots.get(selectedSlotKey)||null;
 controls();
}
function forgetSigner(key){
 signerSlots.delete(key);
 if(key===selectedSlotKey)unlocked=null;
 controls();
}
function signerFor(network,address){
 for(const [id,identity] of signerSlots)if(identity.network===network&&identity.address===address)return id;
 return null;
}
async function signerApi(query){
 const reply=await window.omaDesktop.signer(query);
 if(!reply.ok)throw Error(reply.error||'Local signing failed.');
 return reply.result;
}
function signCommandFor(walletId,op,payload){
 if(!walletId)throw Error('Wallet is locked.');
 if(op==='status')return signerApi({op,walletId});
 const operationId=op==='signApp'?payload.request.requestId:payload.id;
 return signerApi({op,walletId,operationId});
}
const signCommand=(op,payload)=>signCommandFor(selectedSlotKey,op,payload);
async function refreshAfterCredentialChange(result){
 const network=list?.network;
 const previous=snapshot,preferredAsset=$('tokenSelect').value;
 const listed=await api({op:'list',network:result.network});
 const sameWallet=listed.list.activeId===previous?.walletId&&listed.list.network===network;
 if(sameWallet){
  const {rows,errors,coverage,observedAt}=previous;
  Object.assign(listed.snapshot,{rows,errors,coverage,observedAt});
 }else{
  batch=null;showBatch(null);resetAmount();
 }
 render(listed,sameWallet?preferredAsset:'KAS');
 await operations().catch(()=>{});
 refreshVisibleHoldings();
 message(result.kind==='created'?'Wallet created. Use Unlock Wallet to choose its keyfile.':'Unlocked');
}
async function openWalletCredentials(mode){
 const network=list?.network||'mainnet',walletId=list?.activeId??null;
 const reply=await window.omaDesktop.credentials({mode,network,walletId});
 if(!reply.ok)throw Error(reply.error||'Wallet credentials could not open.');
 if(reply.result)await refreshAfterCredentialChange(reply.result);
}
function showWhitelist(rows=[]){
 $('whitelistBody').replaceChildren();for(const row of rows){const tr=document.createElement('tr');for(const value of [row.address,new Date(row.added_at).toLocaleString(),row.removed_at?new Date(row.removed_at).toLocaleString():'—']){const td=document.createElement('td');td.textContent=value;tr.append(td);}const td=document.createElement('td'),b=document.createElement('button');b.textContent=row.removed_at?'Removing':'Remove';b.dataset.removed=String(!!row.removed_at);b.disabled=!!row.removed_at||working;b.addEventListener('click',()=>action(async()=>showWhitelist((await api({op:'whitelistChange',...ctx(),address:row.address,action:'remove'})).whitelist)));td.append(b);tr.append(td);$('whitelistBody').append(tr);}
 if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=4;td.textContent=publicSelection()?'No local whitelist addresses':'Import a wallet first';tr.append(td);$('whitelistBody').append(tr);}
 $('whitelistMsg').textContent='Loaded · local to this Mac';
}
function render(r,preferredAsset){
 if (r.applicationVersion) $('previewModeLabel').textContent='OMA DESKTOP WALLET '+r.applicationVersion;
 const walletChanged=list?.network!==r.list.network||list?.activeId!==r.list.activeId;
 if(walletChanged){resetArchiveHistory();clearVaults(r.list.activeId
  ? 'Verifying vaults and KAS locks…' : 'Select a wallet to see its vaults and saved KAS locks.');}
 list=r.list;snapshot=r.snapshot;selectedSlotKey=list.activeId;unlocked=signerSlots.get(selectedSlotKey)||null;$('walletIdHeader').textContent='Wallet ID: '+(snapshot.sourceWalletId||snapshot.walletId||'Import a wallet');$('networkSelect').value=list.network;$('networkNote').textContent=list.network==='mainnet'?'mainnet':'testnet-10';$('whitelistActiveNetwork').textContent=$('networkNote').textContent;
 void refreshHomeDos();
 $('walletSelect').replaceChildren();if(!list.wallets.length)$('walletSelect').add(new Option('No wallets on this network — import a wallet',''));
 for(const w of list.wallets)$('walletSelect').add(new Option(w.address.length>22?w.address.slice(0,12)+'…'+w.address.slice(-8):w.address,w.id));$('walletSelect').value=list.activeId||'';
 $('wAddress').textContent=snapshot.address||'Import your OMA recovery file or keyfile,';
 message([snapshot.message,snapshot.coverage,...(snapshot.errors||[])].filter(Boolean).join(' '));
 renderHoldings(preferredAsset);
 showWhitelist(snapshot.whitelist||[]);controls();renderConnectionSummary();
 if(walletChanged&&$('appRequestHistory').open)void refreshAppRequests().catch(()=>{});
}
function renderHoldings(preferredAsset){
 const previous=preferredAsset??$('tokenSelect').value;$('tokenSelect').replaceChildren();$('assetsBody').replaceChildren();
 for(const row of snapshot.rows){
  const available=row.amount!=null&&row.amount!=='Unavailable';
  const dStablecoin=row.kind==='d-stablecoin';
  const selectable=(available||row.id==='KAS')&&(!dStablecoin||row.verification==='live-d-stablecoin-holder');
  const caName=row.ca&&typeof row.name==='string'&&row.name.trim()&&row.name.trim()!=='CA'?row.name.trim():'—';
  const covenantToken=row.kind==='kcc20'||dStablecoin;
  const symbol=covenantToken?row.symbol:row.id==='KAS'?'KAS':row.ca?caName:row.id;
  const assetId = covenantToken ? row.assetCovenantId : row.ca;
  if (selectable) $('tokenSelect').add(new Option(label(row, symbol, assetId), row.id));
  if(!available)continue;
  const tr=document.createElement('tr'),iconCell=document.createElement('td'),icon=document.createElement('img');
  icon.src=row.id==='KAS'?'/static/icon/kas.png':'/static/icon/TD_Icon.png';
  icon.alt=row.id==='KAS'?'KAS icon':'Token Depot default icon';icon.className='asset-icon';icon.width=24;icon.height=24;icon.loading='lazy';
  iconCell.className='asset-icon-cell';iconCell.append(icon);tr.append(iconCell);
  const name=covenantToken?row.name:row.id==='KAS'?'Kaspa':caName;
  const lastVerified=row.verification==='last-verified-d-stablecoin-holder';
  const balance=lastVerified?row.amount+' · last verified':row.amount;
  for(const [className,text] of [['asset-symbol-cell',symbol],['asset-balance-cell',balance],['asset-name-cell',name]]){
   const td=document.createElement('td');td.className=className;td.textContent=text;tr.append(td);
   if(lastVerified&&className==='asset-balance-cell')td.title=new Date(row.lastVerifiedAt).toLocaleString();
  }
  const idCell=document.createElement('td');
  idCell.className='asset-id-cell';
  idCell.textContent=assetId||'—';
  if(assetId)idCell.title=dStablecoin?'D-Stablecoin family covenant ID':covenantToken?'KCC20 asset covenant ID':'KRC20 contract address';
  tr.append(idCell);
  if(selectable)tr.addEventListener('click',()=>{if(!working){$('tokenSelect').value=row.id;resetAmount();}});
  $('assetsBody').append(tr);
 }
 if(Array.from($('tokenSelect').options).some(option=>option.value===previous))$('tokenSelect').value=previous;
 else if(previous&&previous!=='KAS'){$('wAmt').value='';resetAmount();}
 $('lastUpdated').textContent=snapshot.observedAt?new Date(snapshot.observedAt).toLocaleTimeString()+' · Public holdings':'Not refreshed';
 $('lastUpdated').title=(snapshot.errors||[]).join(' ');
}
let vaultsGeneration=0;

function clearVaults(message) {
 ++vaultsGeneration;
 $('vaultsBody').replaceChildren();
 $('vaultsTableWrap').hidden=true;
 $('vaultsStatus').textContent=message;
}

function renderVaults(vaults,locks,status,{preview=false}={}){
 const rows=[
  ...vaults.map(vault=>[vault.symbol+' vault',units(vault.reserveSompi)+' KAS',
   units(vault.debtRaw,vault.decimals)+' '+vault.symbol,vault.vaultId]),
  ...locks.map(lock=>[lock.name,units(lock.amountSompi)+' KAS','—',lock.outpoint]),
 ];
 const body=$('vaultsBody');
 body.replaceChildren();
 for (const [index,row] of rows.entries()) {
  const tr=document.createElement('tr');
  for (const text of row) {
   const td=document.createElement('td');
   td.textContent=text;
   tr.append(td);
  }
  const actions=document.createElement('td');
  const vault=vaults[index];
  if (vault && !preview && list.network==='testnet') {
   const addButton=(label,stage)=>{
    const button=document.createElement('button');
    button.type='button';
    button.className='secondary';
    button.textContent=label;
    button.addEventListener('click',()=>openWalletVaultAction(vault,stage));
    actions.append(button);
   };
   addButton('Add KAS','add-collateral');
   if (vault.debtRaw==='0') addButton('Close vault','close');
  } else actions.textContent='—';
  tr.append(actions);
  body.append(tr);
 }
 $('vaultsTableWrap').hidden=!rows.length;
 $('vaultsStatus').textContent=status||(rows.length
  ? 'Covenant Tools locks are shown from this device’s saved receipts.'
  : 'No open vaults or locally saved KAS locks were verified.');
}

async function refreshVaults() {
 if (!publicSelection()) return;
 const selected=ctx();
 clearVaults('Verifying vaults and KAS locks…');
 const ticket=vaultsGeneration;
 const current=()=>ticket===vaultsGeneration&&list?.activeId===selected.id&&list.network===selected.network;
 let finished=false,liveChecked=false;
 if(selected.network==='testnet'){
  void appApi({op:'wallet-vaults-preview',...selected}).then(({vaults,verifiedAt})=>{
   if(current()&&!finished&&!liveChecked&&vaults.length){
    const stamp=new Date(verifiedAt).toLocaleString();
    renderVaults(vaults,[],'Last verified '+stamp+' · Checking Testnet-10…',{preview:true});
   }
  }).catch(()=>{});
  void appApi({op:'wallet-vaults-dkd1',...selected}).then(({vaults})=>{
   if(!current()||finished)return;
   liveChecked=true;
   renderVaults(vaults,[],vaults.length
    ? 'DKD1 verified. Checking other vaults and saved KAS locks…'
    : 'Checking other vaults and saved KAS locks…');
  }).catch(()=>{});
 }
 try {
  const {vaults,locks,errors}=await appApi({op:'wallet-vaults',...selected});
  if(current())renderVaults(vaults,locks,errors.join(' '));
 } catch {
  if(current()){
   if(liveChecked&&!$('vaultsTableWrap').hidden)
    $('vaultsStatus').textContent='DKD1 verified. The full vault list is temporarily unavailable.';
   else clearVaults('Vaults could not be verified. Use Refresh to try again.');
  }
 } finally {
  finished=true;
 }
}

async function view(q,preferredAsset){const ticket=++generation,selectedAsset=preferredAsset??$('tokenSelect').value;if(q.op!=='refresh'){closeAddressQr();batch=null;showBatch(null);$('sendComparePriority').checked=false;resetAmount();}
 if(q.op!=='refresh'){
  clearVaults('Updating the wallet selection…');
  $('assetsBody').replaceChildren();$('tokenSelect').replaceChildren();
 }
 $('lastUpdated').textContent='Loading…';
 try{const r=await api(q);if(ticket===generation){render(r,q.op==='refresh'?selectedAsset:'KAS');if(q.op==='refresh')void refreshVaults();if(publicSelection())await operations();}return r;}
 catch(e){if(ticket===generation&&list&&snapshot){
  render({list,snapshot:{...snapshot,rows:[{id:'KAS',name:'KAS',amount:null,decimals:8}],observedAt:null,message:'Holdings unavailable. Retry Refresh.',errors:[]}});
  if(q.op!=='refresh')void refreshVaults();
 }throw e;}
}
const holdingsLabels = {kas:'KAS',krc20:'KRC20',kcc20:'Final KCC20','d-stablecoins':'D-Stablecoin'};
function holdingsSection(row) {
 if (row.id==='KAS') return 'kas';
 if (row.kind==='d-stablecoin') return 'd-stablecoins';
 return row.kind==='kcc20' ? 'kcc20' : 'krc20';
}
let runningHoldings = null;
function refreshVisibleHoldings(force=false){
 if (!publicSelection()) return;
 const selected = ctx();
 const {address} = snapshot;
 const sameWallet = () => list?.activeId===selected.id && list.network===selected.network && snapshot?.address===address;
 if (!force && runningHoldings?.ticket===generation && runningHoldings.sameWallet()) return;
 const ticket = ++generation;
 runningHoldings = {ticket,sameWallet};
 void refreshVaults();
 const sections = selected.network==='testnet' ? Object.keys(holdingsLabels) : ['kas','krc20','kcc20'];
 const results = new Map();
 const previousRows = snapshot.rows;
 let currentStatus = $('previewStatus').textContent;
 $('lastUpdated').textContent='Updating holdings…';
 for (const section of sections) void api({op:'holdings',...selected,section})
  .catch(() => ({
   rows:section==='kas' ? [{id:'KAS',name:'KAS',amount:null,decimals:8}] : [],
   errors:[holdingsLabels[section]+' holdings unavailable. Retry Refresh.'],
  })).then(result => {
   if (ticket!==generation || !sameWallet()) return;
   results.set(section,result);
   const pending = results.size<sections.length;
   const errors = sections.flatMap(key => results.get(key)?.errors ?? []);
   const rows = sections.flatMap(key => results.get(key)?.rows ?? previousRows.filter(row => holdingsSection(row)===key));
   const status = pending ? 'Updating holdings…' : errors.length ? 'Some holdings are unavailable.' : 'Public holdings refreshed.';
   snapshot = {...snapshot,rows,errors,message:status,coverage:result.coverage ?? snapshot.coverage,observedAt:new Date().toISOString()};
   renderHoldings();
   if (pending) $('lastUpdated').textContent='Updating holdings…';
   else runningHoldings=null;
   if ($('previewStatus').textContent===currentStatus) {
    currentStatus=[status,snapshot.coverage,...errors].filter(Boolean).join(' ');
    message(currentStatus);
   }
   controls();
  });
}
function transactionMessage(text){$('wSendResult').textContent=text;$('operationStatus').textContent=text;}
const waitForKcc20Status=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function checkKasSend(id,wait=false){
 const deadline=performance.now()+(wait?30_000:0);
 transactionMessage(wait?'Waiting for network confirmation…':'Checking network confirmation…');
 do{
  const checked=await api({op:'stage',id,body:{stage:'kas_status'}}).catch(()=>null);
  if(checked?.result?.status==='accepted'){
   transactionMessage('Send confirmed.');
   refreshVisibleHoldings(true);
   await operations().catch(()=>{});
   return;
  }
  if(performance.now()>=deadline)break;
  await waitForKcc20Status(1500);
 }while(performance.now()<deadline);
 await operations().catch(()=>{});
 $('transactionHistory').open=true;
 transactionMessage('Submitted. Confirmation is pending. Use Check confirmation in Local transaction history.');
}
async function signAndSubmitWalletSend(intent){
 await signCommand('send',intent);
 if(intent.token==='KAS')return checkKasSend(intent.id,true);
 await operations();
 transactionMessage('Submitted. Refresh holdings after network/indexer confirmation.');
}
async function submitApprovedKcc20Send(intent){
 const body=stage=>({stage,token:intent.token,to:intent.to,amount:intent.amount});
 const {result}=await api({op:'stage',id:intent.id,body:body('kcc20_submit_once')});
 if(result.status==='unknown'){
  await operations();transactionMessage('Submission outcome is uncertain. Use Check status on the saved operation; it will not submit again.');return;
 }
 if(result.status!=='submitted')throw Error('Final KCC20 submission did not reach the saved submitted state. Check the saved operation.');
 transactionMessage('Submitted once. Checking network acceptance…');
 for(let attempt=0;attempt<10;attempt++){
  try{
   const checked=await api({op:'stage',id:intent.id,body:body('kcc20_status')});
   if(checked.result.status==='accepted'){
    await operations();
    try{await view({op:'refresh',network:intent.network,id:intent.walletId},intent.token);
     transactionMessage('Transfer accepted. Public Holdings refreshed.');}
    catch{transactionMessage('Transfer accepted. Refresh Holdings when public data is available.');}
    return;
   }
  }catch{await operations().catch(()=>{});transactionMessage('Submission saved. Network status is unavailable; use Check status on the saved operation.');return;}
  if(attempt<9)await waitForKcc20Status(1000);
 }
 await operations();transactionMessage('Submitted once. Acceptance is pending; use Check status on the saved operation later.');
}
async function approveAndSubmitKcc20Send(intent){
 await signCommand('signKcc20Send',intent);
 await submitApprovedKcc20Send(intent);
}

async function action(fn,sendAction=false){if(working)return;working=true;controls();
 if(sendAction)transactionMessage('Preparing transaction for local review…');
 try{await fn();}
 catch(e){const error=e.message||'Wallet operation failed.';message(error);if(sendAction){transactionMessage(error);$('transactionHistory').open=true;}if(publicSelection())await operations().catch(()=>{});
  if(error==='Resume the saved wallet transaction before signing an app request.'){
   message('Resolve the saved transaction in Local transaction history and recovery before signing.');
   $('transactionHistory').open=true;
   $('transactionHistory').scrollIntoView({block:'start'});
  }}
 finally{working=false;controls();queueAutomaticIssue();}
}
function resetAmount(){maxMode=false;controls();$('wSendResult').textContent='Enter recipient and amount; Estimate fees or Send to review.';}
function query(){const row=snapshot.rows.find(r=>r.id===$('tokenSelect').value);if(!row||row.amount===null)throw Error('Refresh holdings and choose an available asset.');const display=$('wAmt').value.trim();const amount=row.id==='KAS'?display:engine.humanToRawAmount(display,row.decimals);if(!amount)throw Error('Enter a valid amount.');return {...ctx(),token:row.id,to:$('wTo').value.trim(),amount,useMax:row.id==='KAS'&&maxMode,...(row.id==='KAS'?{}:{tokenDecimals:row.decimals})};}
async function operations(){const r=await api({op:'status',...ctx()});$('operationList').replaceChildren();
 for(const op of r.operations.slice(-20).reverse()){
  const kasSubmission=op.token==='KAS'?op.phases.submit:null;
  const accepted=op.token.startsWith('KCC20:')||kasSubmission?.status==='accepted';
  const completedLabel=accepted?'Accepted':kasSubmission?'Submitted; awaiting confirmation':'Submitted';
  const p=document.createElement('p');p.textContent=`${({complete:completedLabel,commit_submitted:'Commit submitted; reveal pending',prepared:'Awaiting signing approval',signed:'Signed; awaiting separate submit',submitted:'Submitted; awaiting acceptance',unknown:'Submission status uncertain',interrupted:'Paused; resume required',submitting:'Submitting'})[op.status]||op.status} · ${op.token} · ${op.to} · ${Object.values(op.phases).flatMap(phase=>phase.txids||[]).join(', ')}`;
  if(op.token.startsWith('KCC20:')){
   const body=stage=>({stage,token:op.token,to:op.to,amount:op.amount});
   const button=(title,fn)=>{const b=document.createElement('button');b.textContent=title;b.addEventListener('click',()=>action(fn));p.append(b);};
   if(op.status==='prepared'){
    button('Review and sign',async()=>{if(!unlocked)throw Error('Unlock the matching keyfile first.');
     await approveAndSubmitKcc20Send((await api({op:'resume',id:op.id})).intent);});
    button('Cancel unsigned operation',async()=>{await api({op:'cancel',id:op.id});await operations();});
   }else if(op.status==='signed')button('Submit once',async()=>{
    const {result}=await api({op:'stage',id:op.id,body:body('kcc20_submit_once')});await operations();
    transactionMessage(result.status==='cancelled'?'Submission cancelled; signed result retained.':result.status==='unknown'?
     'Submission outcome is uncertain. Use Check Status; do not submit again.':'Submitted once. Use Check Status for acceptance.');
   });
   else if(['submitting','submitted','unknown'].includes(op.status))button('Check status',async()=>{
    const {result}=await api({op:'stage',id:op.id,body:body('kcc20_status')});await operations();
    transactionMessage(result.status==='accepted'?'Transfer accepted. Refresh Holdings to verify the current holder.':
     'Acceptance is not yet verified. Check Status later; this will not submit again.');
   });
   $('operationList').append(p);continue;
  }
  if(op.status==='complete'&&kasSubmission?.status==='submitted'){
   const b=document.createElement('button');b.textContent='Check confirmation';
   b.addEventListener('click',()=>action(()=>checkKasSend(op.id)));p.append(b);
  }else if(!['complete','cancelled'].includes(op.status)){
   const b=document.createElement('button');b.textContent='Resume saved operation';
   b.addEventListener('click',()=>action(async()=>{
    if(!unlocked)throw Error('Unlock the matching keyfile first.');
    await signAndSubmitWalletSend((await api({op:'resume',id:op.id})).intent);
   },true));p.append(b);
   if(Object.keys(op.phases).length===0){const c=document.createElement('button');c.textContent='Cancel unsubmitted operation';c.addEventListener('click',()=>action(async()=>{await api({op:'cancel',id:op.id});await operations();}));p.append(c);}
  }$('operationList').append(p);
 }
 if(r.openRecovery?.length){
  for(const op of r.openRecovery){
   const row=document.createElement('p');
   row.textContent='Final KCC20 Open '+op.type+' needs attention. Status: '+op.status+'.';
   $('operationList').append(row);
  }
  if(r.openRecovery.some(op=>op.canCheck)){
   const button=document.createElement('button');button.textContent='Check saved transaction status';
   button.addEventListener('click',()=>action(async()=>{
    const checked=await api({op:'recheckRecovery',...ctx()});
    await operations();
    message(checked.openRecovery.length?'A saved Open transaction still needs attention. See its status below.':
     'Saved Open transactions are resolved. You can retry the DOS purchase.');
   }));
   $('operationList').append(button);
  }
 }
 if(list.network==='testnet'&&unlocked){
  const spends=await finalSpendApi({op:'status',...ctx()}).then(r=>r.operations).catch(()=>[]);
  for(const row of spends.filter(s=>s.branch==='claim').slice(-20).reverse()){
   const p=document.createElement('p');
   p.textContent=`Final KCC20 purchase · ${row.status} · offer ${row.offerId||'unknown'} · ${row.transactionId||''}`;
   if(row.status!=='complete'&&row.status!=='cancelled'){
    const button=document.createElement('button');button.textContent='Check / resume purchase';
    button.addEventListener('click',()=>action(async()=>{const result=await finishFinalOpenSpend(row.id);await operations();
     $('appRequestStatus').textContent=result.stage==='accepted'?'Final KCC20 purchase accepted on chain.':
      result.message||'Purchase remains saved. Check status later.';}));p.append(button);
   }
   $('operationList').append(p);
  }
 }
 const batches=(await api({op:'batchStatus',...ctx()})).batches;if(!batch||batch.walletId!==list.activeId)batch=batches.filter(b=>b.status!=='complete').at(-1)||null;if(batch)showBatch(batch);
}
function showBatch(b){$('bulkHelperRows').replaceChildren();$('bulkHelperSummary').style.display=b?'block':'none';$('bulkHelperTableWrap').style.display=b?'block':'none';if(!b){$('bulkHelperMsg').textContent='Load subscriber CSV';return;}
 $('bulkHelperSummary').textContent=`Campaign ${b.campaignNumber||1} · ${b.rows.length} recipients · ${b.token} · ${b.amountDisplay} each · ${b.network} · ${b.status}`;
 for(const row of b.rows){const tr=document.createElement('tr');for(const v of [row.label||String(row.index+1),row.to,b.amountDisplay,b.amountRaw,row.status,row.txids.join(', ')]){const td=document.createElement('td');td.textContent=v;tr.append(td);}$('bulkHelperRows').append(tr);}
 $('bulkHelperMsg').textContent=b.status==='complete'?'Batch submitted; saved rows will not be repeated.':'Ready or resumable · stops on first failure';controls();
}
let qrEpoch=0;
const addressQr=installOmaQR(async(img,address)=>{
 const ticket=++qrEpoch,context=ctx();$('walletQrStatus').textContent='Loading QR…';
 try{const result=await api({op:'qr',...context});
  if(ticket!==qrEpoch||snapshot?.address!==address||!$('walletQrDialog').open||!img.isConnected)return;
  img.onload=()=>{if(ticket===qrEpoch)$('walletQrStatus').textContent=finalKcc20Selected()?'This is the token owner address. Transfers sent from this Desktop installation can be verified here; other incoming tokens may need discovery.':'Scan to receive at this wallet address.';};
  img.onerror=()=>{if(ticket===qrEpoch)$('walletQrStatus').textContent='QR image could not be displayed. Close and reopen to retry.';};
  img.src=result.image;
 }catch{if(ticket===qrEpoch&&$('walletQrDialog').open){$('walletQrPreviewBox').textContent='QR unavailable';$('walletQrStatus').textContent='QR service is unavailable. Close and reopen to retry. You can still copy the address.';}}
});
function closeAddressQr(){qrEpoch++;addressQr.closeWalletQrModal();$('walletQrPreviewBox').replaceChildren();$('walletQrStatus').textContent='';}
$('btnAddressQr').addEventListener('click',()=>{if(!working&&publicSelection())addressQr.openWalletQrModal();});
$('btnCloseWalletQr').addEventListener('click',closeAddressQr);
$('walletQrDialog').addEventListener('cancel',event=>{event.preventDefault();closeAddressQr();});
$('walletQrDialog').addEventListener('click',event=>{if(event.target===$('walletQrDialog'))closeAddressQr();});
$('btnCopyAddress').addEventListener('click',()=>action(async()=>{await api({op:'copy',...ctx()});$('copyStatus').textContent=finalKcc20Selected()?'Token owner address copied. Incoming tokens from outside this Desktop installation may need discovery.':'Copied · use this address to receive';}));
let openOfferInput=null;
const openMakerApi=async q=>{const r=await window.omaDesktop.openMaker(q);if(!r?.ok)throw Error(r?.error||'Open offer unavailable.');return r;};
const finalMakerApi=async q=>{const r=await window.omaDesktop.finalOpenMaker(q);if(!r?.ok)throw Error(r?.error||'Final KCC20 Open offer unavailable.');return r;};
const finalSpendApi=async q=>{const r=await window.omaDesktop.finalOpenSpend(q);if(!r?.ok)throw Error(r?.error||'Final KCC20 Open spend unavailable.');return r;};
const localOffersApi=async q=>{const r=await window.omaDesktop.openOffers(q);if(!r?.ok)throw Error(r?.error||'Local offers unavailable.');return r;};
function openOfferAnalyzerRefs(){return {panel:$('openOfferAnalyzerPanel'),summary:$('openOfferAnalyzerSummary'),hints:$('openOfferAnalyzerHints'),statusBadge:$('openOfferAnalyzerBadge'),blockers:$('openOfferAnalyzerBlockers'),notes:$('openOfferAnalyzerNotes'),summarySellAsset:$('openOfferSummarySellAsset'),summarySellAmount:$('openOfferSummarySellAmount'),summaryBuyAsset:$('openOfferSummaryBuyAsset'),summaryBuyAmount:$('openOfferSummaryBuyAmount'),sellMeta:{header:$('openOfferSellHeader'),ticker:$('openOfferSellTicker'),name:$('openOfferSellName'),type:$('openOfferSellType'),decimals:$('openOfferSellDecimals'),contractAddress:$('openOfferSellCa'),totalMinted:$('openOfferSellMinted'),maxSupply:$('openOfferSellMax'),holders:$('openOfferSellHolders'),transfers:$('openOfferSellTransfers'),mints:$('openOfferSellMints')},buyMeta:{header:$('openOfferBuyHeader'),ticker:$('openOfferBuyTicker'),name:$('openOfferBuyName'),type:$('openOfferBuyType'),decimals:$('openOfferBuyDecimals')}};}
function readOfferData(request, timeoutMessage) {
 let timer;
 const timeout = new Promise((_, reject) => {
  timer = setTimeout(() => reject(Error(timeoutMessage)), 20_000);
 });
 return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
}
function dk1OfferKey(q){
 return JSON.stringify($('openOfferTtlMode').value==='eod'?{...q,ttl:'eod'}:q);
}
async function analyzeOpenOffer(q){
 analyzedOfferKey='';
 if(openOfferInput?.kind==='d-stablecoin'){
  const input = openOfferInput;
  const key = dk1OfferKey(q);
  const row = snapshot.rows.find(asset => asset.id === q.token);
  const { address } = unlocked;
  const result = await readOfferData(appApi({...q, op:'dk1-swap-estimate'}),
   'The Testnet-10 estimate took too long. Try Analyze again.');
  if (openOfferInput !== input || !sameOpenSwapWallet(q) || dk1OfferKey(openOfferForm().q) !== key) return result;
  const amount = units(q.amount, row.decimals);
  window.SwapAnalyzerShared.renderAnalyzer({refs:openOfferAnalyzerRefs(),
   out:{ok:true, sell_amount:amount, buy_amount:q.price, ttl:q.ttl,
    trade:{sell:{symbol:row.symbol}, buy:{symbol:'KAS'}},
    assetMeta:{sell:{kind:'D-STABL', ticker:row.symbol, name:row.name, decimals:row.decimals, ca:row.assetCovenantId},
     buy:{kind:'KAS', ticker:'KAS', name:'Kaspa', decimals:8}},
    solvency:{sell_ok:true, fee_ok:true}, receiveEndpoint:{address}},
   fromAddress:address});
  $('openOfferAnalysis').textContent=units(result.tokenChangeRaw,row.decimals)+' '+row.symbol+' stays in this wallet. '+
   units(result.authorityCarrierSompi)+' KAS locked for settlement. Estimated lock fee '+units(result.feeSompi)+
   ' KAS. Estimated refund fee '+units(result.refundFeeSompi)+' KAS.';
  analyzedOfferKey=key;
  return result;
 }
 if(openOfferInput?.kind==='kcc20'){
  const result=await finalMakerApi({...q,op:'analyze'}),row=result.row;
  window.SwapAnalyzerShared.renderAnalyzer({refs:openOfferAnalyzerRefs(),
   out:{ok:true,sell_amount:q.amount,buy_amount:q.price,ttl:q.ttl,
    trade:{sell:{symbol:row.symbol,name:row.name},buy:{symbol:'KAS'}},
    assetMeta:{sell:{kind:'KCC20',ticker:row.symbol,name:row.name,
      decimals:row.decimals,ca:row.assetCovenantId},
      buy:{kind:'KAS',ticker:'KAS',name:'KAS',decimals:8}},
    solvency:{sell_ok:true},receiveEndpoint:{address:result.address}},
   blockers:[],notes:[result.sourceAmountRaw===result.amountRaw
    ?`One entire verified holder output will be locked (${q.amount} ${row.symbol}).`
    :`${q.amount} ${row.symbol} will be locked; ${BigInt(result.sourceAmountRaw)-BigInt(result.amountRaw)} RAW returns to this wallet.`,
    'The maker also locks 2 KAS as the authority carrier for buyer claim or maker refund.',
    'Expiry controls public display. The maker refund branch is available immediately; buyers recheck both live lock outputs.'],
   paymentDisplayLabel:'KAS',fromAddress:result.address});
  analyzedOfferKey=JSON.stringify(q);
  $('openOfferAnalysis').textContent='Live Final KCC20 holder verified. Review the Analyzer before signing.';
  return {blockers:[],...result};
 }
 const result=await openMakerApi({...q,op:'analyze'});
 window.SwapAnalyzerShared.renderAnalyzer({refs:openOfferAnalyzerRefs(),out:result.out,payload:result.payload,blockers:result.blockers,notes:result.notes,paymentDisplayLabel:'KAS',fromAddress:result.fromAddress});
 if(result.out?.ok!==false&&!result.blockers.length)analyzedOfferKey=JSON.stringify(q);
 $('openOfferAnalysis').textContent=result.blockers.length?'Resolve the Analyzer issues before making this offer.':'Offer details and public balance checked. Review the Analyzer before signing.';
 return result;
}
function openOfferTtl(){
 const mode=$('openOfferTtlMode').value;
 if(mode==='gtc')return 0;
 if(mode==='eod'){const d=new Date();d.setHours(24,0,0,0);const seconds=Math.floor((d.getTime()-Date.now())/1000);if(seconds<60)throw Error('End of day is less than a minute away. Choose Hours.');return seconds;}
 const hours=Number($('openOfferHours').value);if(!Number.isSafeInteger(hours)||hours<1||hours>168)throw Error('Choose 1–168 hours.');return hours*3600;
}
function openOfferForm(){
 if(!openOfferInput||openOfferInput.id!==list?.activeId||openOfferInput.network!==list?.network)throw Error('Selected wallet changed. Close and reopen Swaps.');
 if(openOfferInput.unavailable)throw Error('This D-Stablecoin family cannot create Open Swap offers yet.');
 const buyAmount=$('openOfferAsk').value.trim(),description=$('openOfferDescription').value.trim(),infoUrl=$('openOfferInfoUrl').value.trim();
 if(!/^\d+(\.\d+)?$/.test(buyAmount)||!/[1-9]/.test(buyAmount))throw Error('Enter a positive KAS payment amount.');
 const ttl=openOfferTtl(),q={...openOfferInput,buyAmount,ttl,description,infoUrl};
 if(openOfferInput.kind==='d-stablecoin'){
  const amount=engine.humanToRawAmount(q.amount,6);
  if(!amount)throw Error('Enter a token amount with at most six decimal places.');
  return {q:{network:q.network,id:q.id,token:q.asset,amount,price:buyAmount,ttl}};
 }
 if(openOfferInput.kind==='kcc20')return {q:{network:q.network,id:q.id,token:q.asset,
   amount:q.amount,price:buyAmount,ttl,description,infoUrl},analysis:null};
 const active={id:q.id,wallet_type:'standard',network:q.network,address0:unlocked?.address,user_pubkey:unlocked?.publicKey};
 const analysis=analyzeOpenSwapRequest({sell:{type:'KRC20',symbol:q.asset,name:q.name},buy:{type:'KAS',symbol:'KAS'},sell_amount:q.amount,buy_amount:buyAmount,ttl,partial:{enabled:false},offerDescription:description,offerInfoUrl:infoUrl},active);
 if(analysis.blockers.length)throw Error('Offer Maker Analyzer: '+analysis.blockers.join(', '));
 return {q:{op:'start',id:q.id,network:q.network,asset:q.asset,amount:q.amount,buyAmount,ttl,description,infoUrl},analysis};
}
function promptOpenOfferQuantity(){
 const dialog=$('openOfferQuantityDialog'),input=$('openOfferQuantity'),error=$('openOfferQuantityError');
 $('openOfferQuantityHelp').textContent=openOfferInput?.kind==='d-stablecoin'
  ?'How many identical open offers do you want to create? Maximum 10. Approve each swap lock in Desktop Wallet.'
  :'How many identical open offers do you want to create? Maximum 10. Each offer needs three Desktop Wallet approvals.';
 input.value='1';error.textContent='';dialog.showModal();input.select();
 return new Promise(resolve=>{
  let settled=false;
  const finish=value=>{
   if(settled)return;settled=true;
   dialog.removeEventListener('cancel',cancel);dialog.removeEventListener('close',close);
   input.removeEventListener('keydown',key);$('openOfferQuantityCancel').removeEventListener('click',cancelClick);$('openOfferQuantityConfirm').removeEventListener('click',confirm);
   if(dialog.open)dialog.close();resolve(value);
  };
  const cancel=event=>{event.preventDefault();finish(null);},close=()=>finish(null),cancelClick=()=>finish(null);
  const confirm=()=>{
   const raw=input.value.trim();
   if(!/^\d+$/.test(raw)){error.textContent='Open offer quantity must be a whole number.';return;}
   const quantity=Number(raw);
   if(!Number.isSafeInteger(quantity)||quantity<1){error.textContent='Open offer quantity must be at least 1.';return;}
   if(quantity>10){error.textContent='Open offer quantity cannot exceed 10 in one batch.';return;}
   finish(quantity);
  };
  const key=event=>{if(event.key==='Enter'){event.preventDefault();confirm();}};
  dialog.addEventListener('cancel',cancel);dialog.addEventListener('close',close);
  input.addEventListener('keydown',key);$('openOfferQuantityCancel').addEventListener('click',cancelClick);$('openOfferQuantityConfirm').addEventListener('click',confirm);
 });
}
function connectedForPublish(mode,sellSymbol){
 if(!unlocked)return false;
 const matching=[...connectionStates.values()].filter(s=>s.connected&&s.paired&&s.readiness==='ready'&&
  s.browserPresent===true&&s.walletAddress===snapshot?.address&&s.walletNetwork===list?.network);
 if(list?.network==='testnet'){
  if(mode==='d_stablecoin_open_v1')return matching.some(s=>s.makerTarget===true)||sellSymbol!=='DKD1'&&homeDosPublishReady;
  return mode==='open_swap_v2'&&homeDosPublishReady;
 }
 return matching.length>0;
}
function unfinishedFinalMakerRows(rows){
 return rows.filter(row=>row.status!=='complete'||!row.offerId||row.batch&&
  row.batch.index<row.batch.quantity&&!rows.some(other=>other.batch?.rootId===row.batch.rootId&&
   other.batch.index===row.batch.index+1));
}
let offerQueueRead=null;
function refreshOffersInBackground(){
 if(!$('openOfferDialog').open||offerQueueRead)return;
 void refreshOfferQueue().catch(()=>{
  $('openOfferQueueStatus').textContent='Offer status could not be checked. Try reopening Swaps.';
 });
}
async function refreshOfferQueue(){
 if(!$('openOfferDialog').open||!publicSelection())return;
 const input=openOfferInput,selected=ctx(),read={};
 offerQueueRead=read;
 const emptyOperations={operations:[]};
 const testnet=selected.network==='testnet';
 const pendingReads=[
  localOffersApi({op:'list',...selected}),
  input?.kind==='kcc20'?finalMakerApi({op:'status',...selected}):
   ['kas','d-stablecoin'].includes(input?.kind)?emptyOperations:openMakerApi({op:'status',...selected}),
  finalSpendApi({op:'status',...selected}),
  testnet?appApi({op:'dk1-swap-list',...selected}):{rows:[]},
 ];
 const results=await Promise.allSettled(pendingReads.map(request=>readOfferData(request,'Offer status timed out.')));
 if(offerQueueRead!==read)return;
 offerQueueRead=null;
 if(openOfferInput!==input||!sameOpenSwapWallet(selected))return;
 const fallbacks=[{offers:[]},emptyOperations,emptyOperations,{rows:[]}];
 const [saved,drafts,spends,dk1]=results.map((result,index)=>
  result.status==='fulfilled'?result.value:fallbacks[index]);
 $('openOfferQueueStatus').textContent=results.some(result=>result.status==='rejected')
  ?'Some offer statuses are unavailable. The wallet will check again shortly.':'';
 const pending=input?.kind==='kcc20'?unfinishedFinalMakerRows(drafts.operations):drafts.operations;
 $('openOfferResume').hidden=!pending.length;
 $('openOfferResume').textContent=input?.kind==='kcc20'?'Check / resume Final KCC20 offer':
  pending[0]?.signed?'Check / resume saved offer':'Resume saved offer';
 const active=$('openOfferActiveList'),recovery=$('openOfferRecoveryList');
 active.replaceChildren();
 recovery.replaceChildren();
 appendDK1Offers(active,recovery,selected,dk1.rows);
 const krc20Groups=new Map();
 const refundsFor=offer=>spends.operations.filter(s=>s.branch==='refund'&&s.offerId===offer.offerId&&
  s.makerLockTransactionId===offer.lockId&&s.status!=='cancelled');
 for(const offer of saved.offers.slice(0,30)){
  const cancellation=offer.cancellation?.status;
  if(['cancelled','filled','refunded'].includes(offer.status)||cancellation==='cancelled')continue;
  const isFinal=offer.mode==='final_kcc20_open_v1';
  const refunds=isFinal?refundsFor(offer):[];
  if(offer.finalState==='closed'||refunds.some(refund=>refund.status==='complete'))continue;
  const expired=offer.status==='expired'||(!!offer.expiresAt&&Date.parse(offer.expiresAt)<=Date.now());
  if(expired&&!isFinal&&!cancellation)continue;
  if(refunds.length>1)throw Error('Multiple saved refunds exist for this offer.');
  const savedRefund=refunds[0];
  const lockUnverified=isFinal&&offer.finalState!=='live';
  const recovering=expired||lockUnverified||!!savedRefund||offer.refundPending||!!(cancellation&&cancellation!=='unspent');
  const cancelLabel={pending:'Refund pending',review:'Awaiting refund approval',unavailable:'Listing unavailable',
   unverified:'Listing unverified',rejected:'Token return rejected'};
  const status=cancelLabel[cancellation]||(lockUnverified&&!savedRefund?'Lock unverified':expired?'expired':offer.status);
  const row=document.createElement('div');row.className='oma-request-row';row.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:.75rem;flex-wrap:wrap;margin:.6rem 0';
  const label=document.createElement('span');
  label.textContent=(offer.publishTerms?.name||offer.sell||'KRC20')+' '+(offer.amount||'')+' → '+(offer.askKas||'')+' KAS · '+status+
   ' · '+(offer.cancellation?.transactionId||offer.offerId);
  row.append(label);
  if(!recovering&&['ready','publishing'].includes(offer.status)&&offer.publishTerms){
   const key=offer.publishTerms.key;
   if(!krc20Groups.has(key))krc20Groups.set(key,[]);
   krc20Groups.get(key).push(offer);
  }else if(!recovering&&['ready','publishing'].includes(offer.status)){
   const button=document.createElement('button');button.type='button';button.dataset.offerAction='publish';button.dataset.offerMode=offer.mode;button.textContent=offer.status==='publishing'?'Retry Publish':'Publish';button.disabled=!connectedForPublish(offer.mode);
   button.title=button.disabled?(list.network==='testnet'?'Connect and unlock this wallet with its registered home DOS to Publish.':'Connect and unlock this wallet in the website tab to Publish.'):'';
   button.addEventListener('click',()=>action(async()=>{try{const r=await localOffersApi({op:'publish',...ctx(),offerId:offer.offerId});$('openOfferStatus').textContent=`Offer ${r.offerId} published to the Offers page.`;await refreshOfferQueue();}catch(e){$('openOfferStatus').textContent=e.message;throw e;}}));row.append(button);
  }
  if(isFinal){
   if(!savedRefund||savedRefund.status!=='complete'){
    const actionStatus=savedRefund?.status;
    const resumable=['prepared','signed'].includes(actionStatus);
    const recoverable=['replacement_required','retryable','wire_retryable'].includes(actionStatus);
    if(!savedRefund&&!lockUnverified||resumable||recoverable){
     const refund=document.createElement('button');refund.type='button';refund.className='secondary';
     refund.dataset.offerAction='refund';refund.textContent=resumable?'Resume Refund':expired?'Recover':'Refund';refund.disabled=!unlocked;
     refund.addEventListener('click',()=>action(async()=>{try{
      if(['retryable','wire_retryable'].includes(actionStatus)){
       const result=await finalSpendApi({op:'retry',...ctx(),operationId:savedRefund.id});
       if(result.stage==='accepted')await finishFinalOpenSpend(savedRefund.id,true);
       else {
        $('openOfferStatus').textContent=result.message||'Check Refund Status.';
        await refreshOfferQueue();
       }
       return;
      }
      let operationId=savedRefund?.id;
      if(actionStatus==='replacement_required'){
       operationId=(await finalSpendApi({op:'replaceRefund',...ctx(),operationId})).operationId;
       await refreshOfferQueue();
      }else if(!operationId){
       operationId=(await finalSpendApi({op:'refund',...ctx(),offerId:offer.offerId})).operationId;
      }
      await finishFinalOpenSpend(operationId);
     }catch(e){$('openOfferStatus').textContent=e.message;throw e;}}));row.append(refund);
    }
    if(savedRefund&&(savedRefund.replaces||!resumable)){
     const check=document.createElement('button');check.type='button';check.className='secondary';
     check.dataset.offerAction='refund-status';check.textContent='Check Refund Status';check.disabled=!unlocked;
     check.addEventListener('click',()=>action(async()=>{try{
      await finishFinalOpenSpend(savedRefund.id,true);
     }catch(e){$('openOfferStatus').textContent=e.message;throw e;}}));row.append(check);
    }
   }
  }
  if(['unspent','review','pending'].includes(cancellation)){
   const button=document.createElement('button');button.type='button';button.className='secondary';
   button.dataset.offerAction='local-cancel';
   button.textContent=cancellation==='pending'||cancellation==='review'?'Resume Refund':expired?'Recover':'Cancel/Refund';
   button.disabled=!unlocked;
   button.addEventListener('click',()=>action(async()=>{
    try{await finishLocalCancellation(offer.offerId);}
    catch(error){$('openOfferStatus').textContent=error.message;throw error;}
   }));
   row.append(button);
  }
  (recovering?recovery:active).append(row);
 }
 renderKrc20Publish(krc20Groups,selected);
 if(!active.childElementCount){
  const empty=document.createElement('p');
  empty.textContent='No active offers on this Mac.';
  active.append(empty);
 }
 $('openOfferRecovery').hidden=!recovery.childElementCount;
 controls();
}
function renderKrc20Publish(groups,selection){
 const bar=$('krc20PublishBar'),choice=$('krc20PublishGroup'),button=$('krc20PublishButton');
 const previous=choice.value;
 bar.hidden=groups.size===0;
 choice.replaceChildren();
 choice.onchange=button.onclick=null;
 if(!groups.size)return;
 const label=offers=>{
  const {amount,askKas,publishTerms}=offers[0];
  const count=offers.length;
  return count+' '+(count===1?'offer':'offers')+' · '+amount+' '+publishTerms.name+' each for '+askKas+' KAS';
 };
 for(const [key,offers] of groups){
  const option=document.createElement('option');
  option.value=key;
  const {asset,description,infoUrl,ttl}=offers[0].publishTerms;
  option.textContent=label(offers)+
   (asset?.startsWith('CA:')?' · '+asset.slice(0,12)+'…'+asset.slice(-6):'')+
   (ttl===0?' · Good Till Cancelled':ttl?' · '+Math.ceil(ttl/60)+' min lifetime':'')+
   (description?' · '+description.slice(0,60):'')+(infoUrl?' · '+infoUrl.slice(0,60):'');
  choice.append(option);
 }
 choice.value=groups.has(previous)?previous:groups.keys().next().value;
 $('krc20PublishChoice').hidden=groups.size===1;
 const choose=()=>{
  const offers=groups.get(choice.value);
  if(!offers)return;
  $('krc20PublishSummary').textContent=groups.size===1?label(offers):'';
  button.textContent=offers.length===1?'Publish offer':'Publish '+offers.length+' offers';
  button.onclick=()=>action(()=>publishKrc20Offers(selection,offers));
 };
 choice.onchange=choose;
 choose();
}
async function publishKrc20Offers(selection,offers){
 if(!sameOpenSwapWallet(selection)||!connectedForPublish('open_swap_v2'))return;
 const status=$('krc20PublishStatus'),count=offers.length;
 status.textContent='Publishing '+count+' '+(count===1?'offer':'offers')+'…';
 try{
  const result=await window.omaDesktop.openOffers({op:'publish-krc20',...selection,offerIds:offers.map(offer=>offer.offerId)});
  if(!sameOpenSwapWallet(selection))return;
  if(result?.ok&&result.published===count){
   status.textContent=count+' '+(count===1?'offer':'offers')+' published. Check the Offers board.';
  }else{
   const confirmed=result?.published??0;
   status.textContent=confirmed+' of '+count+' offers confirmed published. '+
    (result?.error||'Refresh and retry the remaining offers.');
  }
 }catch(error){
  if(sameOpenSwapWallet(selection))status.textContent='Publishing could not be confirmed. Refresh and retry. '+error.message;
 }
 if(sameOpenSwapWallet(selection))await refreshOfferQueue();
}
function dk1LockReady(lock){
 return lock.hasResult&&lock.listing?.status==='live';
}
function renderDK1Publish(groups,selection){
 const bar=$('dk1PublishBar'),choice=$('dk1PublishGroup'),button=$('dk1PublishButton');
 const previous=choice.value;
 choice.replaceChildren();
 const batches=[];
 for(const [terms,locks] of groups){
  for(let offset=0;offset<locks.length;offset+=10){
   batches.push({key:JSON.stringify([terms,offset]),locks:locks.slice(offset,offset+10)});
  }
 }
 bar.hidden=!batches.length;
 button.disabled=true;
 button.dataset.lockPending='true';
 button.onclick=null;
 choice.onchange=null;
 if(!batches.length)return;
 for(const batch of batches){
  const {amount,price,listingDuration,sellSymbol='DK1'}=batch.locks[0], count=batch.locks.length;
  const lifetime=!listingDuration?'Good Till Cancelled':listingDuration%3_600_000===0
   ?listingDuration/3_600_000+' hr lifetime':Math.ceil(listingDuration/60_000)+' min lifetime';
  batch.label=count+' '+(count===1?'offer':'offers')+' · '+amount+' '+sellSymbol+' each for '+price+' KAS · '+lifetime;
  const option=document.createElement('option');
  option.value=batch.key;
  option.textContent=batch.label;
  choice.append(option);
 }
 choice.value=batches.some(batch=>batch.key===previous)?previous:batches[0].key;
 $('dk1PublishChoice').hidden=batches.length===1;
 const choose=()=>{
  const batch=batches.find(batch=>batch.key===choice.value);
  if(!batch)return;
  const {locks}=batch, ready=locks.filter(dk1LockReady).length;
  $('dk1PublishSummary').textContent=batches.length===1?batch.label:'';
  const sellSymbol=locks[0].sellSymbol||'DK1';
  $('dk1PublishWait').textContent=ready<locks.length
   ?'Waiting for Testnet-10 to confirm '+(locks.length-ready)+' '+(locks.length-ready===1?'lock.':'locks.')
   :'';
  button.dataset.lockPending=String(ready<locks.length);
  button.dataset.sellSymbol=sellSymbol;
  button.onclick=()=>action(()=>publishDK1Offers(selection,locks));
  controls();
 };
 choice.onchange=choose;
 choose();
}
async function publishDK1Offers(selection,locks){
 if(!sameOpenSwapWallet(selection))return;
 const status=$('dk1QueueActionStatus'), count=locks.length, noun=(locks[0].sellSymbol||'DK1')+(count===1?' offer':' offers');
 status.textContent='Publishing '+count+' '+noun+'…';
 try{
  const result=await window.omaDesktop.publishDK1({...selection,requestIds:locks.map(lock=>lock.id)});
  if(!result?.ok||result.published!==count){
   const confirmed=result?.published?result.published+' of '+count+' '+noun+' published. ':'';
   throw Error(confirmed+(result?.error||'Publish could not be confirmed. Check the saved offers and retry.'));
  }
  status.textContent='';
  $('openOfferDialog').close();
  $('dk1PublishedSummary').textContent=count+' '+noun+' published. Check Offers on the website where you published.';
  $('dk1PublishedDialog').showModal();
 }catch(error){
  status.textContent=error.message;
  await refreshOfferQueue().catch(()=>{});
 }
}
function appendDK1Offers(active,recovery,selection,rows){
 const groups=new Map();
 for(const lock of rows.slice().reverse()){
  const checked=lock.listing;
  if(lock.refund?.status==='accepted'||['filled','refunded'].includes(checked?.status)||
     ['cancelled','rejected'].includes(lock.status))continue;
  const expired=lock.publishedAt&&lock.expiresAt&&lock.expiresAt<=Date.now();
  const staged=lock.hasResult||lock.status==='accepted';
  const recovering=expired||!!lock.refund||!staged;
  const state=lock.refund?'Refund '+lock.refund.status:expired?'Expired':lock.publishedAt?'Published':
   dk1LockReady(lock)?'Ready to publish':staged?'Checking lock':lock.status;
  const row=document.createElement('div');
  row.className='oma-request-row';
  row.dataset.offerRequestId=lock.id;
  const label=document.createElement('span');
  const symbol=lock.sellSymbol||'DK1';
  label.textContent=lock.amount+' '+symbol+' for '+lock.price+' KAS · '+state+' · '+lock.transactionId;
  row.append(label);
  const add=(title,fn,hover='')=>{
   const button=document.createElement('button');
   button.type='button';button.textContent=title;button.className='secondary';button.title=hover;
   button.disabled=!unlocked;
   button.addEventListener('click',()=>action(async()=>{
    const status=$('dk1QueueActionStatus');
    try{await fn(status);}catch(error){status.textContent=error.message;}
    await refreshOfferQueue();
   }));
   row.append(button);
  };
  const query={...selection,requestId:lock.id};
  if(!recovering&&!lock.publishedAt){
   const key=JSON.stringify([lock.familyId,lock.amount,lock.price,lock.listingDuration]);
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(lock);
  }
  if(staged){
   if(dk1LockReady(lock)||lock.refund)add(
    lock.refund?'Resume Refund':expired?'Recover '+symbol:'Cancel / Refund',async status=>{
     const {request}=await appApi({op:'dk1-swap-refund',...query});
     await finishDK1Swap(request,status);
    });
   add('Check Lock',async status=>{
    const result=await appApi({op:'dk1-swap-lock-status',...query});
    const detail=result.status==='live'?'Both lock outputs are unspent.':
     result.status==='checking'?'Testnet-10 has yet to show the lock or its spend.':
     'Offer '+result.status+'. Transaction '+result.transactionId;
    status.textContent=symbol+' lock '+lock.transactionId.slice(0,8)+'… '+detail;
   },'Check whether the swap lock is still unspent on Testnet-10.');
  }
  if(lock.status!=='accepted'&&!dk1LockReady(lock)){
   add('Resume '+symbol+' lock',status=>finishDK1Swap(lock,status));
   if(lock.status==='prepared')add('Cancel unsigned lock',()=>appApi({op:'cancel',id:lock.id}));
  }
  (recovering?recovery:active).append(row);
 }
 renderDK1Publish(groups,selection);
}
async function verifyDK1Signer(){
 if(unlocked&&await signCommand('status'))return;
 forgetSigner(selectedSlotKey);
 throw Error('Wallet is locked. Unlock it to continue the swap.');
}
async function finishDK1Swap(row,status,{batch=false}={}){
 if(!unlocked)throw Error('Unlock the matching Testnet-10 wallet first.');
 const selection=ctx(),id=row.id,key='dk1:'+id;
 const label=(row.sellSymbol||'DK1')+' '+{'swap-lock':'lock','swap-buy':'purchase','swap-refund':'refund'}[row.stage];
 if(row.status==='prepared'){
  await verifyDK1Signer();
  if(!unsavedDosResults.has(key)){
   status.textContent='Review the '+label+' in OMA Desktop Wallet.';
   const {input}=await appApi({op:'input',id});
   try{unsavedDosResults.set(key,await signCommand('signApp',input));}
   catch(error){
    if(error.message!=='Transaction cancelled before signing.')throw error;
    await appApi({op:'cancel',id});
    status.textContent=label+' cancelled.';
    return;
   }
  }
  ({request:row}=await appApi({op:'save',result:unsavedDosResults.get(key)}));
  unsavedDosResults.delete(key);
 }
 if(row.status==='signed'){
  status.textContent=label+' signed. Submitting once on Testnet-10…';
  try{({request:row}=await appApi({op:'wallet-transfer-submit',id}));}
  catch(error){
   const current=await appApi({op:'list'}).catch(()=>null);
   if(!current?.requests.some(item=>item.id===id&&item.status==='unknown'))throw error;
   ({request:row}=await appApi({op:'check',id}).catch(()=>({request:{...row,status:'unknown'}})));
  }
 }
 const confirmationWindow=batch?60_000:12_000;
 const confirmationDeadline=Date.now()+confirmationWindow;
 while(Date.now()<confirmationDeadline&&['pending','unknown'].includes(row.status)){
  status.textContent='Checking Testnet-10 for the saved '+label.toLowerCase()+'…';
  await waitForKcc20Status(batch?2_500:1_500);
  if(ctx().id!==selection.id||ctx().network!==selection.network)return;
  try{({request:row}=await appApi({op:'check',id}));}catch(error){
   if(!batch||!/tim(?:ed out|eout)|fetch failed|history is still updating|ECONNRESET|ETIMEDOUT/i.test(error.message))break;
  }
 }
 if(row.status==='accepted'){
  if(!batch&&ctx().id===selection.id&&ctx().network===selection.network)refreshVisibleHoldings(true);
  status.textContent=label+' confirmed. Transaction '+row.transactionId+(row.stage==='swap-lock'?' · Use Publish when your website is connected.':'');
 }else if(row.status==='rejected'){
  status.textContent=label+' cannot settle. The signed transaction remains in saved requests.';
 }else{
  status.textContent=label+' saved. Check network status in Saved app signing requests. Transaction '+row.transactionId;
 }
 await refreshAppRequests().catch(()=>{});
 return row;
}
function sameOpenSwapWallet(selection){
 return $('openOfferDialog').open&&unlocked&&publicSelection()&&
  ctx().id===selection.id&&ctx().network===selection.network;
}
async function checkOpenSwapUntilReady(selection,check,pending){
 const deadline=Date.now()+25_000;
 let result=null;
 for(let attempt=0;attempt<10&&Date.now()<deadline;attempt++){
  await new Promise(resolve=>setTimeout(resolve,2500));
  if(!sameOpenSwapWallet(selection))return null;
  result=await check();
  if(!sameOpenSwapWallet(selection))return null;
  if(!pending(result))return result;
 }
 return result;
}
async function finishOpenOffer(operationId){
 const selection=ctx();
 const complete=async result=>{
  $('openOfferStatus').textContent=`Offer ${result.offerId} completed and saved on this Mac.`;
  await refreshOfferQueue();return true;
 };
 for(let step=0;step<7;step++){
  const next=await openMakerApi({op:'advance',...selection,operationId});
  if(next.stage==='ready')return complete(next);
  if(next.stage==='confirming'){
   $('openOfferStatus').textContent='Listing submitted. Checking Kasplex for acceptance…';
   await refreshOfferQueue();
   const result=next.confirmation?.state==='rejected'?next:
    await checkOpenSwapUntilReady(selection,()=>openMakerApi({op:'check',...selection,operationId}),
      state=>state.stage==='confirming'&&state.confirmation?.state!=='rejected');
   if(result?.stage==='ready')return complete(result);
   if(sameOpenSwapWallet(selection)){
    $('openOfferStatus').textContent=result?.confirmation?.state==='rejected'?
     'Kasplex rejected the listing. '+(result.confirmation.reason||'Check the saved offer for details.'):
     'Listing confirmation is pending. Use Check / resume saved offer to continue.';
   }
   return false;
  }
  if(next.stage!=='sign'||!next.request)throw Error('Saved offer phase is unavailable.');
  if(!unlocked)throw Error('Unlock this wallet to review the saved offer phase.');
  $('openOfferStatus').textContent=`Review ${next.request.stage.replaceAll('_',' ')} in Desktop Wallet.`;
  const {input}=await appApi({op:'input',id:next.request.requestId});
  const result=await signCommand('signApp',input);
  await appApi({op:'save',result});
 }
 throw Error('Offer needs a saved status check before continuing.');
}
async function finishLocalCancellation(offerId){
 const selection=ctx(),request=op=>openMakerApi({op,...selection,offerId});
 const status=$('openOfferStatus'),resultKey='local-cancel:'+selection.id+':'+offerId;
 if(unsavedDosResults.has(resultKey)){
  await appApi({op:'save',result:unsavedDosResults.get(resultKey)});
  unsavedDosResults.delete(resultKey);
 }
 let result=await request('cancel');
 if(result.status==='review'){
  const {input}=await appApi({op:'input',id:result.requestId});
  let signed;
  try{signed=await signCommand('signApp',input);}
  catch(error){
   if(error.message!=='Transaction cancelled before signing.')throw error;
   await request('dismissCancel');
   status.textContent='Refund approval declined.';
   await refreshOfferQueue();return;
  }
  unsavedDosResults.set(resultKey,signed);
  await appApi({op:'save',result:signed});
  unsavedDosResults.delete(resultKey);
  result=await request('cancel');
 }
 if(result.status==='pending'){
  status.textContent='Checking the cancellation and token return…';
  await refreshOfferQueue();
  result=await checkOpenSwapUntilReady(selection,()=>request('checkCancel'),state=>state.status==='pending');
 }
 if(!result||!sameOpenSwapWallet(selection))return;
 if(result.status==='cancelled'){
  status.textContent=`Cancellation confirmed. Tokens returned. Transaction ${result.transactionId}`;
  await view({op:'refresh',...selection}).catch(()=>{});
 }else if(result.status==='rejected'){
  status.textContent=`Kasplex rejected the token return. Transaction ${result.transactionId}`;
 }else if(result.status==='pending'){
  status.textContent='Refund is saved and verification is pending. Use Resume Refund to continue.';
 }
 await refreshOfferQueue();
}
async function finishFinalOpenOffer(operationId){
 for(let step=0;step<3;step++){
  const next=await finalMakerApi({op:'advance',...ctx(),operationId});
  if(next.stage==='ready'){
   $('openOfferStatus').textContent=`Final KCC20 offer ${next.offerId} accepted and saved on this Mac. Use Publish when the website is connected.`;
   await refreshOfferQueue();return true;
  }
  if(next.stage==='sign'){
   if(!unlocked)throw Error('Unlock the matching wallet to sign the maker lock.');
   $('openOfferStatus').textContent='Review the exact Final KCC20 maker lock in Desktop Wallet.';
   await signCommand('signKcc20OpenMaker',next.intent);continue;
  }
  $('openOfferStatus').textContent=next.message||'Maker lock saved. Check status later; it will not submit again.';
  await refreshOfferQueue();return false;
 }
 throw Error('Final KCC20 offer needs a saved status check before continuing.');
}
async function finishFinalOpenBatch(operationId){
 for(let index=0;index<10;index++){
  if(!await finishFinalOpenOffer(operationId))return;
  const next=await finalMakerApi({op:'continueBatch',...ctx(),operationId});
  if(next.stage==='done')return;
  if(next.stage==='confirming'){$('openOfferStatus').textContent=next.message;await refreshOfferQueue();return;}
  if(next.stage!=='started'||!next.operationId)throw Error('Saved Final KCC20 Open batch step is unavailable.');
  operationId=next.operationId;
  $('openOfferStatus').textContent=`Preparing Final KCC20 offer ${index+2}. Each offer requires its own signing and submission approval.`;
 }
 throw Error('Final KCC20 Open batch exceeded its saved quantity.');
}
async function finishFinalOpenSpend(operationId,checkOnly=false){
 for(let step=0;step<3;step++){
  const next=await finalSpendApi({op:checkOnly?'check':'advance',...ctx(),operationId});
  const status=next.branch==='claim'?$('appRequestStatus'):$('openOfferStatus');
  if(next.stage==='accepted'){
   status.textContent=`Final KCC20 ${next.branch} accepted on chain. Transaction: ${next.transactionId}.`;
   if(next.branch==='refund')await refreshOfferQueue();
   await view({op:'refresh',...ctx()}).catch(()=>{});return next;
  }
  if(next.stage==='sign'){
   if(!unlocked)throw Error('Unlock the matching wallet to approve this spend.');
   status.textContent=`Review the exact Final KCC20 ${next.branch} in Desktop Wallet.`;
   await signCommand('signKcc20OpenSpend',next.intent);continue;
  }
  status.textContent=next.message||'Saved Final KCC20 spend needs a status check.';
  if(next.branch==='refund')await refreshOfferQueue();return next;
 }
 throw Error('Final KCC20 spend needs a saved status check before continuing.');
}
let offerPriceDraft=null;
function offerPriceStatus(message){
 const status=$('openOfferPriceStatus');
 status.textContent=message;
 status.hidden=!message;
}
async function prefillOpenOfferPrice(row){
 const field=$('openOfferAsk'),input=openOfferInput,previous=offerPriceDraft;
 offerPriceStatus('');
 if(row.kind!=='d-stablecoin'){
  if(previous)field.value='';
  offerPriceDraft=null;
  return;
 }
 const edited=!!(previous?.edited&&['network','id','asset','amount'].every(key=>previous.input[key]===input[key]));
 const draft={input,edited};
 offerPriceDraft=draft;
 if(edited)return;
 field.value='';
 const stillEditing=()=>offerPriceDraft===draft&&!draft.edited&&sameOpenSwapWallet(input);
 if(!row.feed){
  offerPriceStatus('Reference price unavailable. Enter the KAS ask manually.');
  return;
 }
 offerPriceStatus('Getting the reference price from Token Depot…');
 try{
  const {preview}=await api({op:'d-stablecoin-price-preview',feed:row.feed});
  if(!stillEditing())return;
  const amount=BigInt(engine.humanToRawAmount(input.amount,row.decimals)||'0');
  const divisor=10n**BigInt(row.decimals)*BigInt(preview.priceScaled);
  const sompi=(amount*10n**BigInt(8+preview.priceDecimals)+divisor/2n)/divisor;
  if(sompi<1n||sompi>=10n**20n||preview.validUntil<=Date.now())throw Error('Price unavailable');
  field.value=units(sompi);
  invalidateOpenOfferAnalysis();
  const source=preview.source==='Kraken order book'?'Kraken order book':'Token Depot Oracle';
  offerPriceStatus('Suggested KAS ask from '+source+' · '+new Date(preview.observedAt).toLocaleTimeString());
 }catch{
  if(stillEditing())offerPriceStatus('Token Depot price preview unavailable. Enter the KAS ask manually.');
 }
}
$('btnSwaps').addEventListener('click',()=>action(async()=>{
 const row=snapshot.rows.find(r=>r.id===$('tokenSelect').value);
 const unavailable=row?.kind==='d-stablecoin'&&!canSwapDStablecoin(row);
 if(!row||!unavailable&&row.id!=='KAS'&&(row.amount===null||row.kind==='kcc20'&&!row.verification?.startsWith('live-')))
  throw Error('Choose a live verified token holding and amount for Swap.');
 if(!unlocked)throw Error('Unlock the selected wallet to use Swaps.');
 openOfferInput={...ctx(),kind:row.id==='KAS'?'kas':row.kind,asset:row.id,name:row.name||row.id,
  amount:swapAmount(),unavailable};
 $('openOfferCreate').hidden=unavailable;
 $('openOfferUnavailable').hidden=!unavailable;
 $('openOfferUnavailable').textContent=unavailable
  ? `Open Swap offers are unavailable for ${row.symbol||'this D-Stablecoin family'} in this build.` : '';
 $('openOfferFrom').textContent=unlocked.address;
 $('openOfferAsset').textContent=row.id==='KAS'?'Choose a token to create an offer.':
  `${openOfferInput.amount} ${row.symbol&&['kcc20','d-stablecoin'].includes(row.kind)?row.symbol:row.name||row.id} · Receive KAS in this wallet`;
 for(const id of ['openOfferDescription','openOfferInfoUrl'])$(id).closest('.field-block').hidden=row.kind==='d-stablecoin';
 analyzedOfferKey='';$('openOfferMake').disabled=true;
 $('openOfferAnalyze').disabled=unavailable||row.id==='KAS';
 $('openOfferStatus').textContent='';$('openOfferAnalysis').textContent='';window.SwapAnalyzerShared.clearAnalyzer(openOfferAnalyzerRefs());$('openOfferActiveList').replaceChildren();
 $('openOfferRecoveryList').replaceChildren();
 $('openOfferRecovery').hidden=true;
 $('openOfferQueueStatus').textContent='Checking saved offers…';
 $('krc20PublishStatus').textContent='';
 $('krc20PublishBar').hidden=true;
 $('krc20PublishGroup').replaceChildren();
 $('dk1QueueActionStatus').textContent='';
 $('dk1PublishBar').hidden=true;
 $('dk1PublishGroup').replaceChildren();
 $('openOfferDialog').showModal();
 void refreshHomeDos();
 if(!unavailable)void prefillOpenOfferPrice(row);
 refreshOffersInBackground();
}));
function focusWalletUnlock(){
 if($('btnKeyfileUnlock').disabled)return;
 if($('openOfferQuantityDialog').open)$('openOfferQuantityDialog').close();
 if($('openOfferDialog').open)$('openOfferDialog').close();
 $('btnKeyfileUnlock').click();
}
$('openOfferUnlock').addEventListener('click',focusWalletUnlock);
$('openOfferClose').addEventListener('click',()=>$('openOfferDialog').close());
$('dk1PublishedDone').addEventListener('click',()=>$('dk1PublishedDialog').close());
$('openOfferDialog').addEventListener('close',()=>{offerQueueRead=null;});
window.setInterval(()=>{if(!working)refreshOffersInBackground();},30_000);
function invalidateOpenOfferAnalysis(){analyzedOfferKey='';$('openOfferMake').disabled=true;$('openOfferAnalysis').textContent='';window.SwapAnalyzerShared.clearAnalyzer(openOfferAnalyzerRefs());}
$('openOfferTtlMode').addEventListener('change',()=>{$('openOfferHours').disabled=$('openOfferTtlMode').value!=='hours';invalidateOpenOfferAnalysis();});
$('openOfferAsk').addEventListener('input',()=>{
 if(offerPriceDraft)offerPriceDraft.edited=true;
 offerPriceStatus('');
 invalidateOpenOfferAnalysis();
});
for(const id of ['openOfferHours','openOfferDescription','openOfferInfoUrl'])$(id).addEventListener('input',invalidateOpenOfferAnalysis);
$('openOfferAnalyze').addEventListener('click',()=>action(async()=>{try{
 $('openOfferAnalysis').textContent='Checking the live holder and offer terms…';
 const {q}=openOfferForm();await analyzeOpenOffer(q);
}catch(e){$('openOfferAnalysis').textContent=e.message;}}));
$('openOfferMake').addEventListener('click',()=>action(async()=>{try{
 const {q}=openOfferForm();
 if(openOfferInput.kind==='d-stablecoin'){
  if(analyzedOfferKey!==dk1OfferKey(q))throw Error('Analyze the current offer before making it.');
  const symbol=snapshot.rows.find(row=>row.id===q.token)?.symbol||'D-Stablecoin';
  const quantity=await promptOpenOfferQuantity();
  const status=$('openOfferStatus');
  if(quantity===null){status.textContent='Offer creation cancelled.';return;}
  $('dk1PublishGroup').value='';
  $('dk1QueueActionStatus').textContent='';
  let previousLock=null,confirmed=0,saved=0,batchError;
  try{
   for(let index=0;index<quantity;index++){
    await verifyDK1Signer();
    if(!sameOpenSwapWallet(q))break;
    status.textContent=previousLock
     ?`Offer ${confirmed} of ${quantity} confirmed. Checking the next ${symbol} input…`
     :`Preparing ${symbol} offer 1 of ${quantity} for approval…`;
    const {request}=await appApi({...q,op:'dk1-swap-lock',...(previousLock?{previousLock}:{quantity})});
    if(index===0)invalidateOpenOfferAnalysis();
    const finished=await finishDK1Swap(request,status,{batch:quantity>1});
    if(finished&&['accepted','signed','pending','unknown'].includes(finished.status))saved++;
    if(finished?.status!=='accepted')break;
    confirmed++;
    previousLock=finished.id;
   }
  }catch(error){batchError=error;}
  if(quantity>1&&saved&&sameOpenSwapWallet(q))refreshVisibleHoldings(true);
  await refreshOfferQueue().catch(error=>{batchError??=error;});
  if(batchError&&sameOpenSwapWallet(q)){
   status.textContent=(saved?`${saved} of ${quantity} ${symbol} offers saved. `:'')+batchError.message;
   return;
  }
  if(confirmed===quantity&&sameOpenSwapWallet(q)){
   status.textContent=`${confirmed} ${symbol} offer${confirmed===1?'':'s'} staged. Use Publish when ${symbol==='DKD1'?'Token Depot':'your website'} is connected.`;
   const row=Array.from($('openOfferActiveList').children).find(entry=>entry.dataset.offerRequestId===previousLock);
   row?.scrollIntoView({block:'nearest'});
  }else if(saved&&sameOpenSwapWallet(q)){
   status.textContent=`${saved} of ${quantity} ${symbol} offers saved. See each lock’s current status below.`;
  }
  return;
 }
 if(analyzedOfferKey!==JSON.stringify(q))throw Error('Analyze the current offer before making it.');
 const quantity=await promptOpenOfferQuantity();if(quantity===null){$('openOfferStatus').textContent='Offer creation cancelled.';return;}
 if(openOfferInput.kind==='kcc20'){
  await analyzeOpenOffer(q);
  $('openOfferStatus').textContent=`Preparing Final KCC20 offer 1 of ${quantity}. Each offer requires its own signing and submission approval.`;
  const made=await finalMakerApi({...q,op:'start',quantity});
  await finishFinalOpenBatch(made.operationId);
  return;
 }
 const analyzed=await analyzeOpenOffer(q);if(analyzed.blockers.length)throw Error('Resolve the Offer Maker Analyzer issues before making an offer.');
 for(let index=0;index<quantity;index++){
  $('openOfferStatus').textContent=`Preparing offer ${index+1} of ${quantity}. Each offer requires its own three wallet approvals.`;
  const made=await openMakerApi(q);if(!await finishOpenOffer(made.operationId))break;
 }
}catch(e){$('openOfferStatus').textContent=e.message;await refreshOfferQueue().catch(()=>{});throw e;}}));
$('openOfferResume').addEventListener('click',()=>action(async()=>{try{
 if(openOfferInput?.kind==='kcc20'){
  const rows=unfinishedFinalMakerRows((await finalMakerApi({op:'status',...ctx()})).operations);
  if(rows.length!==1)throw Error('Choose the saved Final KCC20 offer operation to resume.');
  await finishFinalOpenBatch(rows[0].operationId);return;
 }
 const rows=(await openMakerApi({op:'status',...ctx()})).operations;
 if(rows.length!==1)throw Error('Choose the saved offer operation to resume.');
 await finishOpenOffer(rows[0].operationId);
}catch(e){$('openOfferStatus').textContent=e.message;throw e;}}));
async function submitDStablecoinTransfer(id,label='Transfer',onProgress){
 const selection=ctx();
 onProgress?.('Submitting to Testnet-10…');
 let {request}=await appApi({op:'wallet-transfer-submit',id});
 if(request.status==='pending')onProgress?.('Waiting for network confirmation…');
 for(let tries=0;tries<10&&request.status==='pending';tries++){
  await waitForKcc20Status(1000);
  if(!sameDesktopRedeemWallet(selection))return request;
  try{({request}=await appApi({op:'check',id}));}catch{break;}
 }
 if(request.status==='accepted'){
  onProgress?.('Confirmed. Refreshing balances…');
  await view({op:'refresh',...selection}).catch(()=>{});
  transactionMessage(label+' confirmed. Transaction '+request.transactionId);
 }else{
  const message=label+' saved. Use Check network status in Saved app signing requests. Transaction '+request.transactionId;
  onProgress?.(message);
  transactionMessage(message);
 }
 await refreshAppRequests().catch(()=>{});
 return request;
}
async function signDStablecoinTransfer(id,label='Transfer',{submit,onProgress}={}){
 const {input}=await appApi({op:'input',id});
 let result;
 try{result=await signCommand('signApp',input);}
 catch(error){
  if(error.message!=='Transaction cancelled before signing.')throw error;
  await appApi({op:'cancel',id});
  if(!submit)transactionMessage(label+' cancelled.');
  return;
 }
 onProgress?.('Saving the signed transaction…');
 const {request}=await appApi({op:'save',result});
 return submit?submit(id,label,request):submitDStablecoinTransfer(id,label,onProgress);
}
let walletVaultAction;

function openWalletVaultAction(vault,stage){
 if(working)return;
 if(!unlocked||!publicSelection()){message('Unlock the selected wallet to manage this vault.');return;}
 walletVaultAction={vault,stage,selection:ctx()};
 const topUp=stage==='add-collateral';
 $('walletVaultActionTitle').textContent=topUp?'Add KAS to '+vault.symbol+' vault':'Close '+vault.symbol+' vault';
 $('walletVaultActionDetails').textContent='Vault '+vault.vaultId;
 $('walletVaultActionAmountField').hidden=!topUp;
 $('walletVaultActionAmount').value='';
 $('walletVaultActionStatus').textContent='';
 $('walletVaultAction').showModal();
}
$('walletVaultAction').addEventListener('cancel',event=>{if(working)event.preventDefault();});
$('walletVaultActionCancel').addEventListener('click',()=>{if(!working)$('walletVaultAction').close();});
$('walletVaultAction').addEventListener('close',()=>{if(!$('walletVaultAction').open)walletVaultAction=null;});
$('walletVaultActionReview').addEventListener('click',()=>action(async()=>{
 const current=walletVaultAction;
 if(!current)return;
 const {vault,stage,selection}=current;
 const status=$('walletVaultActionStatus');
 const canReview=()=>walletVaultAction===current&&sameDesktopRedeemWallet(selection)&&!!unlocked;
 try{
  if(!canReview())throw Error('Select and unlock the vault’s wallet.');
  let reserveSompi='0';
  const topUp=stage==='add-collateral';
  if(topUp){
   const parts=/^(\d{1,10})(?:\.(\d{1,8}))?$/.exec($('walletVaultActionAmount').value.trim());
   if(!parts)throw Error('Enter the KAS amount with up to eight decimal places.');
   reserveSompi=String(BigInt(parts[1]+(parts[2]||'').padEnd(8,'0')));
   if(reserveSompi==='0')throw Error('Enter a positive amount of KAS.');
  }
  status.textContent='Preparing vault action…';
  const {request}=await appApi({op:'wallet-vault-action',...selection,stage,reserveSompi,
   familyId:vault.familyId,vaultId:vault.vaultId});
  if(!canReview()){
   await appApi({op:'cancel',id:request.id});
   throw Error('The selected wallet changed.');
  }
  status.textContent='Review the transaction in OMA Desktop.';
  await signDStablecoinTransfer(request.id,topUp?'Vault top-up':'Vault close',{
   onProgress:text=>{status.textContent=text;},
  });
  $('walletVaultAction').close();
 }catch(error){
  status.textContent=error.message;
  await refreshAppRequests().catch(()=>{});
 }
}));
let desktopRedeemSelection;
let desktopRedeemVaults;
let desktopRedeemRequest;
let desktopRedeemCheckRun;
let deploymentSelection;
let deploymentStatus;

function sameDesktopRedeemWallet(selection){
 return publicSelection()&&ctx().id===selection.id&&ctx().network===selection.network;
}
function redeemAmount(raw,decimals){
 if(decimals===0)return String(raw);
 const digits=String(raw).padStart(decimals+1,'0');
 return digits.slice(0,-decimals)+'.'+digits.slice(-decimals);
}
function selectedRedeemVault(){
 return desktopRedeemVaults?.vaults.find(vault=>vault.id===$('desktopRedeemVault').value);
}
function redeemControls(){
 updateRedeemPageControls();
 const panel=$('redeemDeployment');
 const onTestnet=list?.network==='testnet'&&publicSelection()&&snapshot?.hasKeyfile===true;
 panel.hidden=!onTestnet;
 if(!onTestnet||deploymentSelection&&!sameDesktopRedeemWallet(deploymentSelection))panel.open=false;
 const canPrepare=onTestnet&&deploymentStatus?.available&&!deploymentStatus.family&&
  !deploymentStatus.saved&&!deploymentStatus.waitingOnOtherWallet;
 $('redeemDeploymentReview').disabled=working||!unlocked||!canPrepare;
 $('redeemDeploymentExport').disabled=working||!deploymentStatus?.family;
}
async function readDeploymentStatus(){
 const panel=$('redeemDeployment'),status=$('redeemDeploymentStatus');
 const selection=ctx();
 deploymentSelection=selection;
 deploymentStatus=null;
 $('redeemDeploymentFields').hidden=true;
 $('redeemDeploymentExport').hidden=true;
 status.textContent='Checking saved deployment…';
 redeemControls();
 try{
  const {deployment}=await appApi({op:'wallet-family-deploy-status',...selection});
  if(!panel.open||deploymentSelection!==selection||!sameDesktopRedeemWallet(selection))return;
  deploymentStatus=deployment;
  const family=deployment?.family;
  $('redeemDeploymentFields').hidden=true;
  $('redeemDeploymentExport').hidden=!family;
  status.textContent=family?'Family confirmed. Covenant ID '+family.familyId:
   deployment?.waitingOnOtherWallet?'Check the saved deployment in the wallet that started it.':
   deployment?.saved?'Open Saved app signing requests to review or check the saved deployment.':
   !deployment?.available?'Redeem deployment is unavailable.':
   'Start deployment on Token Depot and approve the v6 transaction in OMA Desktop.';
 }catch(error){
  if(panel.open&&deploymentSelection===selection)status.textContent=error.message;
 }finally{redeemControls();}
}
$('redeemDeployment').addEventListener('toggle',()=>{
 if($('redeemDeployment').open&&publicSelection())void readDeploymentStatus();
});
$('redeemDeploymentReview').addEventListener('click',()=>action(async()=>{
 const status=$('redeemDeploymentStatus'),selection=deploymentSelection;
 try{
  if(!unlocked||!selection||!sameDesktopRedeemWallet(selection))throw Error('Unlock the selected Testnet-10 wallet.');
  const parts=/^(\d{1,5})(?:\.(\d{1,6}))?$/.exec($('redeemDeploymentCap').value.trim());
  if(!parts)throw Error('Enter a maximum supply up to 10,000 with at most six decimals.');
  const cap=BigInt(parts[1]+(parts[2]??'').padEnd(6,'0'));
  if(cap===0n||cap>10_000_000_000n)throw Error('Enter a maximum supply greater than zero and no more than 10,000.');
  const capRaw=String(cap);
  status.textContent='Preparing a Testnet-10 deployment…';
  const {request}=await appApi({op:'wallet-family-deploy-begin',...selection,capRaw,
   name:$('redeemDeploymentName').value,ticker:$('redeemDeploymentTicker').value});
  if(!sameDesktopRedeemWallet(selection))return;
  status.textContent='Review the new family in OMA Desktop.';
  await signDStablecoinTransfer(request.id,'Family deployment');
  await readDeploymentStatus();
 }catch(error){
  status.textContent=error.message;
  await refreshAppRequests().catch(()=>{});
 }
}));
$('redeemDeploymentExport').addEventListener('click',()=>action(async()=>{
 const status=$('redeemDeploymentStatus');
 try{
  const result=await appApi({op:'wallet-family-deploy-export',...ctx()});
  if(result.exported)status.textContent='Public family receipt exported.';
 }catch(error){status.textContent=error.message;}
}));
function updateRedeemPageControls() {
 const dialog = $('desktopRedeem');
 if (!dialog.open) return;
 if (desktopRedeemSelection && !sameDesktopRedeemWallet(desktopRedeemSelection)) {
  dialog.close();
  return;
 }
 const vault = selectedRedeemVault();
 const confirmed = desktopRedeemRequest?.status === 'accepted';
 const editing = !working && !desktopRedeemRequest && Boolean(vault);
 $('desktopRedeemVault').disabled = !editing;
 $('desktopRedeemAmount').disabled = !editing;
 $('desktopRedeemMax').disabled = !editing;
 $('desktopRedeemReview').disabled = !editing || !unlocked;
 $('desktopRedeemReview').hidden = Boolean(desktopRedeemRequest);
 $('desktopRedeemCheck').hidden = !desktopRedeemRequest || confirmed || working || Boolean(desktopRedeemCheckRun);
 $('desktopRedeemCheck').disabled = working;
 $('desktopRedeemCancel').hidden = confirmed || working;
 $('desktopRedeemCancel').textContent = desktopRedeemRequest ? 'Close' : 'Cancel';
 $('desktopRedeemDone').hidden = !confirmed;
 $('desktopRedeemDone').disabled = working;
}

function redeemPageIsCurrent(selection) {
 return $('desktopRedeem').open && desktopRedeemSelection === selection && sameDesktopRedeemWallet(selection);
}

function clearDesktopRedeemForm() {
 desktopRedeemVaults = null;
 $('desktopRedeemVault').replaceChildren();
 $('desktopRedeemAmount').value = '';
 $('desktopRedeemSymbol').textContent = '';
 $('desktopRedeemBalance').textContent = '';
 $('desktopRedeemBalance').hidden = true;
 $('desktopRedeemFields').hidden = true;
}

async function loadDesktopRedeemVaults(selection, notice = '') {
 const status = $('desktopRedeemStatus');
 clearDesktopRedeemForm();
 status.textContent = notice || 'Checking holdings and vaults…';
 updateRedeemPageControls();
 try {
  const { redeem } = await appApi({ op: 'wallet-redeem-list', ...selection });
  if (!redeemPageIsCurrent(selection)) return;
  const holdings = redeem.filter(item => BigInt(item.balanceRaw) > 0n);
  const vaults = holdings.flatMap(({familyId, symbol, decimals, vaults}) => vaults
   .filter(vault => BigInt(vault.maxRaw) > 0n)
   .map(vault => ({...vault, id: familyId + ':' + vault.id, vaultId: vault.id, familyId, symbol, decimals})));
  desktopRedeemVaults = { vaults };
  const balance = $('desktopRedeemBalance');
  balance.textContent = 'Verified balances · ' + holdings.map(({balanceRaw, decimals, symbol}) => redeemAmount(balanceRaw, decimals) + ' ' + symbol).join(' · ');
  balance.hidden = holdings.length === 0;
  for (const vault of vaults) {
   const maximum = redeemAmount(vault.maxRaw, vault.decimals);
   $('desktopRedeemVault').add(new Option(vault.symbol + ' · Vault …' + vault.vaultId.slice(-8) + ' · Up to ' + maximum, vault.id));
  }
  $('desktopRedeemSymbol').textContent = vaults.length ? '(' + vaults[0].symbol + ')' : '';
  $('desktopRedeemFields').hidden = vaults.length === 0;
  status.textContent = notice || (!holdings.length ? 'This wallet has no verified demo tokens to redeem.'
   : !vaults.length ? 'No verified vault can redeem this balance right now.'
   : !unlocked ? 'Unlock this wallet to review the redemption.'
   : 'Choose a vault and an amount. Review the KAS payout and network fee in OMA.');
 } catch (error) {
  if (redeemPageIsCurrent(selection)) status.textContent = error.message;
 } finally {
  updateRedeemPageControls();
 }
}

async function checkDesktopRedemption(selection, automatic) {
 if (!redeemPageIsCurrent(selection) || !desktopRedeemRequest || desktopRedeemCheckRun) return;
 const status = $('desktopRedeemStatus');
 const id = desktopRedeemRequest.id;
 const checkRun = {};
 const deadline = Date.now() + 60_000;
 let unavailable = false;
 desktopRedeemCheckRun = checkRun;
 status.textContent = 'Checking Testnet-10 for the saved redemption…';
 updateRedeemPageControls();
 const stillChecking = () => desktopRedeemCheckRun === checkRun && redeemPageIsCurrent(selection);
 try {
  for (let attempt = 0; attempt < (automatic ? 30 : 1); attempt++) {
   if (['accepted', 'rejected'].includes(desktopRedeemRequest.status)) break;
   try {
    const { request } = await appApi({ op: 'check', id });
    if (!stillChecking()) return;
    desktopRedeemRequest = request;
    unavailable = false;
   } catch {
    if (!stillChecking()) return;
    unavailable = true;
   }
   if (!automatic || Date.now() >= deadline || ['accepted', 'rejected'].includes(desktopRedeemRequest.status)) break;
   await waitForKcc20Status(2000);
   if (!stillChecking()) return;
  }
  const { status: settlement, transactionId } = desktopRedeemRequest;
  if (settlement === 'accepted') {
   clearDesktopRedeemForm();
   $('desktopRedeemTitle').textContent = 'Redemption confirmed';
   status.textContent = 'Testnet-10 accepted the redemption. Transaction ' + transactionId;
  } else if (settlement === 'rejected') {
   desktopRedeemRequest = null;
   await loadDesktopRedeemVaults(selection, 'Testnet-10 rejected the saved redemption. Check the current vault and balance before a new review.');
  } else {
   status.textContent = (settlement === 'signed'
    ? 'The signed redemption is saved. Open Saved app signing requests to resume submission.'
    : unavailable
      ? 'Testnet-10 status is unavailable. The signed redemption remains saved.'
      : 'The redemption is saved and confirmation is pending.') + ' Transaction ' + transactionId;
  }
  await refreshAppRequests().catch(() => {});
 } finally {
  if (desktopRedeemCheckRun === checkRun) {
   desktopRedeemCheckRun = null;
   updateRedeemPageControls();
  }
 }
}

async function openDesktopRedeem() {
 const status = $('desktopRedeemStatus');
 if (list?.network !== 'testnet') {
  status.textContent = 'Switch OMA to Testnet-10 to redeem.';
  return;
 }
 if (!publicSelection() || !snapshot?.hasKeyfile) {
  status.textContent = 'Select or import the Testnet-10 wallet that holds your tokens.';
  return;
 }
 const selection = ctx();
 const address = snapshot.address;
 desktopRedeemSelection = selection;
 status.textContent = 'Checking for a saved redemption…';
 try {
  const { requests } = await appApi({ op: 'list' });
  if (!redeemPageIsCurrent(selection)) return;
  desktopRedeemRequest = requests.findLast(row => row.stage === 'redeem' && row.localRedeemPilot &&
   row.source === address && row.network === selection.network && row.hasResult &&
   ['signed', 'pending', 'unknown'].includes(row.status));
  if (desktopRedeemRequest) void checkDesktopRedemption(selection, desktopRedeemRequest.status !== 'signed');
  else await loadDesktopRedeemVaults(selection);
 } catch (error) {
  if (redeemPageIsCurrent(selection)) status.textContent = error.message;
 }
}

$('btnRedeem').addEventListener('click', event => {
 event.preventDefault();
 if (working || $('desktopRedeem').open) return;
 resetDesktopRedeem();
 $('desktopRedeem').showModal();
 action(openDesktopRedeem);
});
$('desktopRedeemCancel').addEventListener('click', () => {
 if (!working && desktopRedeemRequest?.status !== 'accepted') $('desktopRedeem').close();
});
$('desktopRedeemDone').addEventListener('click', () => {
 const selection = desktopRedeemSelection;
 if (working || desktopRedeemRequest?.status !== 'accepted' || !redeemPageIsCurrent(selection)) return;
 $('desktopRedeem').close();
 void view({ op: 'refresh', ...selection }).catch(() => {});
});
$('desktopRedeemCheck').addEventListener('click', () => action(async () => {
 if (desktopRedeemRequest) await checkDesktopRedemption(desktopRedeemSelection, false);
}));
$('desktopRedeem').addEventListener('cancel', event => {
 if (working || desktopRedeemRequest?.status === 'accepted') event.preventDefault();
});
function resetDesktopRedeem() {
 desktopRedeemSelection = null;
 desktopRedeemRequest = null;
 desktopRedeemCheckRun = null;
 clearDesktopRedeemForm();
 $('desktopRedeemTitle').textContent = 'Redeem for KAS';
 $('desktopRedeemStatus').textContent = '';
}
$('desktopRedeem').addEventListener('close', () => {
 if (!$('desktopRedeem').open) resetDesktopRedeem();
});
$('desktopRedeemVault').addEventListener('change', () => {
 const vault = selectedRedeemVault();
 $('desktopRedeemSymbol').textContent = vault ? '(' + vault.symbol + ')' : '';
 $('desktopRedeemAmount').value = '';
 updateRedeemPageControls();
});
$('desktopRedeemMax').addEventListener('click', () => {
 const vault = selectedRedeemVault();
 if (vault) $('desktopRedeemAmount').value = redeemAmount(vault.maxRaw, vault.decimals);
});
$('desktopRedeemReview').addEventListener('click', () => action(async () => {
 const status = $('desktopRedeemStatus');
 const vault = selectedRedeemVault();
 const selection = desktopRedeemSelection;
 try {
  if (desktopRedeemRequest || !unlocked || !vault || !selection || !redeemPageIsCurrent(selection))
   throw Error('Unlock the selected wallet and verify a vault.');
  const decimals = vault.decimals;
  const amount = $('desktopRedeemAmount').value.trim().replace(/^\.(?=\d)/, '0.');
  const parts = /^(\d{1,10})(?:\.(\d+))?$/.exec(amount);
  if (!parts || (parts[2]?.length ?? 0) > decimals)
   throw Error('Enter a token amount with up to ' + decimals + ' decimals.');
  const amountRaw = String(BigInt(parts[1] + (parts[2] ?? '').padEnd(decimals, '0')));
  if (BigInt(amountRaw) === 0n || BigInt(amountRaw) > BigInt(vault.maxRaw))
   throw Error('Choose an amount within the verified balance and vault debt.');
  status.textContent = 'Reading the Kraken demo price…';
  const { request } = await appApi({ op: 'wallet-redeem-begin', ...selection, familyId: vault.familyId, vaultId: vault.vaultId, amountRaw });
  if (!redeemPageIsCurrent(selection)) return;
  status.textContent = 'Review the payout and fee in OMA Desktop. Approve to sign the redemption.';
  const reviewed = await signDStablecoinTransfer(request.id, 'Redemption', {
   submit: async (id, _label, saved) => {
    if (!redeemPageIsCurrent(selection)) return;
    desktopRedeemRequest = saved;
    status.textContent = 'Submitting the signed redemption to Testnet-10…';
    updateRedeemPageControls();
    try {
     const { request } = await appApi({ op: 'wallet-transfer-submit', id });
     if (!redeemPageIsCurrent(selection)) return;
     desktopRedeemRequest = request;
    } catch {
     // A lost submit response can still mean the network received the saved transaction.
    }
    void checkDesktopRedemption(selection, true);
    return true;
   },
  });
  if (redeemPageIsCurrent(selection) && !reviewed)
   status.textContent = 'Redemption cancelled.';
 } catch (error) {
  if (redeemPageIsCurrent(selection)) status.textContent = error.message;
  await refreshAppRequests().catch(() => {});
 }
}));

function dStablecoinTransferQuery(op){
 const {network,id,token,to,amount}=query();
 return {op,network,id,token,to,amount,...(op==='wallet-transfer-begin'&&$('sendComparePriority').checked?{comparePriority:true}:{})};
}
$('btnSend').addEventListener('click',()=>{const final=finalKcc20Selected(),stable=dStablecoinSelected();action(async()=>{
 if(!unlocked)throw Error('Unlock the matching keyfile first.');
 if(stable){
  try{
   const {request}=await appApi(dStablecoinTransferQuery('wallet-transfer-begin'));
   $('sendComparePriority').checked=false;
   await signDStablecoinTransfer(request.id);
  }catch(error){transactionMessage(error.message);throw error;}
  finally{await refreshAppRequests().catch(()=>{});}
  return;
 }
 const {intent}=await api({op:'begin',query:query()});
 if(final){await approveAndSubmitKcc20Send(intent);}
 else{await signAndSubmitWalletSend(intent);}
},!final&&!stable);});
$('btnFeeEstimate').addEventListener('click',()=>action(async()=>{
 if(dStablecoinSelected()){
  const {feeSompi}=await appApi(dStablecoinTransferQuery('wallet-transfer-estimate'));
  $('wSendResult').textContent=`Estimated standard fee: ${units(feeSompi)} KAS. Exact fee is shown before signing.`;
  return;
 }
 const {estimate:e}=await api({op:'estimate',query:query()});$('wSendResult').textContent=e.kind==='estimated'?`Estimated network fee: ${units(e.feeSompi)} KAS. Exact fee is shown before signing.`:`OMA KRC20 requires at least ${e.minimumKasRequiredKas} KAS available. Exact commit and reveal fees are reviewed before signing.`;}));
$('btnMax').addEventListener('click',()=>action(async()=>{const row=snapshot.rows.find(r=>r.id===$('tokenSelect').value);if(!row||row.amount===null)throw Error('Refresh the selected holding first.');if(row.id==='KAS'){$('wAmt').value=units((await api({op:'max',...ctx()})).amountSompi);maxMode=true;$('wSendResult').textContent='MAX: network fee is deducted from the recipient amount.';}else if(row.kind==='kcc20'){const {amountRaw}=await api({op:'kcc20Max',...ctx(),token:row.id});$('wAmt').value=units(amountRaw,row.decimals);maxMode=false;$('wSendResult').textContent='MAX: largest single verified Final KCC20 holder. Estimate fees before sending.';}else if(row.kind==='d-stablecoin'){
 const {amountRaw}=await appApi({op:'wallet-transfer-max',...ctx(),token:row.id});
 $('wAmt').value=units(amountRaw,row.decimals);maxMode=false;
 $('wSendResult').textContent='MAX: largest confirmed D-Stablecoin output.';
 }else{$('wAmt').value=row.amount;maxMode=false;}}));
$('wAmt').addEventListener('input',resetAmount);$('tokenSelect').addEventListener('change',()=>{$('sendComparePriority').checked=false;resetAmount();});$('wTo').addEventListener('input',()=>{$('wSendResult').textContent='Estimate fees or Send to review.';});
$('btnRefresh').addEventListener('click',()=>action(async()=>{refreshVisibleHoldings();if(publicSelection())await operations();}));
$('networkSelect').addEventListener('change',()=>action(async()=>{await view({op:'list',network:$('networkSelect').value});refreshVisibleHoldings();}));
$('walletSelect').addEventListener('change',()=>action(async()=>{await view({op:'select',network:list.network,id:$('walletSelect').value});refreshVisibleHoldings();}));

$('btnWhitelistRefresh').addEventListener('click',()=>action(async()=>showWhitelist((await api({op:'whitelist',...ctx()})).whitelist)));
$('btnWhitelistAdd').addEventListener('click',()=>action(async()=>{showWhitelist((await api({op:'whitelistChange',...ctx(),address:$('whitelistAddress').value.trim(),action:'add'})).whitelist);$('whitelistAddress').value='';}));
$('btnBulkHelperLoad').addEventListener('click',()=>action(async()=>{
 if(!publicSelection())throw Error('Choose a local wallet first.');const f=$('bulkHelperFile').files?.[0];if(!f||f.size>1024*1024)throw Error('Choose a subscriber CSV up to 1 MB.');const row=snapshot.rows.find(r=>r.id===$('tokenSelect').value);if(!row||['kcc20','d-stablecoin'].includes(row.kind)||row.amount===null)throw Error('Refresh holdings and choose a KRC20 coupon token.');
 const tokenMeta={token:row.id,label:label(row),decimals:row.decimals,isKas:row.id==='KAS',isCa:row.id.startsWith('CA:'),ca:row.ca||''};batch=(await api({op:'batchLoad',...ctx(),csv:await f.text(),tokenMeta,amountDisplay:$('wAmt').value.trim()})).batch;showBatch(batch);
}));
$('btnBulkHelperClear').addEventListener('click',()=>{if(!working){batch=null;showBatch(null);$('bulkHelperFile').value='';controls();}});
$('btnBulkHelperExecute').addEventListener('click',()=>action(async()=>{
 if(!unlocked||!batch)throw Error('Unlock the matching source wallet and load a batch.');if(finalKcc20Selected()||dStablecoinSelected()||$('tokenSelect').value!==batch.token||$('wAmt').value.trim()!==batch.amountDisplay)throw Error('Selected KRC20 asset and amount must match the loaded broadcast.');
 try{while(true){const r=await api({op:'batchNext',id:batch.id});batch=r.batch;showBatch(batch);if(r.done)break;await signCommand('send',r.intent);}}
 finally{batch=(await api({op:'batchStatus',...ctx()})).batches.find(b=>b.id===batch.id);showBatch(batch);await operations();}
 message('Broadcast batch submitted. Results are saved locally.');
}));
$('btnBatchNew').addEventListener('click',()=>action(async()=>{if(!batch)throw Error('Load a completed campaign first.');batch=(await api({op:'batchNew',id:batch.id})).batch;showBatch(batch);message('New campaign prepared. Review it, then use Broadcast Batch when ready.');}));
$('btnBatchExport').addEventListener('click',()=>action(async()=>{if(!batch)throw Error('Load or select a batch first.');await api({op:'batchExport',id:batch.id});}));
window.omaDesktop.onSigners(refreshSignerState);
window.omaDesktop.onLock(()=>refreshSignerState([]));
$('btnKeyfileUnlock').addEventListener('click',()=>action(()=>openWalletCredentials('unlock')));
$('btnKeyfileClear').addEventListener('click',()=>action(async()=>{
 const walletId=selectedSlotKey;
 await signerApi({op:'lock',walletId});
 forgetSigner(walletId);
 message('Wallet locked.');
}));
document.addEventListener('submit',e=>e.preventDefault());document.addEventListener('click',e=>{if(e.target.closest('a'))e.preventDefault();});
$('btnCreateWalletMenu').setAttribute('aria-haspopup','dialog');
$('btnCreateWalletMenu').removeAttribute('aria-expanded');
$('btnCreateWalletMenu').addEventListener('click',()=>action(()=>openWalletCredentials('manage')));

action(async()=>{await view({op:'list',network:'mainnet'});refreshVisibleHoldings();});

for(const link of document.querySelectorAll('[data-oma-app]'))link.addEventListener('click',event=>{event.preventDefault();action(async()=>{
 const sent=await window.omaDesktop.openApp(link.dataset.omaApp);
 if(sent?.opened)return;
 if(sent?.loginOpened){message('Sign in to Token Depot in your browser.');return;}
 throw Error('Website navigation was not confirmed.');
});});
$('footerWebsite').addEventListener('click',event=>{event.preventDefault();action(async()=>{await window.omaDesktop.openApp('website');message('Opened Token-Depot.co in your browser.');});});
const homeDosDialog=$('homeDosDialog');
let homeDosDialogState=null;
let homeDosPage='home';
const sameHomeDosWallet=selection=>list?.network==='testnet'&&list.activeId===selection.id;
function showHomeDosMode(state,editing){
 state.editing=editing;
 $('homeDosTarget').hidden=editing;
 $('homeDosTarget').textContent=state.url||'Set your Home DOS address to open it here.';
 $('homeDosEditor').hidden=!editing;
 $('homeDosAddressInput').value=state.url;
 $('homeDosDialogMessage').textContent='';
 $('homeDosPrimary').textContent=editing?'Save':'Open';
 $('homeDosPrimary').disabled=!editing&&!state.url;
 $('homeDosSecondary').hidden=editing;
 $(editing?'homeDosAddressInput':state.url?'homeDosPrimary':'homeDosSecondary').focus();
}
$('homeDosHome').addEventListener('click',event=>{
 event.preventDefault();
 action(async()=>{
  if(!publicSelection()||list.network!=='testnet'||homeDosDialog.open)return;
  const selection=ctx();
  const {url}=await window.omaDesktop.homeDosAddress(selection);
  if(!sameHomeDosWallet(selection))return;
  homeDosDialogState={selection,url,editing:false};
  homeDosDialog.showModal();
  showHomeDosMode(homeDosDialogState,false);
 });
});
$('homeDosSecondary').addEventListener('click',()=>{
 if(!working&&homeDosDialogState)showHomeDosMode(homeDosDialogState,true);
});
$('homeDosCancel').addEventListener('click',()=>{
 if(working||!homeDosDialogState)return;
 if(homeDosDialogState.editing)showHomeDosMode(homeDosDialogState,false);
 else homeDosDialog.close();
});
$('homeDosPrimary').addEventListener('click',()=>action(async()=>{
 const state=homeDosDialogState;
 if(!state||!sameHomeDosWallet(state.selection)){homeDosDialog.close();return;}
 const status=$('homeDosDialogMessage');
 try{
  if(state.editing){
   const {url,error}=await window.omaDesktop.homeDosAddress({...state.selection,url:$('homeDosAddressInput').value});
   if(error)throw Error(error);
   if(homeDosDialogState!==state||!sameHomeDosWallet(state.selection))return;
   state.url=url;
   showHomeDosMode(state,false);
   status.textContent='Address saved.';
   void refreshHomeDos();
   return;
  }
  const result=await window.omaDesktop.openApp(homeDosPage,state.selection);
  if(result?.homeUnpaired)throw Error('Set a Home DOS address first.');
  if(!result?.homeOpened&&!result?.homeQueued)throw Error('Home DOS could not open.');
  homeDosDialog.close();
  if(result.homeQueued&&!result.browserFocused)message('Home DOS opened in the connected browser tab.');
 }catch(error){status.textContent=error.message;}
}));
$('homeDosAddressInput').addEventListener('keydown',event=>{
 if(event.key==='Enter'){event.preventDefault();$('homeDosPrimary').click();}
});
homeDosDialog.addEventListener('cancel',event=>{if(working)event.preventDefault();});
homeDosDialog.addEventListener('click',event=>{if(event.target===homeDosDialog&&!working)homeDosDialog.close();});
homeDosDialog.addEventListener('close',()=>{if(!homeDosDialog.open)homeDosDialogState=null;});

let homeDosRefresh=0;
async function refreshHomeDos(){
 const request=++homeDosRefresh;
 const row=$('homeDosMessage');
 row.hidden=!publicSelection()||list.network!=='testnet';
 if(row.hidden){homeDosPublishReady=false;controls();return;}
 $('homeDosStatus').textContent='';
 homeDosPage='home';
 try{
  const home=await window.omaDesktop.homeDosStatus(ctx());
  if(request!==homeDosRefresh)return;
  homeDosPublishReady=home.status==='connected'&&home.address===snapshot?.address;
  const showConnection=!home.shortcut||new URL(home.shortcut).origin===home.origin;
  homeDosPage=showConnection&&home.status==='signed-out'?'login':'home';
  const status={connected:'Connected',reconnect:'Reconnect','signed-out':'Sign in',unavailable:'Unavailable'}[home.status];
  $('homeDosStatus').textContent=showConnection&&status?' · '+status:'';
  controls();
 }catch{if(request===homeDosRefresh){homeDosPublishReady=false;controls();}}
}
window.omaDesktop.onHomeDosChange(state=>{
 if(state.source==='hosted-buy'){
  const notice=$('hostedConnectionNotice');
  notice.textContent=state.message;
  notice.hidden=!state.message;
 }else if(state.message)message(state.message);
 void refreshHomeDos();
});
window.addEventListener('focus',()=>void refreshHomeDos());
$('btnLogout').addEventListener('click',async event=>{
 event.preventDefault();
 refreshSignerState([]);
 message('Wallets locked. Disconnecting from DOS and Token Depot…');
 try{
  const result=await window.omaDesktop.openApp('logout');
  const siteMessage=result?.websiteLogout==='requested'?'Check Token Depot for sign-out status.':
   result?.websiteLogout==='confirm'?'Confirm sign-out in your Token Depot tab.':'Use Logout in Token Depot to end the website session.';
  message('Wallets locked. '+(result?.disconnected?'':'A service disconnect could not be confirmed. ')+siteMessage);
 }catch{message('Wallets locked. The service disconnect could not be completed.');}
 void refreshHomeDos();
});

const savedRequestPageSize=5;
let automaticAppRequests=true,savedRequestLimit=savedRequestPageSize;
let archiveHistoryStatus=null;
function clearArchiveHistoryStatus(){if(archiveHistoryStatus)archiveHistoryStatus.hidden=true;}
function showArchiveHistoryStatus(text){
 $('appRequestStatus').textContent=text;
 if(!archiveHistoryStatus){
  archiveHistoryStatus=document.createElement('p');
  $('appRequestHistory').insertBefore(archiveHistoryStatus,$('appRequestList'));
 }
 archiveHistoryStatus.textContent=text;archiveHistoryStatus.hidden=false;
 archiveHistoryStatus.scrollIntoView({block:'nearest'});
}
function resetArchiveHistory(){
 savedRequestLimit=savedRequestPageSize;
 clearArchiveHistoryStatus();
 $('appRequestList').replaceChildren();
 $('appRequestsMore').hidden=true;
}
function showAutomaticPreference(enabled){
 if(enabled!==automaticAppRequests)clearArchiveHistoryStatus();
 automaticAppRequests=enabled;
 $('automaticAppRequests').checked=enabled;
}
showAutomaticPreference(true);
async function changeAutomaticPreference(enabled){
 const state=await window.omaDesktop.setAutomaticRequests(enabled);showAutomaticPreference(state.automaticEnabled);return state;
}
$('automaticAppRequests').addEventListener('change',()=>action(async()=>{try{await changeAutomaticPreference($('automaticAppRequests').checked);}catch(error){showAutomaticPreference(automaticAppRequests);throw error;}}));
const appApi=async q=>{const r=await window.omaDesktop.appRequest(q);if(!r.ok)throw Error(r.error||'App request failed.');return r;};
function appRequestStatusText(row){
 if(row.status==='archived')return 'Lock window closed before submission';
 if(row.competingSpend===true)return 'Protected output already spent';
 if(row.operation==='KCC20 issue'&&row.hasResult&&row.status==='unknown')return 'Signed; acceptance not confirmed';
 return row.status;
}
function appNetworkStatusText(row){
 if(row.dk1Swap===true)return (row.sellSymbol||'DK1')+' swap '+row.status+'. Transaction '+row.transactionId;
 if(row.localTransfer===true)return 'Transfer status: '+row.status+'. Transaction '+row.transactionId;
 if(row.status==='archived')return 'The lock window closed before submission. The signed record is retained.';
 if(row.competingSpend===true)return 'Another confirmed transaction spent this protected output. Your signed release is retained.';
 if(row.operation==='KCC20 issue'&&row.hasResult&&['signed','unknown'].includes(row.status))
  return 'Signed result saved; network acceptance is not confirmed. Check the existing Issue on the website for submission status.';
 return 'Chain status: '+row.status+'. App/indexer completion is checked by the website.';
}
async function refreshAppRequests(){
 if(!window.omaDesktop.appRequest)return 0;
 const {requests}=await appApi({op:'list'});
 const rows=requests.filter(row=>row.source===snapshot?.address&&row.network===list?.network)
  .reverse().sort((a,b)=>(b.createdAt??0)-(a.createdAt??0));
 const listNode=$('appRequestList');
 const openOptions=new Set([...listNode.querySelectorAll('details[open]')].map(detail=>detail.dataset.requestId));
 listNode.replaceChildren();
 for(const row of rows.slice(0,savedRequestLimit)){
  const item=document.createElement('div');
  item.className='oma-request-row';
  const label=document.createElement('span');
  const stage=row.stage.replaceAll('_',' ').replaceAll('-',' ');
  label.textContent=[row.operation,stage,appRequestStatusText(row)].join(' · ');
  const options=document.createElement('details');
  options.dataset.requestId=row.id;
  options.open=openOptions.has(row.id);
  const optionSummary=document.createElement('summary');
  optionSummary.textContent='Options';
  const actions=document.createElement('div');
  actions.className='oma-request-actions';
  const button=(title,fn)=>{
   const control=document.createElement('button');
   control.type='button';
   control.textContent=title;
   control.addEventListener('click',()=>action(async()=>{
    try{await fn();}
    catch(error){$('appRequestStatus').textContent=error.message;throw error;}
    finally{await refreshAppRequests();}
   }));
   actions.append(control);
  };
  if(row.websitePurchaseId){
   button('Resume purchase',async()=>{
    const selection=ctx();
    const r=await dosOfferAction(selection,row.websitePurchaseId,false,'resume');
    if(!r?.ok)throw Error(r?.error||'Could not check the saved purchase.');
    if(r.status==='confirmed'){
     await view({op:'refresh',...selection}).catch(()=>{});
     message('Purchase confirmed. Transaction '+r.transactionId);
    }else if(r.status==='rejected')message('Kasplex rejected token delivery. Transaction '+r.transactionId);
    else {
     message('Checking payment and token delivery. Transaction '+r.transactionId);
     watchDosOffer(selection,row.websitePurchaseId,false);
    }
   });
  }else if(row.dk1Swap===true){
   if(!['cancelled','rejected','accepted'].includes(row.status)){
    button(row.status==='prepared'?'Review swap':row.status==='signed'?'Submit saved swap':'Check swap',
     ()=>finishDK1Swap(row,$('appRequestStatus')));
    if(row.status==='prepared')button('Cancel unsigned swap',()=>appApi({op:'cancel',id:row.id}));
   }
  }else if(row.localRedeemPilot===true&&row.status!=='cancelled'){
   if(!['accepted','rejected'].includes(row.status)){
    const label=({'add-collateral':'Vault top-up',close:'Vault close',redeem:'Redemption','open-vault':'Issue'})[row.stage]||'Family deployment';
    if(row.status==='prepared'){
     button('Review '+label.toLowerCase(),()=>signDStablecoinTransfer(row.id,label));
     button('Cancel unsigned request',()=>appApi({op:'cancel',id:row.id}));
    }else if(row.status==='signed')button('Submit saved transaction',()=>submitDStablecoinTransfer(row.id,label));
    else button('Check network status',async()=>{
     const r=await appApi({op:'check',id:row.id});
     $('appRequestStatus').textContent=label+' '+r.request.status+'. Transaction '+r.request.transactionId;
     if(r.request.status==='accepted')await view({op:'refresh',...ctx()}).catch(()=>{});
    });
   }
  }else if(row.localTransfer===true&&row.status!=='cancelled'){
   if(row.status==='prepared'){
    button('Review and send',async()=>{if(!unlocked)throw Error('Unlock the matching wallet first.');await signDStablecoinTransfer(row.id);});
    button('Cancel unsigned transfer',async()=>{await appApi({op:'cancel',id:row.id});});
   }else if(row.status==='signed')button('Submit saved transfer',()=>submitDStablecoinTransfer(row.id));
   else button('Check network status',async()=>{
    const r=await appApi({op:'check',id:row.id});$('appRequestStatus').textContent=appNetworkStatusText(r.request);
    if(r.request.status==='accepted')await view({op:'refresh',...ctx()}).catch(()=>{});
   });
  }else if(row.status!=='cancelled'){
   if(!row.hasResult){button('Review and sign',async()=>{if(!unlocked)throw Error('Unlock the matching wallet first.');const {input}=await appApi({op:'input',id:row.id});const result=await signCommand('signApp',input);await appApi({op:'save',result});$('appRequestStatus').textContent=issueState?.requestId===row.id?'Signed and saved locally. Returning the result automatically.':'Signed and saved locally. Export the result and return it to the same app. Nothing was broadcast by this wallet.';});button('Cancel unsigned request',async()=>{await appApi({op:'cancel',id:row.id});$('appRequestStatus').textContent='Unsigned local request cancelled.';});}
   else if(row.competingSpend===true){button('Export saved record',async()=>{const r=await appApi({op:'export',id:row.id});$('appRequestStatus').textContent=r.exported?'Signed public record exported for reference.':'Export cancelled. The signed record remains saved.';});}
   else if(row.status==='archived'){button('View archive status',async()=>{const r=await appApi({op:'check',id:row.id});$('appRequestStatus').textContent=appNetworkStatusText(r.request);});}
   else if(row.canArchiveExpiredLock===true){
    button('Archive expired lock',async()=>{
     try{
      const r=await appApi({op:'archive-expired-lock',id:row.id});
      showArchiveHistoryStatus(r.request.status==='archived'?appNetworkStatusText(r.request):
       'Archive cancelled. The signed record remains saved.');
     }catch(error){showArchiveHistoryStatus(error.message);throw error;}
    });
    button('Export saved record',async()=>{
     const r=await appApi({op:'export',id:row.id});
     $('appRequestStatus').textContent=r.exported?'Signed public record exported for reference.':'Export cancelled. The signed record remains saved.';
    });
    button('Check network status',async()=>{const r=await appApi({op:'check',id:row.id});$('appRequestStatus').textContent=appNetworkStatusText(r.request);});
   }
   else{button('Export signed result',async()=>{const r=await appApi({op:'export',id:row.id});$('appRequestStatus').textContent=r.exported?'Signed public result exported. Import it in the same app to submit.':'Export cancelled; signed result remains saved.';});button('Check network status',async()=>{const r=await appApi({op:'check',id:row.id});$('appRequestStatus').textContent=appNetworkStatusText(r.request);});}
  }
  item.append(label);
  if(actions.childElementCount){options.append(optionSummary,actions);item.append(options);}
  listNode.append(item);
 }
 if(!rows.length){
  const empty=document.createElement('p');
  empty.textContent='No saved app requests for this wallet.';
  listNode.append(empty);
 }
 const more=$('appRequestsMore'),remaining=rows.length-savedRequestLimit;
 more.hidden=remaining<=0;
 more.textContent='Show '+Math.min(savedRequestPageSize,Math.max(0,remaining))+' more';
 controls();
 return rows.length;
}
$('appIdentityExport').addEventListener('click',()=>action(async()=>{const r=await appApi({op:'identity',...ctx()});$('appRequestStatus').textContent=r.exported?'Public address and public key exported. No keys or keyfile were exported.':'Export cancelled.';}));
$('appRequestLoad').addEventListener('click',()=>action(async()=>{const f=$('appRequestFile').files?.[0];if(!f||f.size>512*1024)throw Error('Choose an unsigned app request JSON up to 512 KB.');try{
  const text=await f.text();
  let pilot=false;
  try{pilot=JSON.parse(text)?.profile==='oma-d-stablecoins-testnet-v1';}catch{/* Let the main process report an invalid file. */}
  if(!pilot)await changeAutomaticPreference(false);
  await appApi({op:'load',text});await refreshAppRequests();$('appRequestHistory').open=true;$('appRequestHistory').scrollIntoView({block:'start'});$('appRequestStatus').textContent='Request loaded. Unlock this wallet, then Review and sign.';}catch(e){$('appRequestStatus').textContent=e.message;throw e;}}));
$('appRequestsRefresh').addEventListener('click',()=>action(async()=>{
 clearArchiveHistoryStatus();
 await refreshAppRequests();
}));
$('appRequestsMore').addEventListener('click',()=>action(async()=>{
 savedRequestLimit+=savedRequestPageSize;
 await refreshAppRequests();
}));
$('appRequestHistory').addEventListener('toggle',()=>{if($('appRequestHistory').open&&!working)action(refreshAppRequests);});

// Automatic transport asks the same worker and native approval path to sign; it never supplies keys.
let issueState=null;const issueStates=new Map(),connectionStates=new Map(),autoReviewed=new Set(),autoRefreshed=new Set(),autoInputRetries=new Map(),autoSignedResults=new Map();
let autoDrainQueued=false,autoRetryEpoch=0,pendingFinalOpenBuy=null,pendingFinalOpenRefund=null;
let pendingDosBuy=null,pendingDosCancel=null,pendingDK1Review=null;
const unsavedDosResults=new Map();
let dosPurchaseCheck=null;
const reviewedFinalOpenBuys=new Set(),reviewedFinalOpenRefunds=new Set();
function selectedPausedRequests(){return [...connectionStates.values()].filter(s=>s.connected&&s.readiness==='ready'&&s.reviewPaused&&s.requestId&&!s.hasResult&&s.walletAddress===snapshot?.address&&s.walletNetwork===list?.network);}
function connectionSummary(){
 if(!automaticAppRequests)return 'Automatic signing requests are off. Saved requests remain available.';
 const address=snapshot?.address,network=list?.network;
 const matching=[...connectionStates.values()].filter(s=>s.paired&&s.walletAddress&&(!address||s.walletAddress===address)&&(!network||s.walletNetwork===network));
 if(!matching.length){
  if([...connectionStates.values()].some(s=>s.walletAddress===address&&s.walletNetwork===network&&/pairing expired/i.test(s.message||'')))
   return 'Website pairing expired. Use Connect Active Wallet in that browser tab.';
  return address?'Selected wallet has no approved website connection.':'No approved website connection.';
 }
 const count=(n,word)=>n+' '+word+(n===1?'':'s');
 if(matching.some(s=>s.readiness==='ready'&&s.intakeBlocked==='wallet_operation'))return 'A saved wallet transaction needs a status check. Open Local transaction history and recovery, then use Check Status. This app request is retained.';
 if(matching.some(s=>s.readiness==='ready'&&s.intakeBlocked==='app_operation'))return 'Covenant Tools is waiting for an earlier request. Open Saved app signing requests to review it.';
 if(matching.some(s=>s.readiness==='ready'&&s.intakeBlocked==='whitelist_destination'))return 'Cov Tools destination is outside the active wallet whitelist.';
 if(matching.some(s=>s.readiness==='ready'&&s.intakeBlocked==='whitelist_maturity'))return 'Cov Tools requires a wallet whitelist address that has matured for 24 hours.';
 const ready=matching.filter(s=>s.connected&&s.readiness==='ready');
 const paused=ready.filter(s=>s.reviewPaused&&s.requestId&&!s.hasResult);
 if(paused.length)return paused.length===1?'Review paused for the selected wallet. Open Troubleshooting to retry the same request.':count(paused.length,'review')+' paused for this wallet. Check website app status, then choose the exact saved request below.';
 const review=ready.filter(s=>s.requestId&&!s.hasResult&&!s.completed);
 if(review.length)return count(review.length,'signing request')+' awaiting review for the selected wallet.';
 const signed=ready.filter(s=>s.requestId&&s.hasResult&&!s.completed);
 if(signed.length)return count(signed.length,'signed request')+' saved; waiting for website or chain confirmation.';
 if(ready.length)return count(ready.length,'approved website login')+' connected to the selected wallet. No signing request is awaiting review.';
 const locked=matching.filter(s=>s.readiness==='locked');
 if(locked.length)return count(locked.length,'approved website login')+' waiting for the selected wallet to unlock.';
 if(matching.some(s=>s.browserPresent===false))return 'Approved website tab is not responding. Return to that tab; the pairing is retained.';
 return 'Approved website connection is temporarily unavailable. Retry the connection; saved requests are retained.';
}
function renderConnectionSummary(){
 const node=$('appConnectionStatus'),next=connectionSummary(),paused=selectedPausedRequests(),button=$('appConnectionRestart');
 if(node&&node.textContent!==next)node.textContent=next;
 if($('openOfferDialog').open)for(const button of $('openOfferQueue').querySelectorAll('button'))button.disabled=working||
  (button.dataset.offerAction==='publish'?button.dataset.lockPending==='true'||!connectedForPublish(button.dataset.offerMode,button.dataset.sellSymbol):!unlocked);
 button.textContent=paused.length>1?'Retry selected request':paused.length===1?'Retry saved request':'Reconnect apps';
 let picker=document.getElementById('appPausedRequestPicker');
 if(paused.length<2){picker?.remove();return;}
 if(!picker){picker=document.createElement('select');picker.id='appPausedRequestPicker';picker.setAttribute('aria-label','Saved request to retry');button.after(picker);}
 const selected=picker.value;picker.replaceChildren();
 const blank=document.createElement('option');blank.value='';blank.textContent='Choose saved request';picker.append(blank);
 for(const state of paused){const option=document.createElement('option');option.value=state.requestId;option.textContent=(state.stage||'Review')+' · '+(state.operationId||'').slice(0,8)+' · '+state.requestId.slice(0,8);picker.append(option);}
 picker.value=paused.some(s=>s.requestId===selected)?selected:'';
}
function queueAutomaticIssue(){
 if(!issueStates.size&&!pendingFinalOpenBuy&&!pendingFinalOpenRefund&&!pendingDosBuy&&!pendingDosCancel&&!pendingDK1Review||autoDrainQueued)return;
 autoDrainQueued=true;queueMicrotask(async()=>{autoDrainQueued=false;
  if(pendingDK1Review&&!working&&unlocked&&list?.network==='testnet'&&ctx().id===pendingDK1Review.id){
   const {request}=pendingDK1Review;pendingDK1Review=null;
   await action(async()=>{
    try{await finishDK1Swap(request,$('appRequestStatus'));}
    catch(error){$('appRequestStatus').textContent=error.message;}
    await refreshAppRequests();
   });
  }
  if(pendingDosBuy)await reviewDosAction(false);
  if(pendingDosCancel)await reviewDosAction(true);
  if(pendingFinalOpenBuy)await receiveFinalOpenBuy(pendingFinalOpenBuy);
  if(pendingFinalOpenRefund)await receiveFinalOpenRefund(pendingFinalOpenRefund);
  for(const state of issueStates.values())await receiveAutomaticIssue(state,true).catch(e=>{$('appRequestStatus').textContent=e.message+' Open Saved app signing requests, then Troubleshooting.';});
 });
}
function dosOfferAction(selection,operationId,cancelling,op){
 return cancelling?window.omaDesktop.dosCancel({op,cancellationId:operationId,...selection}):
  window.omaDesktop.dosPurchase({op,purchaseId:operationId,...selection});
}
function watchDosOffer(selection,operationId,cancelling,attempt=0){
 clearTimeout(dosPurchaseCheck);
 if(attempt>=60)return;
 dosPurchaseCheck=setTimeout(async()=>{
  if(!unlocked||list?.network!==selection.network||list.activeId!==selection.id)return;
  if(!working){
   try{
    const r=await dosOfferAction(selection,operationId,cancelling,'check');
    if(!r?.ok)return;
    if(r.status===(cancelling?'cancelled':'confirmed')){
     await action(async()=>{
      await view({op:'refresh',...selection}).catch(()=>{});
      message((cancelling?'DOS verified the token return. Transaction ':r.website?'Purchase confirmed. Transaction ':'DOS purchase confirmed. Transaction ')+r.transactionId);
     });
     return;
    }
    if(r.status==='rejected'){
     message(cancelling?'Kasplex rejected the token return. See My Swaps for the transaction.':
      r.website?'Kasplex rejected token delivery. Transaction '+r.transactionId:'Kasplex rejected token delivery. See DOS Offers for the transaction.');
     return;
    }
   }catch{return;}
  }
  watchDosOffer(selection,operationId,cancelling,attempt+1);
 },6000);
}
async function reviewDosAction(cancelling){
 const source=cancelling?null:pendingDosBuy;
 if(working||!unlocked||list?.network!==(source?.network??'testnet')||
   (source?.walletId&&source.walletId!==list.activeId))return;
 clearTimeout(dosPurchaseCheck);
 const operationId=cancelling?pendingDosCancel:source.id;
 const website=source?.website===true;
 if(cancelling)pendingDosCancel=null;else pendingDosBuy=null;
 const resultKey=(cancelling?'cancel:':'buy:')+operationId;
 await action(async()=>{
  const selection=ctx();
  if(source?.finalKcc20){
   message('Checking the Final KCC20 lock and your funding for native review…');
   const started=await finalSpendApi({op:'claim',...selection,offerText:JSON.stringify(source.finalKcc20)});
   await finishFinalOpenSpend(started.operationId);
   return;
  }
  const advance=async op=>{
   const response=await dosOfferAction(selection,operationId,cancelling,op);
   if(!response?.ok)throw Error(response?.error||(cancelling?'Resume cancellation from DOS My Swaps.':'Open the purchase again from DOS Offers.'));
   return response;
  };
  message(cancelling?'Checking the original listing output for native review…':website?'Checking the offer and your funding for native review…':'Checking the DOS offer and your funding for native review…');
  if(unsavedDosResults.has(resultKey)){
   await appApi({op:'save',result:unsavedDosResults.get(resultKey)});
   unsavedDosResults.delete(resultKey);
  }
  let result=await advance('advance');
  if(result.status==='review'){
   const {input}=await appApi({op:'input',id:result.requestId});
   let signed;
   try{signed=await signCommand('signApp',input);}
   catch(error){
    if(error.message!=='Transaction cancelled before signing.')throw error;
    await advance(cancelling?'dismiss':'cancel');
    message(cancelling?'Maker review declined. You can retry from My Swaps.':website?'Purchase cancelled.':'DOS purchase cancelled.');return;
   }
   unsavedDosResults.set(resultKey,signed);
   await appApi({op:'save',result:signed});
   unsavedDosResults.delete(resultKey);
   result=await advance('advance');
  }
  if(result.status===(cancelling?'cancelled':'confirmed')){
   await view({op:'refresh',...selection}).catch(()=>{});
   message((cancelling?'DOS verified the token return. Transaction ':website?'Purchase confirmed. Transaction ':'DOS purchase confirmed. Transaction ')+result.transactionId);
  }else if(result.status==='rejected')message(cancelling?'Kasplex rejected the token return. See My Swaps for the accepted transaction.':
   'The chain accepted the transaction, but Kasplex rejected token delivery. See DOS Offers for the transaction.');
  else if(result.status==='dismissed')message('The unsigned review ended. Retry the listing from My Swaps.');
  else if(result.status==='cancelled')message('Unsigned purchase ended. Return to Offers to start again.');
  else {
   message(cancelling?'Cancellation saved. DOS is checking the exact spend and token return.':
    website?(result.uncertain?'Signed purchase saved. Open Saved app signing requests to resume it.':'Purchase submitted. Checking payment and token delivery.'):
    result.uncertain?'Signed purchase saved. Open it from DOS Offers to check status.':'Purchase submitted. DOS is checking payment and token delivery.');
   watchDosOffer(selection,operationId,cancelling);
  }
 });
}
window.omaDesktop.onDK1Review?.(({id,request,error})=>{
 if(id!==list?.activeId||list?.network!=='testnet')return;
 if(error){$('appRequestStatus').textContent=error;return;}
 pendingDK1Review={id,request};
 queueAutomaticIssue();
});
window.omaDesktop.onDosPurchase?.(({id,website=false,network='testnet',walletId,finalKcc20})=>{
 if(typeof id!=='string'||!id||!['mainnet','testnet'].includes(network))return;
 pendingDosBuy={id,website,network,walletId,finalKcc20};
 if(!unlocked||list?.network!==network)message(network==='mainnet'?'Select and unlock the Mainnet buying wallet.':
  'Select and unlock the paired Testnet-10 wallet to review your purchase.');
 queueAutomaticIssue();
});
window.omaDesktop.onDosCancel?.(({id})=>{
 if(typeof id!=='string'||!id)return;
 pendingDosCancel=id;
 if(!unlocked||list?.network!=='testnet')message('Select and unlock the paired maker wallet to review cancellation.');
 queueAutomaticIssue();
});
$('appConnectionRestart').addEventListener('click',async()=>{
 let resumed;const paused=selectedPausedRequests();
 await action(async()=>{
  if(paused.length){
   const target=paused.length===1?paused[0]:paused.find(s=>s.requestId===document.getElementById('appPausedRequestPicker')?.value);
   if(!target)throw Error('Choose the exact saved request before retrying.');
   const id=target.requestId;
   if(autoSignedResults.has(id))resumed=target;
   else resumed=(await appApi({op:'retry-review',requestId:id})).state;
   autoRetryEpoch++;autoInputRetries.delete(id);autoReviewed.delete(id);
  }else{
   autoRetryEpoch++;autoInputRetries.clear();
   const pausedIds=new Set([...connectionStates.values()].filter(s=>s.reviewPaused).map(s=>s.requestId));
   for(const id of autoReviewed)if(!pausedIds.has(id))autoReviewed.delete(id);
   resumed=await window.omaDesktop.restartAppConnection();
  }
  $('appConnectionStatus').textContent=resumed.message;await refreshAppRequests();
 });
 if(resumed)await receiveAutomaticIssue(resumed);
});
async function receiveFinalOpenBuy(state){
 const intent=state?.finalOpenBuyIntent;
 if(!intent||reviewedFinalOpenBuys.has(intent.id)||working||
   !state.connected||state.readiness!=='ready'||!unlocked||
   list?.network!=='testnet'||snapshot?.address!==intent.identity?.address||
   !signerFor('testnet',intent.identity.address))return;
 reviewedFinalOpenBuys.add(intent.id);
 await action(async()=>{
  try{
   await window.omaDesktop.finalOpenBuyStatus({id:intent.id,status:'reviewing',transactionId:null});
   const started=await finalSpendApi({op:'claim',...ctx(),offerText:intent.offerBlob});
   const result=await finishFinalOpenSpend(started.operationId);
   await window.omaDesktop.finalOpenBuyStatus({id:intent.id,status:result.stage==='accepted'?'accepted':result.stage==='signed'?'paused':'pending',transactionId:result.transactionId||null});
  }catch(e){
   await window.omaDesktop.finalOpenBuyStatus({id:intent.id,status:'paused',transactionId:null}).catch(()=>{});
   $('appRequestStatus').textContent=e.message+' The Final KCC20 purchase stays saved. Return to Offers to retry this offer.';
   throw e;
  }
 });
}
async function receiveFinalOpenRefund(state){
 const intent=state?.finalOpenRefundIntent;
 if(!intent||reviewedFinalOpenRefunds.has(intent.id)||working||
   !state.connected||state.readiness!=='ready'||!unlocked||
   list?.network!=='testnet'||snapshot?.address!==intent.identity?.address||
   !signerFor('testnet',intent.identity.address))return;
 reviewedFinalOpenRefunds.add(intent.id);
 await action(async()=>{
  try{
   await window.omaDesktop.finalOpenRefundStatus({id:intent.id,status:'reviewing',transactionId:null});
   const started=await finalSpendApi({op:'refund',...ctx(),offerId:intent.offerId});
   const result=await finishFinalOpenSpend(started.operationId);
   await window.omaDesktop.finalOpenRefundStatus({id:intent.id,status:result.stage==='accepted'?'accepted':result.stage==='signed'?'paused':'pending',transactionId:result.transactionId||null});
  }catch(e){
   await window.omaDesktop.finalOpenRefundStatus({id:intent.id,status:'paused',transactionId:null}).catch(()=>{});
   $('appRequestStatus').textContent=e.message+' The saved Final KCC20 refund can be checked in Desktop Wallet. Return to My Swaps after checking status.';
   throw e;
  }
 });
}
async function receiveAutomaticIssue(state,replayed=false){
 issueState=state;if(!replayed)showAutomaticPreference(state.automaticEnabled!==false);
 const newFinalOpenBuy=state.finalOpenBuyIntent&&pendingFinalOpenBuy?.finalOpenBuyIntent?.id!==state.finalOpenBuyIntent.id;
 if(state.finalOpenBuyIntent)pendingFinalOpenBuy=state;
 else if(pendingFinalOpenBuy?.connectionId===state.connectionId)pendingFinalOpenBuy=null;
 if(newFinalOpenBuy)queueAutomaticIssue();
 const newFinalOpenRefund=state.finalOpenRefundIntent&&pendingFinalOpenRefund?.finalOpenRefundIntent?.id!==state.finalOpenRefundIntent.id;
 if(state.finalOpenRefundIntent)pendingFinalOpenRefund=state;
 else if(pendingFinalOpenRefund?.connectionId===state.connectionId)pendingFinalOpenRefund=null;
 if(newFinalOpenRefund)queueAutomaticIssue();
 if(state.requestId)issueStates.set(state.requestId,state);
 if(state.requestId&&state.hasResult)autoSignedResults.delete(state.requestId);
 connectionStates.set(state.connectionId||'legacy',state);renderConnectionSummary();controls();
 if(!automaticAppRequests||!state.requestId||working)return;
 if(state.completed){
  if(!autoRefreshed.has(state.operationId)){autoRefreshed.add(state.operationId);await action(async()=>{
   if(state.source===snapshot?.address&&state.network===list?.network)await view({op:'refresh',...ctx()});
   await refreshAppRequests();
   $('appRequestStatus').textContent=state.profile!=='oma-programmable-kas-v1'?'App transaction successful. Token operation confirmed.':
    state.confirmation?.state==='archived'?appNetworkStatusText({status:'archived'}):
    state.confirmation?.state==='rejected'?state.message:'Programmable KAS transaction confirmed.';
  });}
  return;
 }
 const signerKey=signerFor(state.network,state.source);
 if(!state.connected||state.hasResult||!signerKey||autoReviewed.has(state.requestId))return;
 autoReviewed.add(state.requestId);
 await action(async()=>{let signingStarted=false,input=null;try{
  let result=autoSignedResults.get(state.requestId);
  if(!result){
   ({input}=await appApi({op:'input',id:state.requestId}));
   signingStarted=true;
   result=await signCommandFor(signerKey,'signApp',input);
   autoSignedResults.set(state.requestId,result);
  }
  await appApi({op:'save',result});autoSignedResults.delete(state.requestId);autoInputRetries.delete(state.requestId);
  $('appRequestStatus').textContent='Signed and saved locally. Returning the result automatically.';
 }catch(e){
  // Retry only the main-process busy gate before the signer is called.
  // A declined review, signature, or failed save must never trigger automatic re-signing.
  const attempt=(autoInputRetries.get(state.requestId)||0)+1;
  const beforeDialog=/^Public blockchain connection unavailable \(RPC_(?:TIMEOUT|RESOLVER|SOCKET|UNCLASSIFIED)\) before approval\. No signature saved\.$/.test(e.message);
  const sameValidRequest=input?.request?.requestId===state.requestId&&(input.request.expiresAt>Date.now()||!!input.parentResult&&['reveal','offer_list','offer_authorize','direct_authorize'].includes(input.request.stage));
  if((!signingStarted&&e.message==='An app request is already being checked.'&&attempt<=24||beforeDialog&&sameValidRequest&&attempt<=2)&&issueStates.get(state.requestId)?.requestId===state.requestId){
   autoInputRetries.set(state.requestId,attempt);const epoch=autoRetryEpoch;
   $('appRequestStatus').textContent=beforeDialog?'Public blockchain check failed before approval. Retrying this same unsigned request.':'Wallet is finishing another check. This saved request will be reviewed when ready.';
   setTimeout(()=>{if(epoch!==autoRetryEpoch||autoInputRetries.get(state.requestId)!==attempt)return;autoReviewed.delete(state.requestId);if(issueStates.get(state.requestId)?.requestId===state.requestId)queueAutomaticIssue();},beforeDialog?3000:500);
  }else{autoInputRetries.delete(state.requestId);$('appRequestStatus').textContent=e.message+(autoSignedResults.has(state.requestId)?' A signed result remains in this wallet session. Open Saved app signing requests, then Troubleshooting to save it.':' Open Saved app signing requests, then Troubleshooting to retry the same request.');await appApi({op:'report-review-failure',requestId:state.requestId}).catch(()=>{});}
 }
 finally{await refreshAppRequests();}});
}
if(window.omaDesktop.onIssueState){window.omaDesktop.onIssueState(state=>void receiveAutomaticIssue(state));window.omaDesktop.issueState().then(state=>receiveAutomaticIssue(state)).catch(()=>{});}

let appearanceState=null;
const colorsDialog=$('walletColorsDialog');
function showAppearance(state){
 if(!state||!SKINS.includes(state.skinId))return;
 if(colorsDialog.open&&(appearanceState?.id!==state.id||appearanceState?.network!==state.network))
  colorsDialog.close();
 appearanceState=state;
 document.body.setAttribute('data-skin',state.skinId);
 $('walletColors').hidden=!state.unlocked;
}
function renderSkinChoices(){
 const setDefault=$('walletSkinDefault').checked, select=$('walletSkinColor');
 const colors=SKINS.map(id=>new Option(id.split('_').map(word=>word[0].toUpperCase()+word.slice(1)).join(' '),id));
 if(!setDefault)colors.unshift(new Option('Use app default',''));
 select.replaceChildren(...colors);
 select.value=setDefault?appearanceState.defaultSkin:appearanceState.override??'';
}
$('walletColors').addEventListener('click',()=>{
 if(!appearanceState?.unlocked||colorsDialog.open)return;
 const setDefault=$('walletSkinDefault');
 setDefault.checked=setDefault.disabled=!appearanceState.id;
 $('walletSkinStatus').textContent='';
 renderSkinChoices();
 colorsDialog.showModal();
});
$('walletSkinDefault').addEventListener('change',renderSkinChoices);
$('walletSkinCancel').addEventListener('click',()=>colorsDialog.close());
$('walletSkinSave').addEventListener('click',async()=>{
 const {id,network}=appearanceState,button=$('walletSkinSave');
 button.disabled=true;
 try{
  const selection={id,network,scope:$('walletSkinDefault').checked?'default':'wallet',
   skin:$('walletSkinColor').value||null};
  showAppearance(await window.omaDesktop.setWalletSkin(selection));
  colorsDialog.close();
 }catch(error){$('walletSkinStatus').textContent=error.message;}
 finally{button.disabled=false;}
});
if(window.omaDesktop.onAppearanceState){window.omaDesktop.onAppearanceState(showAppearance);window.omaDesktop.appearanceState().then(showAppearance).catch(()=>{});}
