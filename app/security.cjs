'use strict';
const fs=require('node:fs');
const path=require('node:path');
const PAGE='oma-wallet://app/wallet.html';
const CONTENT_POLICY="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
function validURL(value) {
  try {const u=new URL(value);return u.protocol==='oma-wallet:'&&u.host==='app'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash;}catch{return false;}
}
function allowRendererResource(value) {
  return validURL(value)||(typeof value==='string'&&value.length<90000&&/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))||(typeof value==='string'&&value.startsWith('data:image/svg+xml,')&&value.length<16384);
}
function authorizedSender(event,contents,expectedPage=PAGE) {
  return !!contents&&event.sender===contents&&event.senderFrame===contents.mainFrame&&event.senderFrame?.url===expectedPage;
}
function resolveAsset(root,manifest,request) {
  if(request.method!=='GET'||!validURL(request.url))return null;
  const item=manifest.routes[new URL(request.url).pathname];
  if(!item||typeof item.file!=='string')return null;
  const base=fs.realpathSync(root),file=path.resolve(base,item.file);
  if(!file.startsWith(base+path.sep))return null;
  try {const real=fs.realpathSync(file);if(!real.startsWith(base+path.sep)||!fs.statSync(real).isFile())return null;return {file:real,mime:item.mime};}catch{return null;}
}
module.exports={PAGE,CONTENT_POLICY,validURL,allowRendererResource,authorizedSender,resolveAsset};
