"use strict";
// Token Depot routes are fixed. Editable Home DOS addresses are validated for browser navigation.
const ORIGIN="https://token-depot.com";
const LOGIN_URL=ORIGIN+'/login.html';
const APPS_URL=ORIGIN+'/desktop-wallet.html';
const LOGOUT_URL=LOGIN_URL+'?desktop-logout=1#oma-logout';
const logoutProofPattern=/^[0-9]{13}\.[A-Za-z0-9_-]{43}$/;
function browserLogoutURL(proof){
 if(proof===undefined)return LOGOUT_URL;
 if(typeof proof!=='string'||!logoutProofPattern.test(proof))throw Error('Invalid Token Depot sign-out proof.');
 return LOGOUT_URL+'='+proof;
}
function isBrowserLogoutURL(url){
 return url===LOGOUT_URL||typeof url==='string'&&url.startsWith(LOGOUT_URL+'=')&&
  logoutProofPattern.test(url.slice(LOGOUT_URL.length+1));
}
const PAGES=Object.freeze({offers:'/offers.html',deploy:'/deploy.html',issue:'/issue.html',covenants:'/covenants.html',energy:'/energy.html',settings:'/manage.html'});
function appURL(query){
 if(!query||Object.getPrototypeOf(query)!==Object.prototype||Object.keys(query).join(',')!=='app'||!(Object.hasOwn(PAGES,query.app)||query.app==='website'))throw Error('Unsupported OMA app.');
 return query.app==='website'?ORIGIN+'/':ORIGIN+PAGES[query.app];
}
function makerURL(query,identity){
 if(!query||Object.getPrototypeOf(query)!==Object.prototype||Object.keys(query).sort().join(',')!=='amount,asset,id,name,network'||typeof query.id!=='string'||!['mainnet','testnet'].includes(query.network))throw Error('Invalid Maker context.');
 if(typeof query.asset!=='string'||!(/^(CA:[0-9a-f]{64}|[A-Z0-9]{1,16})$/.test(query.asset))||query.asset==='KAS'||typeof query.name!=='string'||query.name.length>120||typeof query.amount!=='string'||!/^\d{1,24}(\.\d{1,18})?$/.test(query.amount)||!/[1-9]/.test(query.amount))throw Error('Choose a KRC20 token and positive amount.');
 if(!identity||identity.kind!=='oma-public-wallet'||identity.network!==query.network)throw Error('Public wallet identity differs.');
 return ORIGIN+'/offers.html#oma-maker='+encodeURIComponent(JSON.stringify({identity,asset:query.asset,name:query.name,amount:query.amount}));
}
const HOME_PAGES=Object.freeze({home:'/desktop-wallet.html',login:'/login.html',offers:'/offers.html',
 settings:'/manage.html',logout:'/logout.html'});
function testOrigin(value){
 if(typeof value!=='string'||!/^http:\/\/(?:127\.0\.0\.1|localhost|127\.0\.0\.2):[1-9][0-9]{1,4}$/.test(value))
  throw Error('Use an exact provisioned loopback DOS origin.');
 const url=new URL(value);
 if(url.origin!==value||url.port==='8080')throw Error('Invalid Home DOS origin.');
 return value;
}
function homeURL(app,origin){
 if(!Object.hasOwn(HOME_PAGES,app))throw Error('Unsupported Home DOS page.');
 return testOrigin(origin)+HOME_PAGES[app];
}
function homeDosAddress(value){
 const invalid='Enter a Home DOS URL beginning with http:// or https://, without credentials, a query, or a fragment.';
 if(typeof value!=='string'||value.length>512)throw Error(invalid);
 const input=value.trim();
 if(!input)return null;
 if(!/^https?:\/\/[^/]+/i.test(input)||/[\s\\?#\x00-\x1f\x7f]/.test(input)||
    input.slice(input.indexOf('://')+3).split('/',1)[0].includes('@'))throw Error(invalid);
 let url;try{url=new URL(input);}catch{throw Error(invalid);}
 if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password)throw Error(invalid);
 return url.origin+(url.pathname==='/'?'':url.pathname);
}
module.exports={ORIGIN,LOGIN_URL,APPS_URL,PAGES,appURL,makerURL,HOME_PAGES,homeURL,testOrigin,homeDosAddress,browserLogoutURL,isBrowserLogoutURL};
