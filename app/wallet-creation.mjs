import {createOmaWallet,normalizeMnemonicInput} from './engine/wallet-creation.mjs';

// Only entered words. Same OMA normalization, passphrase trim and confirmation policy.
export function createLocalWallet(k,input){
 if(!input||Object.keys(input).some(key=>!['network','words','wordCount','passphrase','confirmation'].includes(key)))throw Error('Wallet creation input is invalid.');
 if(!['mainnet','testnet'].includes(input.network))throw Error('Wallet creation network is invalid.');
 if(![12,24].includes(input.wordCount)||typeof input.words!=='string'||input.words.length>1000)throw Error('Wallet creation requires 12 or 24 recovery words.');
 const phrase=normalizeMnemonicInput(input.words);
 if(phrase.split(' ').length!==input.wordCount||!k.Mnemonic.validate(phrase))throw Error('Wallet recovery words must match the selected count, word list and checksum. No words were changed or generated.');
 if(typeof input.passphrase!=='string'||!input.passphrase.trim()||input.passphrase.length>4096)throw Error('Wallet creation requires a passphrase (up to 4096 characters).');
 if(typeof input.confirmation!=='string'||!input.confirmation.trim())throw Error('Wallet creation requires passphrase confirmation.');
 const passphrase=input.passphrase.trim();
 if(passphrase!==input.confirmation.trim())throw Error('Wallet creation passphrases do not match.');
 // This random suffix is only a public record ID, matching walletStore.ts. It never creates words/keys.
 const random=crypto.getRandomValues(new Uint8Array(4));
 const wid=`WALLET_${Date.now()}_${Array.from(random,b=>b.toString(16).padStart(2,'0')).join('')}`;
 try{return createOmaWallet(k,phrase,passphrase,input.network,wid,new Date().toISOString());}
 catch{throw Error('Wallet creation could not finish. No new wallet was registered.');}
}
