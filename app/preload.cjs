'use strict';
const {contextBridge,ipcRenderer}=require('electron');

contextBridge.exposeInMainWorld('omaDesktop',Object.freeze({
 appearanceState:()=>ipcRenderer.invoke('oma-wallet:appearance-state'),
 setWalletSkin:query=>ipcRenderer.invoke('oma-wallet:set-wallet-skin',query),
 onAppearanceState:callback=>{if(typeof callback!=='function')return;ipcRenderer.on('oma-wallet:appearance-state',(_event,state)=>callback(state));},
 setAutomaticRequests:enabled=>ipcRenderer.invoke('oma-wallet:set-automatic-requests',enabled),
 restartAppConnection:()=>ipcRenderer.invoke('oma-wallet:restart-app-connection'),
 issueState:()=>ipcRenderer.invoke('oma-wallet:issue-state'),
 signer:query=>ipcRenderer.invoke('oma-wallet:signer',query),
 credentials:query=>ipcRenderer.invoke('oma-wallet:credentials',query),
 onSigners:callback=>{if(typeof callback==='function')ipcRenderer.on('oma-wallet:signers',(_event,value)=>callback(value));},
 onIssueState:callback=>{if(typeof callback!=='function')return;ipcRenderer.on('oma-wallet:issue-state',(_event,state)=>callback(state));},
 appRequest:query=>ipcRenderer.invoke('oma-wallet:app-request',query),
 openMaker:query=>ipcRenderer.invoke('oma-wallet:open-maker',query),
 finalOpenMaker:query=>ipcRenderer.invoke('oma-wallet:final-open-maker',query),
 finalOpenSpend:query=>ipcRenderer.invoke('oma-wallet:final-open-spend',query),
 finalOpenBuyStatus:query=>ipcRenderer.invoke('oma-wallet:final-open-buy-status',query),
 finalOpenRefundStatus:query=>ipcRenderer.invoke('oma-wallet:final-open-refund-status',query),
 publishDK1:query=>ipcRenderer.invoke('oma-wallet:dk1-publish',query),
 onDK1Review:callback=>{if(typeof callback==='function')ipcRenderer.on('oma-wallet:dk1-review',(_event,value)=>callback(value));},
 openOffers:query=>ipcRenderer.invoke('oma-wallet:open-offers',query),
 openApp:(app,selected)=>ipcRenderer.invoke('oma-wallet:open-app',selected?{app,network:selected.network,id:selected.id}:{app}),
 homeDosStatus:selection=>ipcRenderer.invoke('oma-wallet:home-dos-status',selection),
 homeDosAddress:query=>ipcRenderer.invoke('oma-wallet:home-dos-address',query),
 onHomeDosChange:callback=>{if(typeof callback==='function')ipcRenderer.on('oma-wallet:home-dos-change',(_event,state)=>callback(state));},
 dosPurchase:query=>ipcRenderer.invoke('oma-wallet:dos-purchase',query),
 onDosPurchase:callback=>{if(typeof callback==='function')ipcRenderer.on('oma-wallet:dos-purchase-link',(_event,value)=>callback(value));},
 dosCancel:query=>ipcRenderer.invoke('oma-wallet:dos-cancel',query),
 onDosCancel:callback=>{if(typeof callback==='function')ipcRenderer.on('oma-wallet:dos-cancel-link',(_event,value)=>callback(value));},
 wallet:query=>ipcRenderer.invoke('oma-wallet:wallet',query),
 onLock:callback=>{if(typeof callback!=='function')return;ipcRenderer.on('oma-wallet:lock',()=>callback());}
}));
