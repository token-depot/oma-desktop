'use strict';
const {app,BrowserWindow,Menu,protocol,session,ipcMain,dialog,clipboard,powerMonitor,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {execFile}=require('node:child_process');
const {createHash}=require('node:crypto');
const {appURL,LOGIN_URL,APPS_URL,ORIGIN,HOME_PAGES,homeURL,homeDosAddress,browserLogoutURL}=require('./app-navigation.cjs');
const {reuseTokenDepotTab}=require('./browser-tab.cjs');
const {createCredentialWindow}=require('./credential-window.cjs');
const NAME='OMA Desktop Wallet';const {PAGE,CONTENT_POLICY,allowRendererResource,authorizedSender,resolveAsset}=require('./security.cjs');
const credentialOperations=new Set(['bind','bindRecovered','creationBind','creationBackup']);
const publicWalletStages=new Set(['kas_status','kcc20_submit_once','kcc20_status']);
app.setName(NAME);const profilePath=path.join(app.getPath('appData'),NAME),sessionPath=path.join(profilePath,'Session');
fs.mkdirSync(sessionPath,{recursive:true,mode:0o700});app.setPath('userData',profilePath);app.setPath('sessionData',sessionPath);
app.commandLine.appendSwitch('disable-http-cache');
protocol.registerSchemesAsPrivileged([{scheme:'oma-wallet',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
let window=null,chain,appSigning,issueConnection,pendingIssueLink=null,appearanceConnection,pendingAppearanceLink=null;
let connectHomeDos=null,pendingDosLink=null;
let connectHostedBuy=null,pendingHostedBuy=null;
let deliverDosPurchase=null,pendingDosPurchase=null;
let deliverDosCancel=null,pendingDosCancel=null;
const dosPurchaseLink=/^oma-issue:\/\/dos-buy\/[a-f0-9]{32}\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const dosCancelLink=/^oma-issue:\/\/dos-cancel\/[a-f0-9]{32}\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
function activatePairedBrowser(browserAppId,url){
 if(!['com.apple.Safari','com.google.Chrome'].includes(browserAppId))return Promise.resolve(false);
 return new Promise(resolve=>execFile('/usr/bin/open',['-b',browserAppId,...(url?[url]:[])],{timeout:5000},error=>resolve(!error)));
}
// Listening does not register a URL scheme. Registration is a separate, user-approved step.
function receiveIssueLink(url){
 if(typeof url!=='string')return;
 if(/^oma-issue-dk1:\/\/dos-connect\/[a-f0-9]{32}\/[A-Za-z0-9_-]{43}$/.test(url))
  url='oma-issue:'+url.slice('oma-issue-dk1:'.length);
 if(/^oma-issue-v0132:\/\/site-connect\/[A-Za-z0-9_-]{43}$/.test(url))
  url='oma-issue:'+url.slice('oma-issue-v0132:'.length);
 if(/^oma-issue:\/\/site-connect\/[A-Za-z0-9_-]{43}$/.test(url)){
  if(!connectHostedBuy){pendingHostedBuy=url;return;}
  window?.show();window?.focus();void connectHostedBuy(url);return;
 }
 if(dosPurchaseLink.test(url)){
  if(!deliverDosPurchase){pendingDosPurchase=url;return;}
  window?.show();window?.focus();deliverDosPurchase(url);return;
 }
 if(dosCancelLink.test(url)){
  if(!deliverDosCancel){pendingDosCancel=url;return;}
  window?.show();window?.focus();deliverDosCancel(url);return;
 }
 if(/^oma-issue:\/\/dos-connect\/[a-f0-9]{32}\/[A-Za-z0-9_-]{43}$/.test(url)){
  if(!connectHomeDos){pendingDosLink=url;return;}
  window?.show();window?.focus();
  void connectHomeDos(url);
  return;
 }
 if(!/^oma-issue:\/\/(?:handoff|pair|appearance)\/[A-Za-z0-9_-]{43}$/.test(url))return;
 window?.show();window?.focus();
 if(url.startsWith('oma-issue://appearance/')){if(!appearanceConnection){pendingAppearanceLink=url;return;}void appearanceConnection.connect(url).catch(()=>{});return;}
 if(!issueConnection){pendingIssueLink=url;return;}
 void issueConnection.connect(url).then(result=>{if(url.startsWith('oma-issue://pair/'))void activatePairedBrowser(result?.browserAppId);}).catch(()=>window?.webContents.send('oma-wallet:issue-state',{connected:false,message:'App connection could not open. Use Open Desktop Wallet on the website again; the file fallback remains available.'}));
}
app.on('open-url',(event,url)=>{event.preventDefault();receiveIssueLink(url);});
if(!app.requestSingleInstanceLock())app.quit();else{
 app.on('second-instance',(_event,argv)=>{window?.show();window?.focus();for(const arg of argv)receiveIssueLink(arg);});
 app.whenReady().then(async()=>{
  const load=file=>import(pathToFileURL(path.join(__dirname,file)).href);
  const [{createWalletRuntime},{createWalletRegistry},{createLocalState},{initializeSDK,createChainRuntime,createRpcPool},{createBroadcast},{createAppSigning},{createAppJournal},{createLocalOfferQueue}]=await Promise.all(['wallet-runtime.mjs','wallet-registry.mjs','local-state.mjs','chain-runtime.mjs','broadcast.mjs','app-signing.mjs','app-journal.mjs','local-offer-queue.mjs'].map(load));
  const [{createTrustedSigners},{createLocalWallet},{checkEnteredWords}]=await Promise.all(
   ['trusted-signers.mjs','wallet-creation.mjs','mnemonic-assist.mjs'].map(load));
  const k=await initializeSDK(),registry=createWalletRegistry(path.join(profilePath,'Wallet List')),state=createLocalState(path.join(profilePath,'Wallet Data'));
  let credentials;
  const confirm=async({title,message,detail,deadline})=>{
   if(!window||window.isDestroyed())return false;
   if(deadline!==undefined&&(!Number.isSafeInteger(deadline)||deadline<=Date.now()))throw Error('App approval timed out. No signature saved.');
   if(title==='Review DK1 Open Swap'||title==='Review DKD1 Open Swap'||title==='Review DKD1 Open Swap'||title==='Review Open Swap purchase'||title==='Review Open Swap cancellation'||title==='Review Programmable KAS'){window.show();window.focus();}
   const abort=deadline===undefined?null:new AbortController();
   const timer=abort?setTimeout(()=>abort.abort(),Math.max(0,deadline-Date.now())):null;
   try{
    const parent=title==='Confirm recovered OMA wallet'?(credentials?.window()??window):window;
    const r=await dialog.showMessageBox(parent,{type:'question',title,message,detail,buttons:['Cancel','Approve'],defaultId:0,cancelId:0,noLink:true,...(abort?{signal:abort.signal}:{})});
    if(abort?.signal.aborted||deadline!==undefined&&Date.now()>=deadline)throw Error('App approval timed out. No signature saved.');
    return r.response===1;
   }finally{if(timer!==null)clearTimeout(timer);}
  };
  const units=s=>{const n=BigInt(s),f=(n%100000000n).toString().padStart(8,'0').replace(/0+$/,'');return (n/100000000n).toString()+(f?'.'+f:'');};
  const chooseFee=async({stage,deadline,standard,priority,extraSompi})=>{
   if(!window||window.isDestroyed())return null;
   if(deadline<=Date.now())throw Error('The review expired. Prepare a fresh transaction.');
   const actions={'swap-lock':'D-Stablecoin swap lock','swap-buy':'D-Stablecoin purchase',transfer:'D-Stablecoin Send',redeem:'Redemption',
    'add-collateral':'Vault top-up',close:'Close vault'};
   const estimate=seconds=>seconds===null?'No estimate at this fee'
    : seconds<1?'Under 1 s':seconds<60?'About '+Math.ceil(seconds)+' s':'About '+Math.ceil(seconds/60)+' min';
   const standardLine='Standard   '+units(standard.feeSompi)+' KAS   ·   '+estimate(standard.estimatedSeconds);
   const priorityLine='Priority      '+units(priority.feeSompi)+' KAS   ·   '+estimate(priority.estimatedSeconds);
   const abort=new AbortController();
   const timer=setTimeout(()=>abort.abort(),Math.max(0,deadline-Date.now()));
   try{
    window.show();window.focus();
    const result=await dialog.showMessageBox(window,{type:'question',title:'Choose network fee',
     message:actions[stage]+' · Choose network fee',
     detail:[standardLine,priorityLine,'Extra for priority: '+units(extraSompi)+' KAS'].join('\n'),
     buttons:['Cancel','Standard','Priority'],defaultId:1,cancelId:0,noLink:true,signal:abort.signal});
    if(abort.signal.aborted||Date.now()>=deadline)throw Error('The review expired. Prepare a fresh transaction.');
    return result.response===1?'standard':result.response===2?'priority':null;
   }finally{clearTimeout(timer);}
  };
  const rpcPool=createRpcPool(k);
  const exportPublic=async(name,text)=>{const r=await dialog.showSaveDialog(window,{defaultPath:name,filters:[{name:'JSON',extensions:['json']}]});if(r.canceled||!r.filePath)return false;fs.writeFileSync(r.filePath,text,{mode:0o600});return true;};
  const kcc20ArtifactBytes=fs.readFileSync(path.join(__dirname,'covenants/oma-kcc20-v1/artifact.json'));
  const {withDStablecoinJournal}=await load('d-stablecoins-journal.mjs');
  const {createLocalDStablecoinRecords}=await load('d-stablecoins-local-holdings.mjs');
  const {createHandoffStore}=await load('handoff-store.mjs');
  const appJournal=withDStablecoinJournal(createAppJournal(path.join(profilePath,'App Requests')),
    createAppJournal(path.join(profilePath,'D-Stablecoin Requests')));
  const holdingRecords=createLocalDStablecoinRecords(appJournal,createHandoffStore(path.join(profilePath,'D-Stablecoin Holding Records')));
  const redeemDeployment=null;
  const {createDemoRedeem}=await load('demo-redeem.mjs');
  const redeemPilot=createDemoRedeem({k,rpcPool,origin:'https://token-depot.com',
   catalogStore:familyId=>createHandoffStore(path.join(profilePath,'Demo Vault History',familyId))});
  const localOffers=createLocalOfferQueue(path.join(profilePath,'Open Offers'));
  let localMakerStore=null,dosBuyer=null,dosCancel=null,hostedBuyer=null;
  chain=createChainRuntime({registry,state,k,rpcPool,appJournal,kcc20ArtifactBytes,assertCanSpend:id=>appSigning.assertCanSpend(id),kasSpendReservations:intent=>appSigning.kasSpendReservations(intent),approve:r=>r.stage==='kcc20_transfer'
   ?confirm({title:'Review Final KCC20 transfer',message:`${r.network.toUpperCase()} · Send Final KCC20`,
    detail:`From: ${r.source}\nTo: ${r.to}\nAsset covenant ID: ${r.assetCovenantId}\nToken amount to send: ${r.requestedRaw} RAW\nSource holder: ${r.sourceRaw} RAW\nRecipient holder: ${r.recipientRaw} RAW\nYour holder change: ${r.holderChangeRaw} RAW\nRecipient KAS carrier: ${units(r.recipientCarrierSompi)} KAS\nYour holder-change carrier: ${units(r.holderChangeCarrierSompi)} KAS\nOrdinary KAS funding: ${units(r.fundingSompi)} KAS\nOrdinary KAS change: ${units(r.walletKasChangeSompi)} KAS\nPlanned network fee: ${units(r.plannedFeeSompi)} KAS\nTransaction ID: ${r.transactionId}\nApprove to sign and automatically submit this exact transfer once. If submission or confirmation is interrupted, the saved result remains available in Desktop Wallet for recovery.`})
   :r.stage==='kcc20_open_maker_lock'
   ?confirm({title:'Review Final KCC20 Open maker lock',message:`${r.network.toUpperCase()} · Lock Final KCC20 for an Open offer`,
    detail:`From: ${r.source}\nAsset covenant ID: ${r.assetCovenantId}\nSource holder: ${r.sourceAmountRaw??r.amountRaw} RAW\nOffered token locked: ${r.amountRaw} RAW\nYour token change: ${r.holderChangeRaw??'0'} RAW\nKAS price for buyer: ${units(r.kasPriceSompi)} KAS\nAuthority carrier for buyer or maker refund: ${units(r.authorityCarrierSompi)} KAS\nHolder carrier locked with token: ${units(r.holderCarrierSompi)} KAS\n${r.holderChangeRaw?`Returned token carrier: ${units(r.holderCarrierSompi)} KAS\n`:''}Ordinary KAS funding: ${units(r.fundingSompi)} KAS\nMaker KAS change: ${units(r.makerKasChangeSompi)} KAS\nPlanned network fee: ${units(r.plannedFeeSompi)} KAS\nOutput order: ${r.holderChangeRaw?'locked token, authority, returned token, KAS change':'locked token, authority, KAS change'}\nLock policy SHA-256: ${r.policySha256}\nTransaction ID: ${r.transactionId}\nApprove to sign this exact maker lock. Submission is a separate, saved one-time step. The maker refund branch is immediately available on-chain; offer TTL only controls public display.`})
   :['kcc20_open_claim','kcc20_open_refund'].includes(r.stage)
   ?confirm({title:`Review Final KCC20 Open ${r.stage==='kcc20_open_claim'?'buyer claim':'maker refund'}`,
    message:`${r.network.toUpperCase()} · ${r.stage==='kcc20_open_claim'?'Buy':r.originalRefund?'Review higher-fee refund for':'Refund'} Final KCC20 Open offer`,
    detail:`From: ${r.source}\nMaker: ${r.makerAddress}\nRecipient: ${r.recipientAddress}\nAsset covenant ID: ${r.assetCovenantId}\nToken amount: ${r.amountRaw} RAW\nKAS price: ${units(r.kasPriceSompi)} KAS\nAuthority carrier: ${units(r.authorityCarrierSompi)} KAS\nHolder carrier: ${units(r.holderCarrierSompi)} KAS\nKAS change: ${units(r.changeSompi)} KAS\nPlanned network fee: ${units(r.plannedFeeSompi)} KAS\nMaker lock transaction: ${r.makerLockTransactionId}\nPolicy SHA-256: ${r.policySha256}\nSpend transaction: ${r.transactionId}${r.originalRefund?'\nOriginal refund transaction: '+r.originalRefund.transactionId+'\nOriginal network fee: '+units(r.originalRefund.feeSompi)+' KAS':''}\nApprove to sign this exact ${r.stage==='kcc20_open_claim'?'claim':'refund'}. Submission is a separate saved one-time step.`})
   :confirm({title:'Review and sign locally',message:`${r.network.toUpperCase()} · ${r.stage==='kas'?'Send KAS':r.stage==='krc_commit'?'KRC20 commit':'KRC20 reveal'}`,
   detail:`From: ${r.source}\nTo: ${r.to}\nAsset: ${r.token}\n${r.token==='KAS'?'Requested KAS: '+r.requestedAmount:'Token amount: '+r.tokenDisplay.amount+' '+r.tokenDisplay.label+' ('+r.tokenDisplay.raw+' base units; decimals '+r.tokenDisplay.decimals+')'}\nThis transaction’s network fee: ${units(r.feeSompi)} KAS\n${r.stage==='kas'?'Recipient receives':r.stage==='krc_commit'?'Commit deposit':'Deposit returned'}: ${units(r.paymentSompi)} KAS\nChange: ${units(r.changeSompi)} KAS\nTransactions: ${r.transactions.length}\n${r.stage==='krc_commit'?'The reveal returns the deposit less its separately reviewed network fee.\n':''}${r.stage==='krc_reveal'?'OMA may rebuild the reveal to meet its fee floor. A changed transaction requires another approval.\n':''}Approve to sign on this Mac and submit these transactions.`})});
  appSigning=createAppSigning({k,registry,state,journal:appJournal,rpcPool,holdingRecords,redeemDeployment,redeemPilot,
    vaultSummaryStore:createHandoffStore(path.join(profilePath,'Verified Vault Summaries')),
    confirm,chooseFee,exportFile:exportPublic,artifactBytes:kcc20ArtifactBytes,connectedOrigin:id=>issueConnection?.connectedOrigin(id),localDosPurchase:id=>hostedBuyer?.reviewDetails(id)??dosBuyer?.reviewDetails(id),localDosCancellation:id=>dosCancel?.reviewDetails(id),localMakerRequest:id=>{try{return Object.values(localMakerStore?.read()||{}).some(record=>Object.values(record.phases||{}).some(phase=>phase.request?.requestId===id));}catch{return false;}}});
  const broadcast=createBroadcast({registry,state,chain,k,confirm});
  const runtime=createWalletRuntime({registry,state,k,chain,broadcast,appJournal,rpcPool,kcc20ArtifactBytes,redeemPilot,confirm,copy:text=>clipboard.writeText(text),exportFile:async(name,text,guard)=>{
   const parent=guard?(credentials?.window()??window):window;
   const r=await dialog.showSaveDialog(parent,{defaultPath:name,filters:[{name:'JSON',extensions:['json']}]});if(r.canceled||!r.filePath)return false;
   guard?.();
   // Explicit native Save for wallet backups and for public transaction receipts.
   const fd=fs.openSync(r.filePath,'w',0o600);try{fs.fchmodSync(fd,0o600);fs.writeFileSync(fd,text);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}return true;
  }});
  const assets=JSON.parse(fs.readFileSync(path.join(__dirname,'asset-manifest.json'),'utf8')),ses=session.fromPartition('oma-wallet-memory',{cache:false});
  ses.setPermissionRequestHandler((_wc,_p,respond)=>respond(false));ses.setPermissionCheckHandler(()=>false);ses.on('will-download',e=>e.preventDefault());
  ses.webRequest.onBeforeRequest((d,respond)=>respond({cancel:!allowRendererResource(d.url)}));
  ses.protocol.handle('oma-wallet',request=>{const item=resolveAsset(path.join(__dirname,'ui'),assets,request);if(!item)return new Response('',{status:403});return new Response(fs.readFileSync(item.file),{headers:{'Content-Type':item.mime,'Content-Security-Policy':CONTENT_POLICY,'Cache-Control':'no-store'}});});
  window=new BrowserWindow({title:NAME+' '+require('./package.json').version,width:1100,height:920,minWidth:800,minHeight:600,backgroundColor:'#020617',show:false,
   webPreferences:{preload:path.join(__dirname,'preload.cjs'),session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,devTools:false,webviewTag:false}});
  const {createAppearanceClient}=await load('appearance-client.mjs');
  localMakerStore=createHandoffStore(path.join(profilePath,'Open Offer Operations'));
  let appearanceNetwork=null;
  const pairedAppearanceSource=()=>{
   if(!appearanceNetwork||!issueConnection)return null;
   try {
    const id=registry.list(appearanceNetwork).activeId;
    const identity=id&&appSigning.publicIdentity({network:appearanceNetwork,id});
    return identity?issueConnection.appearanceSource(identity):null;
   }catch{return null;}
  };
  appearanceConnection=createAppearanceClient({origin:ORIGIN,store:createHandoffStore(path.join(profilePath,'Appearance')),
   pairedSource:ORIGIN==='https://token-depot.com'?pairedAppearanceSource:null});
  const {createIssueConnection,createIssueConnections}=await load('issue-connection.mjs');
  const {dk1ListingDuration}=await load('d-stablecoins-open-offer.mjs');
  const {DKD1_TESTNET_FAMILY}=await load('d-stablecoins-request.mjs');
  const {createAppPreferences}=await load('app-preferences.mjs');
  const appPreferences=createAppPreferences(path.join(profilePath,'App Preferences'));
  const unlockedWallets=createTrustedSigners({k,artifactBytes:kcc20ArtifactBytes,registry,state,
   stage:(id,body)=>chain.stage(id,body),review:(details,transactions)=>chain.review(details,transactions),
   executeApp:query=>appSigning.execute(query),onChange:()=>queueMicrotask(publishSignerState)});
  credentials=createCredentialWindow({BrowserWindow,session,ipcMain,walletWindow:()=>window,registry,
   walletNetwork:()=>appearanceNetwork,
   skinFor:selection=>{
    try{return localAppearance.status(selection).skinId;}
    catch{return 'classic_teal';}
   },
   signerBusy:unlockedWallets.busy,create:input=>createLocalWallet(k,input),
   unlock:unlockedWallets.unlock,
   checkWords:input=>checkEnteredWords(k,input),bind:(query,guard)=>runtime.execute(query,{guard}),
   saveBackup:(query,guard)=>runtime.execute(query,{guard}),onInterrupted:lockTrustedWallets});
  const homeDosPath=path.join(profilePath,'Home DOS');
  const {createHomeDos,loadHomeDosTrust}=await load('home-dos.mjs');
  function dosWallet(selection){
   if(selection?.network!=='testnet'||typeof selection.id!=='string'||
      registry.list('testnet').activeId!==selection.id)
    throw Error('Select the matching Testnet-10 wallet.');
   return appSigning.publicIdentity(selection);
  }
  function websiteWallet(selection){
   if(!['mainnet','testnet'].includes(selection?.network)||typeof selection.id!=='string'||
      registry.list(selection.network).activeId!==selection.id)
    throw Error('Select the wallet on the offer network.');
   return appSigning.publicIdentity(selection);
  }
  const walletUnlocked=selection=>appearanceNetwork===selection.network&&unlockedWallets.has(selection.id);
  const {verifyFinalKcc20OpenOffer}=await load('final-kcc20-open-offer.mjs');
  let homeDos=null,homeDosError='';
  try {
   const origins=loadHomeDosTrust(homeDosPath);
   if(origins!==null)homeDos=createHomeDos({origins,store:createHandoffStore(homeDosPath),
    selectedWallet:dosWallet,confirm,isReady:selection=>appearanceNetwork==='testnet'&&unlockedWallets.has(selection.id)});
  }catch{
   homeDosError='Home DOS settings are unavailable.';
  }
  const homeDosAddresses=createHandoffStore(path.join(profilePath,'Home DOS Addresses'));
  const homeDosAddressKey=selection=>createHash('sha256').update('home-dos-address\n'+selection.network+'\n'+selection.id).digest('hex');
  const pairedHomeDosOrigin=selection=>state.vault(selection.id)?homeDos?.route(selection):null;
  function homeDosAddressFor(selection,addresses=homeDosAddresses.read()){
   return homeDosAddress(addresses[homeDosAddressKey(selection)]?.url??'')??LOGIN_URL;
  }
  ipcMain.handle('oma-wallet:home-dos-address',(event,query)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   const editing=Object.hasOwn(query??{},'url');
   if(!query||Object.getPrototypeOf(query)!==Object.prototype||
      Object.keys(query).sort().join(',')!==(editing?'id,network,url':'id,network')||
      query.network!=='testnet'||appearanceNetwork!==query.network||typeof query.id!=='string'||
      registry.list('testnet').activeId!==query.id)throw Error('Select the Testnet-10 wallet for this Home DOS address.');
   const addresses=homeDosAddresses.read(), key=homeDosAddressKey(query);
   if(editing){
    let url;
    try{url=homeDosAddress(query.url);}
    catch(error){return {error:error.message};}
    if(url)addresses[key]={url};
    else delete addresses[key];
    homeDosAddresses.write(addresses);
   }
   return {url:homeDosAddressFor(query,addresses)};
  });
  const {createHostedBuyConnection}=await load('hosted-buy-connection.mjs');
  const hostedNotice=message=>message==='The website connection expired.'
   ?'Offers connection expired. App signing may still be connected; check App signing requests below.':message;
  const hostedBuy=createHostedBuyConnection({
   selected:()=>{const network=appearanceNetwork;
    const list=['mainnet','testnet'].includes(network)?registry.list(network):null;
    const id=list?.activeId,wallet=list?.wallets.find(item=>item.id===id),publicKey=id?state.vault(id)?.publicKey:null;
    return id&&wallet&&publicKey?{network,id,unlocked:unlockedWallets.has(id),
      identity:{kind:'oma-public-wallet',version:1,network,address:wallet.address,publicKey}}:null;},
   confirm,deliver:async(selection,quote)=>{
    if(quote.dk1){
     const id=selection.id;
     const request=await appSigning.beginDK1Buy(selection,quote.dk1.offer,{publishedAt:quote.dk1.publishedAt,quote});
     if(appearanceNetwork!=='testnet'||registry.list('testnet').activeId!==id||!unlockedWallets.has(id))return;
     window?.show();window?.focus();
     window?.webContents.send('oma-wallet:dk1-review',{id,request});
     return;
    }
    if(quote.finalKcc20){
     const packet=quote.finalKcc20;
     const {offerId,transactionId}=await verifyFinalKcc20OpenOffer(k,kcc20ArtifactBytes,packet);
     if(selection.network!=='mainnet'||packet.networkId!=='mainnet'||
       quote.offerId!==`mainnet:final_kcc20_open_v1:${transactionId}:0`||
       quote.maker!==packet.maker.address||quote.askSompi!==packet.kasPriceSompi||
       quote.asset?.ca!==packet.token.assetCovenantId||quote.amount!==packet.token.amountRaw||
       quote.expiresAt!==(packet.expiresAt?Date.parse(packet.expiresAt):null)||
       quote.validUntil<=Date.now()||websiteWallet(selection).address!==selection.identity.address||
       !walletUnlocked(selection))throw Error('The quoted Final KCC20 offer or selected wallet changed.');
     window?.show();window?.focus();
     window?.webContents.send('oma-wallet:dos-purchase-link',{
      id:offerId,website:true,network:selection.network,walletId:selection.id,finalKcc20:packet
     });
     return;
    }
    const id=hostedPurchaseSource.accept(selection,quote);
    if(!purchaseLinks.has(id)&&purchaseLinks.size>=32)throw Error('Finish the current purchase before opening another.');
    purchaseLinks.set(id,{website:true});
    window?.show();window?.focus();
    window?.webContents.send('oma-wallet:dos-purchase-link',{
     id,website:true,network:selection.network,walletId:selection.id
    });
   },
   report:message=>window?.webContents.send('oma-wallet:home-dos-change',{source:'hosted-buy',message:hostedNotice(message)}),
   connectAppPair:async(url,identity)=>{
    if(!issueConnection)throw Error('OMA app connection is still starting. Try Connect Active Wallet again.');
    return issueConnection.connectApproved(url,identity);
   },
   resolvePairedBrowser:async identity=>{
    const login=await issueConnection?.websiteLogin(identity.address);
    return login?.activeTab===true&&login.walletAddress===identity.address?login.browserAppId:null;
   },
   activateBrowser:activatePairedBrowser
  });
  connectHostedBuy=async url=>{
   try {if(await hostedBuy.connect(url))window?.webContents.send('oma-wallet:home-dos-change',{source:'hosted-buy',message:''});}
   catch(error){window?.webContents.send('oma-wallet:home-dos-change',{source:'hosted-buy',message:hostedNotice(String(error.message))});}
  };
  function syncDosReadiness(report=false){
   hostedBuy?.walletChanged();
   if(!homeDos)return;
   const id=appearanceNetwork==='testnet'?registry.list('testnet').activeId:null;
   const selection=id?{network:'testnet',id}:null;
   void homeDos.updateBrowserReadiness(selection).catch(()=>{}).finally(()=>{
    if(report)window?.webContents.send('oma-wallet:home-dos-change',{message:''});
   });
  }
  function publishSignerState(){
   if(!window||window.isDestroyed())return;
   window.webContents.send('oma-wallet:signers',unlockedWallets.enumerate());
   refreshLocalAppearance();
   syncDosReadiness(true);
   issueConnection?.walletChanged();
  }
  function lockTrustedWallets(){
   credentials.close();
   unlockedWallets.lockAll();
   if(window&&!window.isDestroyed())window.webContents.send('oma-wallet:lock');
  }
  const purchaseLinks=new Map(),cancelLinks=new Map();
  const [buyerBuilder,cancelBuilder,{createOpenCancelCoordinator}]=await Promise.all(
   ['open-buyer-builder.mjs','open-cancel-builder.mjs','open-cancel-coordinator.mjs'].map(load));
  const testnetUnlocked=selection=>appearanceNetwork==='testnet'&&unlockedWallets.has(selection.id);
  dosCancel=createOpenCancelCoordinator({k,rpcPool,appSigning,journal:appJournal,
   store:createHandoffStore(path.join(profilePath,'DOS Open Cancellations')),homeDos,localOrigin:ORIGIN,
   selectedWallet:websiteWallet,isReady:walletUnlocked,builder:cancelBuilder,
   normalizeDesktopOfferTransaction:buyerBuilder.normalizeDesktopOfferTransaction});
  const [{createOpenBuyerCoordinator},{createHostedOpenPurchaseSource}]=await Promise.all(
   ['open-buyer-coordinator.mjs','hosted-open-purchase.mjs'].map(load));
  const websitePurchases=createHandoffStore(path.join(profilePath,'Website Open Purchases'));
  const {createLocalAppearance,hasLocalTdplusPurchase}=await load('local-appearance.mjs');
  const localAppearance=createLocalAppearance({
   store:createHandoffStore(path.join(profilePath,'Wallet Colors')),
   hasPurchase:()=>hasLocalTdplusPurchase(websitePurchases.read(),appJournal),
  });
  const appearanceSelection=()=>({network:appearanceNetwork,
   id:appearanceNetwork?registry.list(appearanceNetwork).activeId:null});
  function refreshLocalAppearance(){
   try{
    const appearance=localAppearance.status(appearanceSelection());
    window?.webContents.send('oma-wallet:appearance-state',appearance);
   }
   catch{/* Appearance storage is independent of wallet operations. */}
  }
  ipcMain.handle('oma-wallet:appearance-state',event=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   return localAppearance.status(appearanceSelection());
  });
  ipcMain.handle('oma-wallet:set-wallet-skin',(event,query)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   const current=appearanceSelection();
   if(!query||Object.keys(query).sort().join(',')!=='id,network,scope,skin'||
      query.network!==current.network||query.id!==current.id)
    throw Error('The selected wallet changed. Open Wallet colors again.');
   return localAppearance.set(current,query);
  });
  const hostedPurchaseSource=createHostedOpenPurchaseSource({k,store:websitePurchases,
   journal:appJournal,rpcPool,selectedWallet:websiteWallet});
  hostedBuyer=createOpenBuyerCoordinator({k,rpcPool,appSigning,journal:appJournal,store:websitePurchases,
   homeDos:hostedPurchaseSource,selectedWallet:websiteWallet,isReady:walletUnlocked,builder:buyerBuilder,hosted:true});
  if(homeDos){
   dosBuyer=createOpenBuyerCoordinator({k,rpcPool,appSigning,journal:appJournal,
    store:createHandoffStore(path.join(profilePath,'DOS Open Purchases')),homeDos,
    selectedWallet:dosWallet,isReady:testnetUnlocked,builder:buyerBuilder});
  }
  ipcMain.handle('oma-wallet:dos-purchase',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).sort().join(',')!=='id,network,op,purchaseId'||
       !['mainnet','testnet'].includes(q.network)||typeof q.id!=='string'||!['advance','cancel','check','resume'].includes(q.op))
     throw Error('Invalid Open Swap purchase action.');
    const selection={network:q.network,id:q.id}, entry=purchaseLinks.get(q.purchaseId);
    const website=entry?.website===true||
     q.op==='resume'&&hostedPurchaseSource.resumable(selection).includes(q.purchaseId);
    if(!website&&(q.network!=='testnet'||!entry||!dosBuyer||q.op==='resume'))
     throw Error('Open the purchase from Offers or resume it from App signing requests.');
    if(['advance','resume'].includes(q.op)&&walletUnlocked(selection)){
     (website?websiteWallet:dosWallet)(selection);
     await chain.recheckUnresolved(q.id);
    }
    const reply=await (website?hostedBuyer:dosBuyer).advance(selection,website?q.purchaseId:entry,
     q.purchaseId,q.op==='resume'?'advance':q.op);
    if(reply.status==='pending'&&website)purchaseLinks.set(q.purchaseId,{website:true});
    if(['confirmed','rejected','cancelled'].includes(reply.status))purchaseLinks.delete(q.purchaseId);
    if(website&&reply.status==='confirmed')refreshLocalAppearance();
    return {ok:true,...reply,website};
   }catch(error){return {ok:false,error:String(error?.message||'DOS purchase unavailable.').slice(0,280)};}
  });
  ipcMain.handle('oma-wallet:dos-cancel',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).sort().join(',')!=='cancellationId,id,network,op'||
       q.network!=='testnet'||typeof q.id!=='string'||!['advance','dismiss','check'].includes(q.op)||!cancelLinks.has(q.cancellationId)||!dosCancel)
     throw Error('Start this cancellation from your connected home DOS My Swaps.');
    if(q.op==='advance'&&appearanceNetwork==='testnet'&&unlockedWallets.has(q.id)){
     dosWallet({network:q.network,id:q.id});
     await chain.recheckUnresolved(q.id);
    }
    const reply=await dosCancel.advance({network:q.network,id:q.id},cancelLinks.get(q.cancellationId),q.cancellationId,q.op);
    if(['cancelled','rejected','dismissed'].includes(reply.status))cancelLinks.delete(q.cancellationId);
    return {ok:true,...reply};
   }catch(error){return {ok:false,error:String(error?.message||'DOS cancellation unavailable.').slice(0,280)};}
  });
  connectHomeDos=async url=>{
   const report=(message='')=>window?.webContents.send('oma-wallet:home-dos-change',{message});
   try{
    if(!homeDos)throw Error(homeDosError||'This Home DOS has not been provisioned.');
    if(appearanceNetwork!=='testnet')throw Error('Select and unlock your Testnet-10 wallet, then open the DOS approval link again.');
    const id=registry.list('testnet').activeId;
    const result=await homeDos.pair({network:'testnet',id},url);
    report(result.status==='cancelled'?'Home DOS connection cancelled.':'');
   }catch(error){report(String(error?.message||'Home DOS connection failed.').slice(0,240));}
  };
  ipcMain.handle('oma-wallet:home-dos-status',async(event,selection)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   if(!selection||Object.getPrototypeOf(selection)!==Object.prototype||
      Object.keys(selection).sort().join(',')!=='id,network'||typeof selection.id!=='string'||
      selection.network!=='testnet')throw Error('Invalid Home DOS wallet selection.');
   const shortcut=homeDosAddressFor(selection);
   const home=homeDos ? await homeDos.status(selection) : {status:homeDosError?'unavailable':'disabled'};
   return {...home,shortcut};
  });
  const walletState=identity=>{
   if(!identity)return {identity:null,readiness:'locked'};
   const wallets=registry.list(identity.network).wallets;
   const match=wallets.find(w=>w.address===identity.address&&state.vault(w.id)?.publicKey===identity.publicKey);
   return match?{identity,readiness:unlockedWallets.has(match.id)?'ready':'locked'}:{identity:null,readiness:'wrong_wallet'};
  };
  const {checkKcc20OpenLivePair}=await load('transaction-recovery.mjs');
  const matchingRefunds=(record,offer)=>state.operations(record.walletId).filter(op=>
   op.build?.stage==='kcc20_open_refund_public_build'&&op.status!=='cancelled'&&
   op.offerId===record.offerId&&op.intent?.walletId===record.walletId&&
   op.intent.network===record.network&&op.intent.address===record.maker&&
   op.intent.makerOperationId===`OP_${record.operationId}`&&
   op.intent.makerLockTransactionId===offer.lock.transactionId);
  const acceptedRefund=refunds=>refunds.find(op=>op.status==='complete'&&
   op.phases?.kcc20_open_spend_submit?.status==='accepted')?.phases.kcc20_open_spend_submit.transactionId??null;
  const finalOfferLive=async(offer,rpc)=>{
   if(!rpc)return 'unknown';
   try{
    const checkedRpc={async getUtxosByAddresses(request){
     const response=await rpc.getUtxosByAddresses(request);
     const seen=new Set();
     for(const entry of response.entries??[]){
      const outpoint=entry?.outpoint?.toJSON?.()??entry?.outpoint;
      if(outpoint?.transactionId!==offer.lock.transactionId||![0,1].includes(outpoint.index))continue;
      if(seen.has(outpoint.index))throw Error('Duplicate Final KCC20 lock output.');
      seen.add(outpoint.index);
     }
     return response;
    }};
    const network=offer.networkId==='mainnet'?'mainnet':'testnet';
    const evidence=await checkKcc20OpenLivePair({k,network,text:offer.lock.transaction,rpc:checkedRpc});
    if(evidence.transactionId!==offer.lock.transactionId)return 'unknown';
    if(evidence.status==='live')return 'live';
    return evidence.reason==='kcc20_maker_lock_pair_unavailable'?'closed':'unknown';
   }catch{return 'unknown';}
  };
  const syncedFinalRpc=async(network='testnet')=>{
   try{
    const rpc=await rpcPool.get(network);
    const [info,sync]=await Promise.all([rpc.getServerInfo(),rpc.getSyncStatus()]);
    if(info.networkId===(network==='mainnet'?'mainnet':'testnet-10')&&info.hasUtxoIndex===true&&info.isSynced===true&&sync.isSynced===true)return rpc;
   }catch{/* Chain evidence remains unknown. */}
   return null;
  };
  const privateOpenOffers=identity=>{
   if(identity?.network!=='testnet'||walletState(identity).readiness!=='ready')return [];
   const {activeId,wallets}=registry.list('testnet');
   if(!wallets.some(w=>w.id===activeId&&w.address===identity.address&&state.vault(w.id)?.publicKey===identity.publicKey))return [];
   return localOffers.list(activeId).flatMap(record=>{
    const packet=JSON.parse(record.offerBlob);
    if(packet.mode!=='final_kcc20_open_v1'||record.network!=='testnet'||record.maker!==identity.address||
       packet.maker.publicKey!==identity.publicKey)return [];
    return [{
     offerId:record.offerId,lockId:packet.lock.transactionId,assetId:packet.token.assetCovenantId,
     extension:packet.token.extensionCommitmentHex,termsCommitment:packet.termsCommitment,
     symbol:packet.token.symbol,amountRaw:packet.token.amountRaw,decimals:packet.token.decimals,
     priceSompi:packet.kasPriceSompi,authoritySompi:packet.authorityCarrierSompi,
     createdAt:packet.createdAt,expiresAt:packet.expiresAt,
     refundId:acceptedRefund(matchingRefunds(record,packet))
    }];
   });
  };
  const pairStore=createHandoffStore(path.join(profilePath,'App Connections'));
  const showAppConnection=state=>window?.webContents.send('oma-wallet:issue-state',state);
  issueConnection=createIssueConnections({origin:ORIGIN,appSigning,confirm,store:pairStore,walletState,privateOpenOffers,
   returnToBrowser:activatePairedBrowser,
   appearanceChanged:ORIGIN==='https://token-depot.com'?()=>{void appearanceConnection.refreshPaired();}:null,automaticEnabled:appPreferences.get(),saveAutomatic:appPreferences.set,notify:state=>{showAppConnection(state);if(state.completed)void appearanceConnection.refresh();}});
  const {createOpenMakerCoordinator}=await load('open-maker-coordinator.mjs');
  const openMaker=createOpenMakerCoordinator({k,rpcPool,registry,runtime,appSigning,journal:appJournal,store:localMakerStore,queue:localOffers,origin:ORIGIN});
  const {createFinalOpenMakerCoordinator}=await load('final-open-maker-coordinator.mjs');
  const finalOpenMaker=createFinalOpenMakerCoordinator({chain,state,queue:localOffers,registry,
   appSigning,k,artifactBytes:kcc20ArtifactBytes,confirm});
  const {createFinalOpenSpendCoordinator}=await load('final-open-spend-coordinator.mjs');
  const finalOpenSpend=createFinalOpenSpendCoordinator({chain,state,queue:localOffers,registry,
   appSigning,k,artifactBytes:kcc20ArtifactBytes,confirm});
  ipcMain.handle('oma-wallet:signer',async(event,query)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    if(query?.op==='status'||query?.op==='lock'){
     if(Object.keys(query).sort().join(',')!=='op,walletId'||typeof query.walletId!=='string')
      throw Error('Invalid wallet state request.');
     if(query.op==='lock')unlockedWallets.lock(query.walletId);
     return {ok:true,result:unlockedWallets.has(query.walletId)};
    }
    if(credentials.window())throw Error('Finish the wallet credential action before signing.');
    return {ok:true,result:await unlockedWallets.sign(query)};
   }catch(error){return {ok:false,error:String(error?.message||'Local signing failed.').slice(0,300)};}
  });
  ipcMain.handle('oma-wallet:credentials',async(event,query)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    return {ok:true,result:await credentials.open(query)};
   }catch(error){return {ok:false,error:String(error?.message||'Wallet credentials could not open.').slice(0,250)};}
  });
  ipcMain.handle('oma-wallet:restart-app-connection',async(event)=>{if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');await issueConnection.restart();return issueConnection.status();});
  ipcMain.handle('oma-wallet:issue-state',async(event)=>{if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');return issueConnection.status();});
  ipcMain.handle('oma-wallet:set-automatic-requests',async(event,enabled)=>{if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');await issueConnection.setAutomatic(enabled);return issueConnection.status();});
  ipcMain.handle('oma-wallet:app-request' ,async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    if(q?.op==='report-review-failure'||q?.op==='retry-review'){
     if(Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).sort().join(',')!=='op,requestId'||typeof q.requestId!=='string')throw Error('Invalid app review report.');
     if(q.op==='retry-review')return {ok:true,state:await issueConnection.retryReview(q.requestId)};
     return {ok:true,reported:await issueConnection.reportReviewFailure(q.requestId)};
    }
    if(q?.op==='review')throw Error('Signing review is handled by the trusted signer.');
    const reply=await appSigning.execute(q);
    if(q?.op==='list'&&Array.isArray(reply.requests)){
     for(const row of reply.requests){
      const operation=appJournal.get(row.id);
      const id=operation?.request.operationId;
      if(id&&hostedPurchaseSource.resumable({id:operation.owner}).includes(id))row.websitePurchaseId=id;
     }
    }
    if(q?.op==='dk1-swap-list'){
     const published=dk1PublishStore.read();
     for(const row of reply.rows){
      row.publishedAt=published[row.id]?.publishedAt??null;
      row.expiresAt=row.publishedAt&&row.listingDuration?Date.parse(row.publishedAt)+row.listingDuration:0;
     }
    }
    return {ok:true,...reply};
   }catch(e){const message=String(e?.message||'App request failed.');return {ok:false,error:message.length<300?message:'App request failed. Existing saved results were preserved.'};}
  });
  ipcMain.handle('oma-wallet:open-maker',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    if(!q||Object.getPrototypeOf(q)!==Object.prototype||
       !['start','advance','check','status','analyze','cancel','checkCancel','dismissCancel'].includes(q.op))throw Error('Invalid Open offer action.');
    if(q.op==='start'&&!unlockedWallets.has(q.id))throw Error('Unlock the selected wallet before making an offer.');
    if(q.op==='start'||q.op==='analyze'){
     if(!unlockedWallets.has(q.id))throw Error('Unlock the selected wallet before analyzing an offer.');
     const {op,...form}=q;return {ok:true,...await openMaker[op](form)};
    }
    if(['cancel','checkCancel','dismissCancel'].includes(q.op)){
     if(Object.keys(q).sort().join(',')!=='id,network,offerId,op'||!walletUnlocked(q))
      throw Error('Unlock the matching wallet to cancel this offer.');
     const selection={network:q.network,id:q.id};
     const source=openMaker.savedListing(selection,q.offerId);
     const action={cancel:'advance',checkCancel:'check',dismissCancel:'dismiss'}[q.op];
     return {ok:true,...await dosCancel.advanceLocal(selection,source,action)};
    }
    if(Object.keys(q).sort().join(',')!==(q.op==='status'?'id,network,op':'id,network,op,operationId'))throw Error('Invalid Open offer action.');
    if(q.op==='status')return {ok:true,operations:openMaker.status(q)};
    return {ok:true,...await openMaker[q.op](q)};
   }catch(e){return {ok:false,error:String(e?.message||'Open offer action failed.').slice(0,300)};}
  });
  ipcMain.handle('oma-wallet:final-open-maker',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    if(!q||Object.getPrototypeOf(q)!==Object.prototype||
      !['analyze','start','status','advance','continueBatch'].includes(q.op)||
      typeof q.id!=='string'||!['mainnet','testnet'].includes(q.network))
      throw Error('Invalid Final KCC20 Open action.');
    if(q.op!=='status'&&!unlockedWallets.has(q.id))
      throw Error('Unlock the selected wallet before making a Final KCC20 Open offer.');
    if(q.op==='status'){
     if(Object.keys(q).sort().join(',')!=='id,network,op')throw Error('Invalid Final KCC20 Open status.');
     return {ok:true,operations:finalOpenMaker.status(q)};
    }
    if(q.op==='advance'){
     if(Object.keys(q).sort().join(',')!=='id,network,op,operationId')throw Error('Invalid Final KCC20 Open operation.');
     return {ok:true,...await finalOpenMaker.advance(q)};
    }
    if(q.op==='continueBatch'){
     if(Object.keys(q).sort().join(',')!=='id,network,op,operationId')throw Error('Invalid Final KCC20 Open batch operation.');
     return {ok:true,...await finalOpenMaker.continueBatch(q)};
    }
    const {op,...form}=q;return {ok:true,...await finalOpenMaker[op](form)};
   }catch(e){return {ok:false,error:String(e?.message||'Final KCC20 Open action failed.').slice(0,300)};}
  });
  ipcMain.handle('oma-wallet:final-open-spend',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try{
    if(!q||Object.getPrototypeOf(q)!==Object.prototype||
      !['claim','refund','status','advance','check','retry','replaceRefund'].includes(q.op)||
      typeof q.id!=='string'||!['mainnet','testnet'].includes(q.network))
      throw Error('Invalid Final KCC20 Open spend action.');
    const expected={claim:'id,network,offerText,op',refund:'id,network,offerId,op',
     status:'id,network,op',advance:'id,network,op,operationId',
     check:'id,network,op,operationId',retry:'id,network,op,operationId',
     replaceRefund:'id,network,op,operationId'}[q.op];
    if(Object.keys(q).sort().join(',')!==expected)throw Error('Invalid Final KCC20 Open spend fields.');
    if(q.op!=='status'&&!unlockedWallets.has(q.id))
     throw Error('Unlock the selected wallet before the Final KCC20 Open spend.');
    const {op,...form}=q;
    return {ok:true,...await finalOpenSpend[op](form)};
   }catch(e){return {ok:false,error:String(e?.message||'Final KCC20 Open spend failed.').slice(0,300)};}
  });
  ipcMain.handle('oma-wallet:final-open-buy-status',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   if(!q||Object.getPrototypeOf(q)!==Object.prototype||
     Object.keys(q).sort().join(',')!=='id,status,transactionId')
     throw Error('Invalid Final KCC20 purchase status.');
   return issueConnection.reportFinalOpenBuy(q);
  });
  ipcMain.handle('oma-wallet:final-open-refund-status',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   if(!q||Object.getPrototypeOf(q)!==Object.prototype||
     Object.keys(q).sort().join(',')!=='id,status,transactionId')
     throw Error('Invalid Final KCC20 refund status.');
   return issueConnection.reportFinalOpenRefund(q);
  });
  const dk1PublishStore=createHandoffStore(path.join(profilePath,'DK1 Offer Publishing'),
   /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  let publishingDK1=false;
  const dk1RequestId=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  ipcMain.handle('oma-wallet:dk1-publish',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   if(publishingDK1)return {ok:false,error:'D-Stablecoin offers are already being published.',published:0};
   publishingDK1=true;
   let published=0;
   try{
    if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).sort().join(',')!=='id,network,requestIds'||
       !Array.isArray(q.requestIds)||!q.requestIds.length||q.requestIds.length>10||
       new Set(q.requestIds).size!==q.requestIds.length||
       !q.requestIds.every(requestId=>typeof requestId==='string'&&dk1RequestId.test(requestId)))
     throw Error('Select one to ten saved D-Stablecoin offers.');
    const selection={network:q.network,id:q.id};
    const selected=()=>testnetUnlocked(selection)&&registry.list('testnet').activeId===selection.id;
    if(!selected())throw Error('Unlock the selected maker wallet before Publish.');
    const identity=appSigning.publicIdentity(selection), dosOrigin=homeDos?.route(selection);
    const packets=[];
    for(const requestId of q.requestIds){
     if(!selected())throw Error('The selected maker wallet changed or locked.');
     const offer=await appSigning.dk1PublishPacket({...selection,requestId});
     const {sale}=offer.request.terms.plan;
     const duration=dk1ListingDuration(offer.request);
     const terms=JSON.stringify([sale.familyId,sale.makerAddress,sale.amountRaw,sale.kasPriceSompi,duration]);
     if(packets.length&&terms!==packets[0].terms)throw Error('Select offers from the same family with identical terms to publish together.');
     packets.push({requestId,offer,terms});
    }
    const isDKD1=packets[0].offer.request.terms.plan.sale.familyId===DKD1_TESTNET_FAMILY.familyId;
    const publish=await issueConnection.offerPublisher(identity,dosOrigin&&!isDKD1?async (blob,id)=>{
     if(homeDos.route(selection)!==dosOrigin)throw Error('The home DOS changed. Reconnect the publishing website.');
     return homeDos.publish(selection,blob,id);
    }:null);
    for(const {requestId,offer} of packets){
     if(!selected())throw Error('The selected maker wallet changed or locked.');
     const receipt=await publish(JSON.stringify(offer),offer.offerId);
     if(receipt.offerId!==offer.offerId)throw Error('Publish returned a different offer ID.');
     published++;
     const records=dk1PublishStore.read();
     records[requestId]=receipt;dk1PublishStore.write(records);
    }
    return {ok:true,published};
   }catch(e){return {ok:false,error:String(e?.message||'D-Stablecoin publication failed.').slice(0,290),published};}
   finally{publishingDK1=false;}
  });
  function krc20PublishTerms(offer,offerId){
   const payload=offer.makerListPayload,asset=payload?.ca?('CA:'+payload.ca):payload?.tick;
   const ttl=Number.isSafeInteger(offer.ttl)&&offer.ttl>=0?offer.ttl:null;
   const description=offer.offerDescription||'',infoUrl=offer.offerInfoUrl||'';
   const price=offer.buy?.amount;
   const key=asset&&payload.amt&&price
    ?JSON.stringify([asset,payload.amt,price,ttl??offer.expiresAt??'',description,infoUrl])
    :offerId;
   return {key,ttl,description,infoUrl,name:offer.sell?.name||asset||offer.sell?.symbol||'KRC20',asset:asset||offer.sell?.symbol};
  }
  function selectedOffer(q,identity,offerId){
   const record=localOffers.get(offerId);
   if(!record)throw Error('Saved offer was not found.');
   if(record.walletId!==q.id||record.maker!==identity.address||record.network!==identity.network)
    throw Error('Saved offer belongs to a different wallet.');
   return {record,offer:JSON.parse(record.offerBlob)};
  }
  async function publishSavedOffer(q,identity,{record,offer},publish=null){
   if(!walletUnlocked(q)||registry.list(q.network).activeId!==q.id)
    throw Error('Unlock the selected maker wallet before Publish.');
   const expired=()=>offer.expiresAt&&Date.parse(offer.expiresAt)<=Date.now();
   if(offer.mode==='final_kcc20_open_v1'){
    if(record.status==='cancelled'||matchingRefunds(record,offer).length||expired())
     throw Error('This offer is closed, expired, or has a saved refund.');
    if(await finalOfferLive(offer,await syncedFinalRpc(q.network))!=='live')
     throw Error('This offer does not have a verified live maker lock.');
    if(registry.list(q.network).activeId!==q.id||!walletUnlocked(q)||matchingRefunds(record,offer).length||expired())
     throw Error('The selected wallet or offer changed before Publish.');
   }
   if(record.status==='published')return record;
   if(q.network==='testnet'&&(!homeDos||offer.mode!=='open_swap_v2'))
    throw Error(!homeDos?homeDosError||'Pair this wallet with its registered home DOS before Publish.':'This offer type is not yet supported by the home DOS.');
   if(offer.mode==='open_swap_v2'){
    const cancel=await dosCancel.inspectLocal(q,offer);
    if(cancel.status!=='unspent'||!walletUnlocked(q)||registry.list(q.network).activeId!==q.id||expired())
     throw Error('This listing is expired, unavailable, or has a saved cancellation.');
   }
   const pending=localOffers.markPublishing(record.offerId);
   const receipt=publish
    ? await publish(pending.offerBlob,record.offerId)
    : q.network==='testnet'
     ? await homeDos.publish({network:q.network,id:q.id},pending.offerBlob,record.offerId)
     : await issueConnection.publishOffer({identity,offerBlob:pending.offerBlob});
   if(receipt.offerId!==record.offerId)throw Error('Publish receipt differs from the saved offer.');
   return localOffers.markPublished(record.offerId,receipt);
  }
  let publishingOpenOffers=false;
  ipcMain.handle('oma-wallet:open-offers',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   let published=0,started=false;
   try{
    const fields={list:'id,network,op',publish:'id,network,offerId,op','publish-krc20':'id,network,offerIds,op'};
    if(!q||Object.getPrototypeOf(q)!==Object.prototype||!Object.hasOwn(fields,q.op)||typeof q.id!=='string'||
       !['mainnet','testnet'].includes(q.network)||Object.keys(q).sort().join(',')!==fields[q.op])
     throw Error('Invalid local offer action.');
    if(registry.list(q.network).activeId!==q.id)throw Error('Select the matching wallet first.');
    const selection={network:q.network,id:q.id},identity=appSigning.publicIdentity(selection);
    if(q.op!=='list'){
     if(publishingOpenOffers)throw Error('Offers are already being published.');
     publishingOpenOffers=started=true;
     if(!walletUnlocked(selection))throw Error('Unlock the selected maker wallet before Publish.');
     if(q.op==='publish'){
      const saved=await publishSavedOffer(selection,identity,selectedOffer(selection,identity,q.offerId));
      return {ok:true,offerId:saved.offerId,status:saved.status};
     }
     const ids=q.offerIds;
     if(!Array.isArray(ids)||!ids.length||ids.length>30||new Set(ids).size!==ids.length)
      throw Error('Select matching saved KRC20 offers.');
     const items=ids.map(id=>selectedOffer(selection,identity,id));
     const terms=krc20PublishTerms(items[0].offer,items[0].record.offerId).key;
     if(items.some(({offer,record})=>offer.mode!=='open_swap_v2'||
        !['ready','publishing','published'].includes(record.status)||krc20PublishTerms(offer,record.offerId).key!==terms))
      throw Error('Select saved KRC20 offers with identical terms.');
     const pending=items.filter(({record})=>record.status!=='published');
     published=items.length-pending.length;
     if(!pending.length)return {ok:true,published};
     const dosOrigin=q.network==='testnet'?homeDos?.route(selection):null;
     if(q.network==='testnet'&&!dosOrigin)
      throw Error(homeDosError||'Pair this wallet with its registered home DOS before Publish.');
     const publish=q.network==='mainnet'?await issueConnection.offerPublisher(identity):async (blob,id)=>{
      if(homeDos.route(selection)!==dosOrigin)throw Error('The home DOS changed. Reconnect and retry.');
      return homeDos.publish(selection,blob,id);
     };
     for(const item of pending){
      await publishSavedOffer(selection,identity,item,publish);
      published++;
     }
     return {ok:true,published};
    }
    const records=localOffers.list(q.id).map(row=>({row,offer:JSON.parse(row.offerBlob)}));
    const rpc=records.length?await syncedFinalRpc(q.network):null;
    const offers=[];
    for(let offset=0;offset<records.length;offset+=6){
     const results=await Promise.all(records.slice(offset,offset+6).map(async({row,offer})=>{
      let finalState=null,refundPending=false,cancellation=null;
      if(row.status==='cancelled')return null;
      if(offer.mode==='final_kcc20_open_v1'){
       if(acceptedRefund(matchingRefunds(row,offer)))return null;
       finalState=await finalOfferLive(offer,rpc);
       const refunds=matchingRefunds(row,offer);
       if(finalState==='closed'||acceptedRefund(refunds))return null;
       refundPending=refunds.length>0;
      }
      if(walletUnlocked(q)&&offer.mode==='open_swap_v2'){
       try {
        cancellation=await dosCancel.inspectLocal(q,offer);
        if(cancellation.status==='cancelled'||(rpc&&cancellation.status==='unavailable'))return null;
        if(cancellation.status==='unavailable')cancellation={status:'unverified'};
       } catch {
        cancellation={status:'unverified'};
       }
      }
      return {offerId:row.offerId,mode:offer.mode,status:row.status,createdAt:row.createdAt,
       updatedAt:row.updatedAt,sell:offer.sell?.symbol,amount:offer.sell?.amount,askKas:offer.buy?.amount,
       expiresAt:offer.expiresAt||'',lockId:offer.lock?.transactionId,finalState,refundPending,cancellation,
       ...(offer.mode==='open_swap_v2'?{publishTerms:krc20PublishTerms(offer,row.offerId)}:{})};
     }));
     offers.push(...results.filter(Boolean));
     if(offers.length>=30)break;
    }
    return {ok:true,offers};
   }catch(e){return {ok:false,error:String(e?.message||'Local offer action failed.').slice(0,300),published};}
   finally{if(started)publishingOpenOffers=false;}
  });
  ipcMain.handle('oma-wallet:open-app',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   if(q&&Object.getPrototypeOf(q)===Object.prototype&&Object.keys(q).join(',')==='app'){
    if(q.app==='website'){
     await shell.openExternal(appURL(q));return {opened:true};
    }
    if(q.app==='token-depot-apps'||q.app==='offers'){
     const active=appearanceNetwork?registry.list(appearanceNetwork):null;
     const address=active?.wallets.find(wallet=>wallet.id===active.activeId)?.address;
     const login=await issueConnection.websiteLogin(address);
     const destination=login?(q.app==='offers'?appURL(q):APPS_URL):LOGIN_URL;
     const preferredBrowser=login?.browserAppId||app.getApplicationNameForProtocol(destination);
     if(!await reuseTokenDepotTab(destination,preferredBrowser)){
      if(!login||!await activatePairedBrowser(login.browserAppId,destination))await shell.openExternal(destination);
     }
     return login?{opened:true}:{loginOpened:true};
    }
    if(q.app==='logout'){
     lockTrustedWallets();
     const disconnects=[()=>homeDos?.disconnect(),()=>hostedBuy.disconnect(),
      ()=>appearanceConnection.disconnect()];
     const remote=Promise.allSettled(disconnects.map(disconnect=>Promise.resolve().then(disconnect)));
     const site=await issueConnection.disconnect(true).catch(()=>null);
     const active=appearanceNetwork?registry.list(appearanceNetwork):null;
     const address=active?.wallets.find(wallet=>wallet.id===active.activeId)?.address;
     const logouts=site?.websiteLogouts||[];
     const logout=logouts.find(login=>login.walletAddress===address&&login.activeTab)||
      logouts.find(login=>login.walletAddress===address)||logouts.find(login=>login.activeTab)||logouts[0];
     let websiteLogout='unconfirmed';
     try{
      const destination=browserLogoutURL(logout?.proof);
      const browser=logout?.browserAppId||app.getApplicationNameForProtocol(destination);
      if(await reuseTokenDepotTab(destination,browser)){
       websiteLogout=logout?'requested':'confirm';
      }else if(logout){
       if(!await activatePairedBrowser(logout.browserAppId,destination))await shell.openExternal(destination);
       websiteLogout='requested';
      }
     }catch{/* Browser sign-out is separate from wallet locking and disconnection. */}
     const results=await remote;
     return {websiteLogout,disconnected:site?.disconnected===true&&
      results.every(result=>result.status==='fulfilled'&&result.value!==false)};
    }
   }
   if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).sort().join(',')!=='app,id,network'||
      typeof q.id!=='string'||q.network!=='testnet'||!['home','login'].includes(q.app))throw Error('Invalid OMA app selection.');
   if(appearanceNetwork!==q.network||registry.list(q.network).activeId!==q.id)throw Error('Select the matching wallet in Desktop Wallet before opening Home DOS.');
   const selection={id:q.id,network:q.network};
   const address=homeDosAddressFor(selection);
   const origin=address===LOGIN_URL?null:pairedHomeDosOrigin(selection);
   if(address!==origin){
    const target=new URL(address);
    await shell.openExternal(target.pathname==='/'?target.origin+HOME_PAGES.home:target.href);
    return {homeOpened:true};
   }
   if(q.app==='login'){await shell.openExternal(homeURL(q.app,origin));return {homeOpened:true};}
   const {browserAppId,...reply}=await homeDos.navigate(selection,q.app).catch(()=>({homeReconnect:true}));
   if(reply.homeReconnect){
    await shell.openExternal(homeURL('home',origin));
    return {homeOpened:true};
   }
   return {...reply,browserFocused:await activatePairedBrowser(browserAppId)};
  });
  ipcMain.handle('oma-wallet:wallet',async(event,q)=>{
   if(!authorizedSender(event,window?.webContents))throw Error('sender_denied');
   try {
    if(credentialOperations.has(q?.op)||q?.op==='review'||
       (q?.op==='stage'&&!publicWalletStages.has(q.body?.stage)))throw Error('This wallet action requires the trusted signer or credential window.');
    const result=await runtime.execute(q);
    if(['mainnet','testnet'].includes(q?.network)&&['list','select'].includes(q?.op)){
     appearanceNetwork=q.network;
     credentials.walletChanged(q.network,result.list.activeId);
     syncDosReadiness(true);
     void appearanceConnection.refreshPaired();
     refreshLocalAppearance();
    }
    return {ok:true,...result,...(result.list?{applicationVersion:app.getVersion()}:{})};
   }catch(e){const message=String(e?.message||'Local operation failed.');return {ok:false,error:message.length<=300?message:'Local operation failed. Check saved status before retrying.'};}
  });
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',(e,url)=>{if(url!==PAGE)e.preventDefault();});window.webContents.on('will-frame-navigate',e=>{if(e.url!==PAGE)e.preventDefault();});
  window.webContents.on('will-attach-webview',e=>e.preventDefault());window.webContents.on('page-title-updated',e=>e.preventDefault());
  const signerExpiry=setInterval(unlockedWallets.expire,5000);
  for(const event of ['suspend','lock-screen'])powerMonitor.on(event,lockTrustedWallets);
  window.webContents.on('did-start-loading',lockTrustedWallets);
  window.webContents.on('render-process-gone',lockTrustedWallets);
  app.on('before-quit',lockTrustedWallets);
  window.once('ready-to-show',()=>window.show());window.on('closed',()=>{window=null;clearInterval(signerExpiry);lockTrustedWallets();appearanceConnection?.stop();issueConnection?.stop();chain?.dispose();app.quit();});
  app.setAboutPanelOptions({applicationName:NAME,applicationVersion:require('./package.json').version,credits:'Existing OMA wallet engine. Keys and signing stay on this desktop.'});
  Menu.setApplicationMenu(Menu.buildFromTemplate([{label:NAME,submenu:[{role:'about'},{type:'separator'},{role:'quit'}]},{label:'Edit',submenu:[{role:'copy'},{role:'paste'},{role:'selectAll'}]}]));
  await window.loadURL(PAGE);
  deliverDosPurchase=url=>{
   const id=dosPurchaseLink.exec(url)?.[1];
   if(!id||!dosBuyer)return;
   if(!purchaseLinks.has(id)&&purchaseLinks.size>=32)return;
   purchaseLinks.set(id,url);
   window?.webContents.send('oma-wallet:dos-purchase-link',{id});
  };
  deliverDosCancel=url=>{
   const id=dosCancelLink.exec(url)?.[1];
   if(!id||!homeDos||!cancelLinks.has(id)&&cancelLinks.size>=32)return;
   cancelLinks.set(id,url);
   window?.webContents.send('oma-wallet:dos-cancel-link',{id});
  };
  if(homeDos&&dosBuyer){
   let polling=false,dk1Delivery=null;
   const relay=setInterval(async()=>{
    syncDosReadiness();
    if(polling||!window||appearanceNetwork!=='testnet')return;
    const id=registry.list('testnet').activeId;
    if(!unlockedWallets.has(id))return;
    polling=true;
    try{
     const selection={network:'testnet',id};
     const link=await homeDos.takeReview(selection)||await homeDos.takeReview(selection,'cancel');
     if(link&&window)receiveIssueLink(link);
     if(dk1Delivery&&(dk1Delivery.id!==id||Date.now()>=dk1Delivery.deadline))dk1Delivery=null;
     if(!dk1Delivery){
      const offer=await homeDos.takeDK1Review(selection);
      if(offer)dk1Delivery={id,offer,deadline:Date.now()+60_000};
     }
     if(dk1Delivery&&testnetUnlocked(selection)&&registry.list('testnet').activeId===id){
      try{
       const request=await appSigning.beginDK1Buy(selection,dk1Delivery.offer);
       dk1Delivery=null;
       window?.webContents.send('oma-wallet:dk1-review',{id,request});
      }catch(error){
       if(error.message!=='An app request is already being checked.'){
        dk1Delivery=null;
        window?.webContents.send('oma-wallet:dk1-review',{id,error:String(error.message).slice(0,280)});
       }
      }
     }
    }catch{/* A reconnect or retry preserves the unsigned purchase. */}
    finally{polling=false;}
   },2000);
   window.once('closed',()=>clearInterval(relay));
  }
  if(hostedBuy){
   const timer=setInterval(()=>{void hostedBuy.poll();},3000);
   window.once('closed',()=>{clearInterval(timer);hostedBuy.disconnect();});
  }
  if(pendingHostedBuy){const link=pendingHostedBuy;pendingHostedBuy=null;receiveIssueLink(link);}
  issueConnection.start();
  appearanceConnection.start();
  window.on('focus',()=>void appearanceConnection.refresh());
  if(pendingAppearanceLink){const link=pendingAppearanceLink;pendingAppearanceLink=null;receiveIssueLink(link);}
  if(pendingIssueLink){const link=pendingIssueLink;pendingIssueLink=null;receiveIssueLink(link);}
  if(pendingDosLink){const link=pendingDosLink;pendingDosLink=null;receiveIssueLink(link);}
  if(pendingDosPurchase){const link=pendingDosPurchase;pendingDosPurchase=null;receiveIssueLink(link);}
  if(pendingDosCancel){const link=pendingDosCancel;pendingDosCancel=null;receiveIssueLink(link);}
 }).catch(()=>{process.stderr.write('OMA Desktop Wallet could not open.\n');app.exit(1);});
 app.on('window-all-closed',()=>app.quit());
}
