// Public addresses and selection only. Never read an OMA account or keyfile.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export const SAMPLE_IDS = ['sample-1', 'sample-2'];
const NETWORKS = ['mainnet', 'testnet'];
const ADDRESS = /^(kaspa|kaspatest):[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{61}(?:[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{2})?$/;
const ID = /^LOCAL_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE = 'public-wallets-v1.json';
const MAX_BYTES = 128 * 1024;
const empty = () => ({version:1, wallets:[], active:{mainnet:null, testnet:null}});
export function exactFields(value, fields) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== fields.length || fields.some(k => !Object.hasOwn(value,k)))
    throw new Error('Invalid wallet request.');
}
export function networkKey(value) {
  if (!NETWORKS.includes(value)) throw new Error('Choose mainnet or testnet-10.');
  return value;
}
export function publicAddress(value, network) {
  networkKey(network);
  if (typeof value !== 'string' || value.length > 100) throw new Error('Enter a public wallet address.');
  const address=value.trim();
  if (!ADDRESS.test(address) || !address.startsWith(network==='mainnet'?'kaspa:':'kaspatest:'))
    throw new Error('Address format does not match the selected network.');
  // Format only. This read-only list does not establish checksum, ownership or signing access.
  return address;
}
function validateState(state) {
  exactFields(state,['version','wallets','active']);
  if (state.version!==1 || !Array.isArray(state.wallets) || state.wallets.length>100)
    throw new Error('Invalid registry.');
  exactFields(state.active,NETWORKS);
  const ids=new Set(), addresses=new Set();
  for (const row of state.wallets) {
    exactFields(row,Object.hasOwn(row,'sourceWalletId')?['id','network','address','sourceWalletId']:['id','network','address']);
    if(row.sourceWalletId!==undefined&&(typeof row.sourceWalletId!=='string'||!/^WALLET_[A-Za-z0-9_-]{1,150}$/.test(row.sourceWalletId)))throw new Error('Invalid public wallet ID.');
    if (typeof row.id!=='string' || !ID.test(row.id) || ids.has(row.id)) throw new Error('Invalid registry.');
    if (publicAddress(row.address,row.network)!==row.address) throw new Error('Invalid registry.');
    const key=row.network+':'+row.address;
    if (addresses.has(key)) throw new Error('Invalid registry.');
    ids.add(row.id); addresses.add(key);
  }
  for (const network of NETWORKS)
    if (state.active[network]!==null && !SAMPLE_IDS.includes(state.active[network]) && !state.wallets.some(w=>w.id===state.active[network]&&w.network===network))
      throw new Error('Invalid registry.');
  return state;
}

export function createWalletRegistry(directory) {
  const root=path.resolve(directory), filename=path.join(root,FILE);
  function checkDirectory() {
    const st=fs.lstatSync(root);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid!==process.getuid?.() || (st.mode & 0o077))
      throw new Error('Unsafe registry directory.');
  }
  function read() {
    try {
      if (!fs.existsSync(root)) return empty();
      checkDirectory();
      let fd;
      try {
        fd=fs.openSync(filename,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
        const st=fs.fstatSync(fd);
        if (!st.isFile() || st.nlink!==1 || st.uid!==process.getuid?.() || (st.mode & 0o077) || st.size>MAX_BYTES)
          throw new Error('Invalid registry file.');
        const bytes=Buffer.alloc(MAX_BYTES+1);
        const size=fs.readSync(fd,bytes,0,bytes.length,0);
        if (size>MAX_BYTES) throw new Error('Oversized registry.');
        return validateState(JSON.parse(bytes.subarray(0,size).toString('utf8')));
      } catch (e) {if(e.code==='ENOENT')return empty();throw e;}
      finally {if(fd!==undefined)fs.closeSync(fd);}
    } catch {throw new Error('Cannot read the desktop wallet list. The existing file was left unchanged.');}
  }
  function write(state) {
    const temp=path.join(root,'.public-wallets-'+randomUUID()+'.tmp');
    let fd;
    try {
      validateState(state);
      fs.mkdirSync(root,{recursive:true,mode:0o700});checkDirectory();
      fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
      fs.writeFileSync(fd,JSON.stringify(state,null,2)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      fs.renameSync(temp,filename);
    } catch {throw new Error('Could not save the desktop wallet list. No change was applied.');}
    finally {if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
  }
  function view(state,network) {
    const wallets=state.wallets.filter(w=>w.network===network).map(w=>({...w}));
    const activeId=wallets.some(w=>w.id===state.active[network])?state.active[network]:wallets[0]?.id||null;
    return {network,activeId,wallets};
  }
  return Object.freeze({
    list(network) {networkKey(network);return view(read(),network);},
    add(network,address) {
      address=publicAddress(address,network);const state=read();
      let row=state.wallets.find(w=>w.network===network&&w.address===address);
      if(!row){
        if(state.wallets.length>=100)throw new Error('The desktop list supports up to 100 public addresses.');
        row={id:'LOCAL_'+randomUUID(),network,address};state.wallets.push(row);
      }
      state.active[network]=row.id;write(state);return view(state,network);
    },
    mergePublicCatalog(catalog) {
      exactFields(catalog,['wallets','activeSourceWalletId']);
      if(!Array.isArray(catalog.wallets)||catalog.wallets.length>100||!(catalog.activeSourceWalletId===null||typeof catalog.activeSourceWalletId==='string'))throw new Error('Invalid public catalog.');
      const rows=catalog.wallets.map(w=>{exactFields(w,['sourceWalletId','network','address']);if(typeof w.sourceWalletId!=='string'||!/^WALLET_[A-Za-z0-9_-]{1,150}$/.test(w.sourceWalletId))throw new Error('Invalid public wallet ID.');return {...w,address:publicAddress(w.address,w.network)};});
      const state=read();let added=0;
      for(const w of rows){
        let row=state.wallets.find(r=>r.network===w.network&&r.address===w.address);
        if(!row){row={id:'LOCAL_'+randomUUID(),network:w.network,address:w.address};state.wallets.push(row);added++;}
        if(row.sourceWalletId&&row.sourceWalletId!==w.sourceWalletId)throw new Error('Public address has conflicting wallet IDs.');
        row.sourceWalletId=w.sourceWalletId;
        if(w.sourceWalletId===catalog.activeSourceWalletId)state.active[w.network]=row.id;
      }
      for(const network of NETWORKS)state.active[network]=view(state,network).activeId;
      write(state);return {added,total:state.wallets.length,mainnet:view(state,'mainnet'),testnet:view(state,'testnet')};
    },
    select(network,id) {
      networkKey(network);const state=read();
      if (!state.wallets.some(w=>w.id===id&&w.network===network))
        throw new Error('Choose a wallet from this network.');
      state.active[network]=id;write(state);return view(state,network);
    },
    remove(network,id) {
      networkKey(network);const state=read();
      if (!state.wallets.some(w=>w.id===id&&w.network===network))throw new Error('Choose a saved public address to remove.');
      state.wallets=state.wallets.filter(w=>w.id!==id);
      if(state.active[network]===id)state.active[network]=state.wallets.find(w=>w.network===network)?.id||null;
      write(state);return view(state,network);
    }
  });
}
