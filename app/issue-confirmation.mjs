// Match the exact supported KRC20 reveal against the existing Kasplex public operation API.
const BASE={mainnet:'https://api.kasplex.org/v1',testnet:'https://tn10api.kasplex.org/v1'};
export async function boundedJSON(response,limit=512*1024){
 if(!response.ok||!response.body)throw Error('Response unavailable.');
 const chunks=[];let size=0;
 for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('Response too large.');chunks.push(Buffer.from(chunk));}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
// Public operation fields follow kasplex/go-krc20d api/v1op.go and the
// deployed contract rules. Never treat transaction submission alone as success.
export function issueOutcome(body,request,txid){
 const a=JSON.parse(request.payloadJson);
 if(!['issue','burn','deploy','chown'].includes(a.op)||!Array.isArray(body?.result))return {state:'confirming'};
 const rows=body.result.filter(r=>r.hashRev===txid);
 if(rows.length!==1)return {state:'confirming'};
 const r=rows[0];let matches=String(r.p).toLowerCase()==='krc-20'&&r.op===a.op&&r.from===request.source;
 if(a.op==='deploy')matches=matches&&r.ca===txid&&r.mod==='issue'&&r.name===a.name&&r.max===a.max&&r.dec===a.dec&&r.pre===(a.pre||'0')&&r.to===(a.to||request.source)&&r.lim==='0';
 else if(a.op==='chown')matches=matches&&r.ca===a.ca&&r.to===a.to&&!r.amt;
 else matches=matches&&r.ca===a.ca&&r.amt===a.amt&&(a.op==='issue'?r.to===a.to:!r.to);
 if(!matches)return {state:'confirmation_unavailable'};
 if(String(r.txAccept)==='1'&&String(r.opAccept)==='1'&&!r.opError)return {state:'confirmed',txid,ca:a.op==='deploy'?txid:a.ca,...(a.amt?{amountRaw:a.amt}:{}),...(a.to?{to:a.to}:{})};
 if(String(r.txAccept)==='1'&&String(r.opAccept)==='-1')return {state:'rejected',txid,reason:String(r.opError||'Token operation rejected.').slice(0,160)};
 return {state:'confirming'};
}
export async function checkIssue(request,result,{fetchImpl=globalThis.fetch}={}){
 if(!result)return {state:'awaiting_signature'};
 const txid=JSON.parse(result.transactions[0]).id;
 if(!/^[0-9a-f]{64}$/.test(txid)||!Object.hasOwn(BASE,request.network))throw Error('Invalid app confirmation request.');
 try{const response=await fetchImpl(BASE[request.network]+'/krc20/op/'+txid,{credentials:'omit',redirect:'error',headers:{accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(response.status===404)return {state:'confirming',txid};
  return {...issueOutcome(await boundedJSON(response),request,txid),txid};
 }catch{return {state:'confirmation_unavailable',txid};}
}
