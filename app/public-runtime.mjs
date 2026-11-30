// Public, GET-only holdings adapter. No SDK, private key, wallet-store or transaction code.
const PUBLIC_ADDRESS = /^(?:kaspa|kaspatest):(?:[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{61}|[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{63})$/;
const KAS_ORIGIN = 'https://api.kaspa.org';
const TOKEN_ORIGIN = 'https://api.kasplex.org';
const MAX_BYTES = 2 * 1024 * 1024;

export function formatUnits(raw, decimals) {
  if (typeof raw === 'number' && (!Number.isSafeInteger(raw) || raw < 0)) throw new Error('unsafe_amount');
  const text = String(raw);
  const d = Number(decimals);
  if (!/^\d{1,80}$/.test(text) || !Number.isInteger(d) || d < 0 || d > 18) throw new Error('invalid_amount');
  const amount = BigInt(text), scale = 10n ** BigInt(d);
  const frac = (amount % scale).toString().padStart(d, '0').replace(/0+$/, '');
  return (amount / scale).toString() + (d && frac ? '.' + frac : '');
}

export function validateQuery(query) {
  if (!query || Object.getPrototypeOf(query) !== Object.prototype) throw new Error('invalid_request');
  if (Object.keys(query).some(k => !['mode', 'network', 'address'].includes(k))) throw new Error('unsupported_request_field');
  if (!['sample', 'watch'].includes(query.mode) || !['mainnet', 'testnet'].includes(query.network)) throw new Error('invalid_view');
  if (query.mode === 'sample') {
    if ('address' in query) throw new Error('unexpected_address');
    return {mode:'sample', network:query.network};
  }
  if (typeof query.address !== 'string' || (!PUBLIC_ADDRESS.test(query.address.trim())||!query.address.startsWith(query.network==='mainnet'?'kaspa:':'kaspatest:'))) throw new Error('Enter a public mainnet kaspa: address.');
  return {mode:'watch', network:query.network, address:query.address.trim()};
}

export function allowedPublicURL(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return false;
    if (u.origin === KAS_ORIGIN && !u.search) {
      const match = /^\/addresses\/([^/]+)\/balance$/.exec(u.pathname);
      return !!match && PUBLIC_ADDRESS.test(decodeURIComponent(match[1]));
    }
    if (![TOKEN_ORIGIN,'https://tn10api.kasplex.org'].includes(u.origin)) return false;
    if (/^\/v1\/krc20\/token\/[0-9a-f]{64}$/.test(u.pathname)) return !u.search;
    const match = /^\/v1\/krc20\/address\/([^/]+)\/tokenlist$/.exec(u.pathname);
    if (!match || !PUBLIC_ADDRESS.test(decodeURIComponent(match[1]))) return false;
    return [...u.searchParams.keys()].every(k => k === 'next') && u.searchParams.getAll('next').length <= 1 && (u.searchParams.get('next') || '').length <= 512;
  } catch { return false; }
}

export function sampleSnapshot(network='mainnet') {
  const names = ['SPHERE','MWHT','MWHR','KWHT','KWHR','KWHK','KMHZ','KGIRLS','CHINA'];
  const amounts = ['10','0.000001','5.000001','25','50','123456789','12','100','0.002'];
  const issues = ['TUSD','TDPROS','TDPLUS','MWHK','TDPRO','AMEKAS','TDUSD','TDENT','MMXXVI'];
  const rows = [{id:'KAS',name:'KAS',amount:'25.125',decimals:8}];
  names.forEach((name,i) => rows.push({id:name,name,amount:amounts[i],decimals:8}));
  issues.forEach((name,i) => { const ca=(i+1).toString(16).repeat(64); rows.push({id:'CA:'+ca,name,ca,amount:String((i+1)*10),decimals:8}); });
  return {mode:'sample',network,walletId:'PREVIEW_SAMPLE_WALLET',address:null,rows,
    message:'Sample holdings — demonstration only. No wallet or keys loaded.',
    errors:[],whitelistLoaded:true,whitelist:[],readOnly:true,observedAt:null,
    coverage:'Sample display only; these are not your balances.'};
}

export function createPublicRuntime({fetchImpl=globalThis.fetch,testnetBalance}={}) {
  let active = null;
  async function getJSON(value, signal) {
    if (!allowedPublicURL(value)) throw new Error('network_destination_denied');
    const r = await fetchImpl(value,{method:'GET',headers:{Accept:'application/json'},credentials:'omit',redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});
    if (!r.ok || !r.body) throw new Error('public_lookup_failed');
    const chunks=[];let total=0;
    for await (const chunk of r.body) {
      total+=chunk.length;
      if (total>MAX_BYTES) throw new Error('response_too_large');
      chunks.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async function tokenRows(address, signal,network) {
    const TOKEN_ORIGIN=network==='testnet'?'https://tn10api.kasplex.org':'https://api.kasplex.org';
    const rows=[],seenCursors=new Set(),seenAssets=new Set();let next=null,ended=false;
    for (let page=0;page<20;page++) {
      const u=new URL(`${TOKEN_ORIGIN}/v1/krc20/address/${address}/tokenlist`);
      if(next)u.searchParams.set('next',next);
      const data=await getJSON(u.href,signal);
      if(!Array.isArray(data?.result))throw new Error('invalid_token_result');
      for(const item of data.result) {
        if(!item||typeof item!=='object')throw new Error('invalid_token_row');
        const tick=typeof item.tick==='string'?item.tick.trim().toUpperCase():'';
        const ca=typeof item.ca==='string'?item.ca.trim().toLowerCase():'';
        if(!tick&&!ca)continue;
        if(tick&&!/^[A-Z0-9]{1,16}$/.test(tick))throw new Error('invalid_ticker');
        if(!tick&&!/^[0-9a-f]{64}$/.test(ca))throw new Error('invalid_token_identifier');
        const decimals=item.dec??item.decimal;
        if(decimals===undefined||decimals===null||decimals==='')throw new Error('token_decimals_unavailable');
        const amount=formatUnits(item.balance,decimals);
        if(BigInt(String(item.balance))===0n)continue;
        const id=tick||'CA:'+ca;
        if(seenAssets.has(id))throw new Error('duplicate_token_result');
        seenAssets.add(id);
        rows.push({id,name:tick||(typeof item.name==='string'?item.name.slice(0,80):'')||'CA',
          ...(tick?{}:{ca}),amount,decimals:Number(decimals)});
        if(rows.length>10000)throw new Error('token_result_limit');
      }
      next=typeof data.next==='string'&&data.next?data.next:null;
      if(!next){ended=true;break;}
      if(next.length>512||seenCursors.has(next))throw new Error('invalid_pagination');
      seenCursors.add(next);
    }
    if(!ended)throw new Error('token_pagination_limit');
    // Same optional CA metadata source as the existing wallet. Balances/decimals stay tied to tokenlist.
    for(const row of rows.filter(r=>r.ca&&r.name==='CA').slice(0,20)) {
      try {
        const info=await getJSON(`${TOKEN_ORIGIN}/v1/krc20/token/${row.ca}`,signal);
        const token=Array.isArray(info?.result)?info.result[0]:info?.result;
        if(typeof token?.name==='string'&&token.name.trim())row.name=token.name.trim().slice(0,80);
      } catch { /* retain the visible CA identifier when optional name lookup fails */ }
    }
    return rows.sort((a,b)=>Number(!!a.ca)-Number(!!b.ca));
  }

  async function readSection(query, section, signal) {
    const { address, network } = query;
    if (section === 'krc20') {
      try { return { rows: await tokenRows(address, signal, network), errors: [] }; }
      catch { return { rows: [], errors: ['KRC20 holdings unavailable; the token list could not be verified.'] }; }
    }
    const row = { id: 'KAS', name: 'KAS', amount: null, decimals: 8 };
    try {
      const data = network === 'testnet'
        ? { address, balance: await testnetBalance(address) }
        : await getJSON(`${KAS_ORIGIN}/addresses/${encodeURIComponent(address)}/balance`, signal);
      if (data?.address !== address) throw Error('address_mismatch');
      row.amount = formatUnits(data.balance, 8);
      return { rows: [row], errors: [] };
    } catch {
      return { rows: [row], errors: ['KAS balance unavailable.'] };
    }
  }

  return Object.freeze({
    readHoldingsSection(request, section) {
      const query = validateQuery(request);
      if (query.mode !== 'watch' || !['kas', 'krc20'].includes(section)) throw Error('Invalid public holdings section.');
      return readSection(query, section, AbortSignal.timeout(25000));
    },
    async readSnapshot(request) {
      const query=validateQuery(request);
      active?.abort();
      if(query.mode==='sample')return sampleSnapshot(query.network);
      const controller=new AbortController();active=controller;
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(25000)]);
      const sections = await Promise.all([
        readSection(query, 'kas', signal), readSection(query, 'krc20', signal),
      ]);
      const errors = sections.flatMap(section => section.errors);
      return {mode:'watch',network:query.network,walletId:'PUBLIC_ADDRESS_VIEW',address:query.address,
        rows:sections.flatMap(section => section.rows),
        message:errors.length?'Some holdings are unavailable.':'Public holdings refreshed.',errors,
        whitelistLoaded:false,whitelist:[],readOnly:true,observedAt:new Date().toISOString(),
        coverage:'Public KAS and KRC20 holdings. Covenant/compliance app assets remain in the existing OMA app.'};
    }
  });
}
