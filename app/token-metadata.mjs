// Public token identity/decimals for the native approval, never renderer-supplied labels.
import {formatUnits} from './public-runtime.mjs';
const ORIGINS={mainnet:'https://api.kasplex.org',testnet:'https://tn10api.kasplex.org'};
const fail=()=>{throw Error('Token metadata could not be verified. Refresh holdings and retry.');};
export function validateTokenMetadata(metadata,network,token){
 if(!metadata||metadata.network!==network||metadata.token!==token||!Object.hasOwn(ORIGINS,network)||!(/^[A-Z0-9]{1,16}$/.test(token)||/^CA:[0-9a-f]{64}$/.test(token))||token==='KAS')return fail();
 if(!Number.isInteger(metadata.decimals)||metadata.decimals<0||metadata.decimals>18)return fail();
 if(typeof metadata.label!=='string'||!metadata.label.trim()||metadata.label.length>80||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(metadata.label))return fail();
 return {network,token,decimals:metadata.decimals,label:metadata.label};
}
export async function readTokenMetadata({network,token,fetchImpl=globalThis.fetch}){
 if(!Object.hasOwn(ORIGINS,network)||typeof token!=='string'||token==='KAS'||!(/^[A-Z0-9]{1,16}$/.test(token)||/^CA:[0-9a-f]{64}$/.test(token)))return fail();
 const identifier=token.startsWith('CA:')?token.slice(3):token;
 try{
  const r=await fetchImpl(`${ORIGINS[network]}/v1/krc20/token/${identifier}`,{method:'GET',headers:{Accept:'application/json'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!r.ok||!r.body)return fail();let size=0;const chunks=[];
  for await(const chunk of r.body){size+=chunk.length;if(size>256*1024)return fail();chunks.push(Buffer.from(chunk));}
  const data=JSON.parse(Buffer.concat(chunks).toString('utf8')),result=data?.result;
  const row=Array.isArray(result)?(result.length===1?result[0]:null):result;
  if(!row||typeof row!=='object')return fail();
  if(token.startsWith('CA:')){if(typeof row.ca!=='string'||row.ca.toLowerCase()!==identifier)return fail();}
  else if(typeof row.tick!=='string'||row.tick.toUpperCase()!==token||row.ca)return fail();
  const dec=row.dec??row.decimal;
  if(!['number','string'].includes(typeof dec)||!/^\d{1,2}$/.test(String(dec)))return fail();
  if(row.dec!==undefined&&row.decimal!==undefined&&String(row.dec)!==String(row.decimal))return fail();
  return validateTokenMetadata({network,token,decimals:Number(dec),label:token.startsWith('CA:')?(row.name||'Token'):token},network,token);
 }catch{return fail();}
}
export function tokenDisplay(metadata,network,token,raw){
 const m=validateTokenMetadata(metadata,network,token);
 return {label:m.label,decimals:m.decimals,amount:formatUnits(raw,m.decimals),raw};
}
