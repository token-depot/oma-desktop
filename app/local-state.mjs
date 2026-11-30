import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {cleanEnvelope} from './signer-core.mjs';
import {getWalletWhitelistState} from './engine/oma-core.mjs';

const empty=()=>({version:1,vaults:{},whitelists:{},operations:{},batches:{}});
const plain=o=>o&&Object.getPrototypeOf(o)===Object.prototype;
export function createLocalState(directory,{now=()=>Date.now()}={}){
  const root=path.resolve(directory),file=path.join(root,'wallet-data-v1.json');
  function validate(state){
    if(!plain(state)||state.version!==1||Object.keys(state).sort().join(',')!=='batches,operations,vaults,version,whitelists')throw Error('Invalid local state.');
    for(const key of ['vaults','whitelists','operations','batches'])if(!plain(state[key]))throw Error('Invalid local state.');
    for(const value of Object.values(state.vaults)){
      if(!plain(value)||!['mainnet','testnet'].includes(value.network)||
        !['sourceWalletId','network','address','publicKey'].every(key=>typeof value[key]==='string'&&value[key])||
        Object.keys(value).some(key=>!['sourceWalletId','network','address','publicKey','envelope'].includes(key)))throw Error('Invalid saved wallet identity.');
      if(Object.hasOwn(value,'envelope'))cleanEnvelope(value.envelope);
    }
    for(const value of Object.values(state.whitelists)){
      if(!plain(value.by_network))throw Error('Invalid whitelist state.');
      for(const network of ['mainnet','testnet']){
        const entries=value.by_network[network]?.entries;if(!Array.isArray(entries))throw Error('Invalid whitelist entries.');
        for(const row of entries)if(typeof row.address!=='string'||!Number.isFinite(Date.parse(row.added_at))||
          (row.removed_at!==null&&!Number.isFinite(Date.parse(row.removed_at))))throw Error('Invalid whitelist timestamps.');
      }
    }
    return state;
  }
  function directoryCheck(){const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('Unsafe wallet data directory.');}
  function read(){
    let fd;
    try{
      if(!fs.existsSync(root))return empty();directoryCheck();
      try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(e){if(e.code==='ENOENT')return empty();throw e;}
      const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)||st.size>32*1024*1024)throw Error('Invalid wallet data file.');
      const state=validate(JSON.parse(fs.readFileSync(fd,'utf8')));
      // Older releases cached encrypted keyfiles for passphrase-only unlock.
      // The user has confirmed external keyfiles for the existing wallets.
      // Remove every cached copy from current local state before returning it.
      if(Object.values(state.vaults).some(value=>Object.hasOwn(value,'envelope'))){
        for(const [id,value] of Object.entries(state.vaults)){
          const {sourceWalletId,network,address,publicKey}=value;
          state.vaults[id]={sourceWalletId,network,address,publicKey};
        }
        write(state);
      }
      return state;
    }catch{throw Error('Cannot read local wallet data. Existing data was preserved.');}
    finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  function write(state){
    validate(state);const text=JSON.stringify(state,null,2)+'\n';if(Buffer.byteLength(text)>32*1024*1024)throw Error('Local journal is full. Export and review it before continuing.');
    const temp=path.join(root,'.wallet-'+randomUUID()+'.tmp');let fd;
    try{
      fs.mkdirSync(root,{recursive:true,mode:0o700});directoryCheck();
      fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
      fs.writeFileSync(fd,text);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temp,file);const parent=fs.openSync(root,fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
    }catch{throw Error('Local wallet data could not be saved. The operation was stopped.');}
    finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
  }
  function update(fn){const state=read(),result=fn(state);write(state);return structuredClone(result);}
  return Object.freeze({
    bind(walletId,identity,envelope){
      envelope=cleanEnvelope(envelope);
      if(envelope.wallet_id!==identity.sourceWalletId||!['mainnet','testnet'].includes(identity.network))throw Error('Keyfile identity mismatch.');
      return update(s=>{
        const old=s.vaults[walletId];
        if(old&&(old.address!==identity.address||old.sourceWalletId!==identity.sourceWalletId))throw Error('Saved keyfile identity changed.');
        // The selected file was authenticated before bind. Keep only public
        // identity; this also replaces that wallet's older cached envelope.
        s.vaults[walletId]={sourceWalletId:identity.sourceWalletId,network:identity.network,
          address:identity.address,publicKey:identity.publicKey};return {...identity};
      });
    },
    vault(walletId){return read().vaults[walletId]||null;},
    whitelist(walletId){return getWalletWhitelistState({whitelist:read().whitelists[walletId]});},
    changeWhitelist(walletId,network,address,action){
      if(!['mainnet','testnet'].includes(network)||!['add','remove'].includes(action))throw Error('Invalid whitelist request.');
      return update(s=>{
        const whitelist=getWalletWhitelistState({whitelist:s.whitelists[walletId]});const bucket=whitelist.by_network[network];
        const index=bucket.entries.findIndex(row=>row.address===address),iso=new Date(now()).toISOString();
        if(action==='add'){
          const row={address,added_at:iso,removed_at:null};if(index>=0)bucket.entries[index]=row;else bucket.entries.push(row);
        }else{
          if(index<0)throw Error('Whitelist address not found.');
          if(!bucket.entries[index].removed_at)bucket.entries[index]={...bucket.entries[index],removed_at:iso};
        }
        s.whitelists[walletId]=whitelist;return whitelist;
      });
    },
    putOperation(operation){return update(s=>{s.operations[operation.id]=structuredClone(operation);return operation;});},
    operation(id){return read().operations[id]||null;},
    operations(walletId){return Object.values(read().operations).filter(row=>row.intent?.walletId===walletId);},
    putBatch(batch){return update(s=>{s.batches[batch.id]=structuredClone(batch);return batch;});},
    batch(id){return read().batches[id]||null;},
    batches(walletId){return Object.values(read().batches).filter(row=>row.walletId===walletId);}
  });
}
