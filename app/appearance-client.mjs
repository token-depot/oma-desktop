// Main-process appearance sync. Never handles browser cookies, profiles or signing keys.
import {randomBytes,createHash} from 'node:crypto';
import {boundedJSON} from './issue-confirmation.mjs';
import {cleanAppearance,effectiveAppearance} from './appearance-policy.mjs';
export function parseAppearanceLink(url){if(typeof url!=='string'||!/^oma-issue:\/\/appearance\/[A-Za-z0-9_-]{43}$/.test(url))throw Error('Invalid appearance link.');return url.slice('oma-issue://appearance/'.length);}
export function createAppearanceClient({origin,store,notify=()=>{},fetchImpl=globalThis.fetch,now=()=>Date.now(),interval=60000,pairedSource=null}){
 const u=new URL(origin);if(u.origin!==origin||u.protocol!=='https:'&&!(u.protocol==='http:'&&['127.0.0.1','127.0.0.2','localhost'].includes(u.hostname)))throw Error('Invalid appearance origin.');
 const key=createHash('sha256').update(origin).digest('hex');let saved=null,timer=null,busy=false,live=false,stopped=true,flight=null,pendingClaim=null;
 try{const s=store.read()[key];if(s&&Object.keys(s).sort().join(',')==='appearance,client,expiresAt,origin,ticket'&&s.origin===origin&&/^[A-Za-z0-9_-]{43}$/.test(s.ticket)&&/^[A-Za-z0-9_-]{43}$/.test(s.client)&&Number.isSafeInteger(s.expiresAt)){cleanAppearance(s.appearance,now());saved=s;}}catch{}
 let scopeKey=null,scopeGeneration=0,paired=null,pairFlight=null,refreshAfter=0,manualAllowed=true;
 function status(){
  const at=now();
  const currentPair=paired&&paired.expiresAt>at?paired:null;
  const cached=currentPair||(manualAllowed&&saved&&saved.expiresAt>at?saved:null);
  const connected=currentPair?currentPair.live:live;
  const a=cached?effectiveAppearance(cached.appearance,at):null;
  return {skinId:a?.skinId||'classic_teal',status:a?.status||'expired',connected:connected&&!!a,message:!a?'Skin: Classic teal. Connect appearance in website Settings.':a.status==='expired'?'Skin: Classic teal. No active purchase-record entitlement.':`Skin: ${a.skinId.replaceAll('_',' ')} · website account${connected?'':' · saved locally'}`};
 }
 const emit=()=>notify(status());
 function persist(next){store.write(next?{[key]:next}:{});saved=next;}
 async function post(c,op){
  const response=await fetchImpl(origin+'/desktop-appearance-relay',{method:'POST',credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({op,ticket:c.ticket,client:c.client}),signal:AbortSignal.timeout(10000)});
  if(response.status===403){const e=Error('Appearance connection expired or revoked.');e.revoked=true;throw e;}
  const d=await boundedJSON(response,4096);if(!response.ok||d.ok!==true||!Number.isSafeInteger(d.expiresAt)||d.expiresAt<=now()||d.expiresAt>now()+31*86400000)throw Error('Appearance unavailable.');
  return {...c,appearance:cleanAppearance(d.appearance,now()),expiresAt:d.expiresAt,origin};
 }
 function schedule(){
  clearTimeout(timer);
  if(stopped)return;
  const at=now();
  const deadlines=paired?[paired.expiresAt,paired.appearance.validUntil].filter(time=>time>at):[];
  timer=setTimeout(()=>void refresh(),Math.min(interval,...deadlines.map(time=>time-at)));
  timer?.unref?.();
 }
 async function refreshPaired(){
  if(!pairedSource||stopped)return;
  const source=pairedSource(),key=source?.key??null;
  if(key!==scopeKey){
   scopeKey=key;scopeGeneration++;paired=null;refreshAfter=0;manualAllowed=false;
   emit();schedule();
  }
  const generation=scopeGeneration;
  if(!source||pairFlight===generation||now()<refreshAfter)return;
  pairFlight=generation;
  // A new selection can refresh while an earlier response is still in flight.
  const current=()=>!stopped&&scopeGeneration===generation&&pairedSource()?.key===key;
  try{
   const appearance=cleanAppearance(await source.read(),now());
   if(!current())return;
   const active=pairedSource();
   if(active.expiresAt>now()){
    paired={appearance,expiresAt:active.expiresAt,live:true};
    refreshAfter=now()+interval;
   }
  }catch(error){
   if(current()){
    if(error.pairDenied)paired=null;
    else if(paired)paired.live=false;
    refreshAfter=now()+Math.min(interval,5000);
   }
  }finally{
   if(pairFlight===generation)pairFlight=null;
   if(current()){emit();schedule();}
  }
 }
 function run(fn){const next=(flight||Promise.resolve()).catch(()=>{}).then(fn);flight=next;next.finally(()=>{if(flight===next)flight=null;}).catch(()=>{});return next;}
 function refresh(){void refreshPaired();if(flight)return flight;return run(async()=>{busy=true;try{if(saved&&saved.expiresAt>now()){try{persist(await post(saved,'poll'));live=true;}catch(e){live=false;if(e.revoked)persist(null);}}else{live=false;if(saved)persist(null);}}catch{live=false;}finally{busy=false;emit();schedule();}});}
 function connect(url){const ticket=parseAppearanceLink(url);return run(async()=>{busy=true;try{const c=saved?.ticket===ticket?saved:pendingClaim?.ticket===ticket?pendingClaim:{ticket,client:randomBytes(32).toString('base64url')};pendingClaim=c;persist(await post(c,'claim'));pendingClaim=null;live=true;manualAllowed=true;}finally{busy=false;emit();schedule();}});} 
 function start(){stopped=false;emit();void refresh();}function stop(){stopped=true;scopeGeneration++;clearTimeout(timer);}
 function disconnect(){
  scopeKey=null;scopeGeneration++;paired=null;refreshAfter=0;manualAllowed=false;live=false;
  return run(async()=>{pendingClaim=null;persist(null);manualAllowed=false;live=false;emit();schedule();});
 }
 return Object.freeze({connect,disconnect,refresh,refreshPaired,start,stop,status});
}
