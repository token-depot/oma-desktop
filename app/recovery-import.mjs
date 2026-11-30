import {createOmaWallet,normalizeMnemonicInput} from './engine/wallet-creation.mjs';
const fields=['kind','v','created_at','wallet_id','wallet_type','network','mnemonic','derivation'];
export function recoverOmaWallet(k,{recovery:r,passphrase,expectedNetwork}){
 if(!r||Object.getPrototypeOf(r)!==Object.prototype||Object.keys(r).length!==fields.length||fields.some(key=>!Object.hasOwn(r,key))||r.kind!=='td-wallet-recovery'||r.v!==1||r.wallet_type!=='standard'||!['mainnet','testnet'].includes(r.network)||typeof r.wallet_id!=='string'||!/^WALLET_[A-Za-z0-9_-]{1,150}$/.test(r.wallet_id)||typeof r.created_at!=='string'||r.created_at.length>64||!Number.isFinite(Date.parse(r.created_at)))throw Error('Wallet recovery file is not a supported OMA self-custody backup.');
 if(r.network!==expectedNetwork)throw Error('Wallet recovery network differs. Select '+(r.network==='mainnet'?'Mainnet':'Testnet 10')+' before importing.');
 const d=r.derivation;
 if(!d||Object.keys(d).sort().join(',')!=='account,index,kind'||d.kind!=='receive'||d.account!==0||d.index!==0)throw Error('Wallet recovery derivation is not supported by the original OMA recovery flow.');
 if(typeof r.mnemonic!=='string'||r.mnemonic.length>1000)throw Error('Wallet recovery words are invalid.');
 const phrase=normalizeMnemonicInput(r.mnemonic);
 if(![12,24].includes(phrase.split(' ').length)||!k.Mnemonic.validate(phrase))throw Error('Wallet recovery words or checksum are invalid. The backup was not changed.');
 if(typeof passphrase!=='string'||!passphrase.trim()||passphrase.length>4096)throw Error('Wallet recovery requires its original passphrase.');
 // Same standard recovery derivation and reissued encrypted keyfile shape as OMA.
 // Keep the original wallet ID; do not create a new identity for an old backup.
 try{const result=createOmaWallet(k,phrase,passphrase.trim(),r.network,r.wallet_id,new Date().toISOString());return {identity:result.identity,envelope:result.envelope};}
 catch{throw Error('Wallet recovery could not finish. Check the file and original passphrase.');}
}
