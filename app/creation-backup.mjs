import {cleanEnvelope} from './signer-core.mjs';
import {exactFields} from './wallet-registry.mjs';

// Explicit local Save only. No passphrase, private key, arbitrary filename or path.
export function creationBackup(k,q){
 exactFields(q,['op','kind','envelope','recovery']);
 if(!['keyfile','recovery'].includes(q.kind))throw Error('Invalid creation backup kind.');
 const e=cleanEnvelope(q.envelope);
 if(!/^WALLET_[0-9]{13}_[0-9a-f]{8}$/.test(e.wallet_id)||!['mainnet','testnet'].includes(e.network)||e.wallet_type!=='standard'||!Number.isFinite(Date.parse(e.created_at)))throw Error('Invalid creation backup identity.');
 if(q.kind==='keyfile'){
  if(q.recovery!==null)throw Error('Unexpected recovery data for keyfile backup.');
  return {name:`td-wallet-v1-${e.wallet_id}.json`,text:JSON.stringify(e,null,2)+'\n'};
 }
 const r=q.recovery;
 exactFields(r,['kind','v','created_at','wallet_id','wallet_type','network','mnemonic','derivation']);
 exactFields(r.derivation,['kind','index','account']);
 if(r.kind!=='td-wallet-recovery'||r.v!==1||['created_at','wallet_id','wallet_type','network'].some(key=>r[key]!==e[key])||r.derivation.kind!=='receive'||r.derivation.index!==0||r.derivation.account!==0||typeof r.mnemonic!=='string'||r.mnemonic.length>1000||![12,24].includes(r.mnemonic.split(' ').length)||!k.Mnemonic.validate(r.mnemonic))throw Error('Invalid creation recovery file.');
 return {name:`td-wallet-recovery-v1-${e.wallet_id}.json`,text:JSON.stringify(r,null,2)+'\n'};
}
