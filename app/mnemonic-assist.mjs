import words from './engine/bip39-english.mjs';
import {normalizeMnemonicInput} from './engine/wallet-creation.mjs';
const allowed=new Set(words);
export function checkEnteredWords(k,input){
 if(!input||typeof input.words!=='string'||input.words.length>1000||![12,24].includes(input.wordCount)||Object.keys(input).some(key=>!['words','wordCount'].includes(key)))throw Error('Wallet phrase check input is invalid.');
 const phrase=normalizeMnemonicInput(input.words),entered=phrase?phrase.split(' '):[],count=entered.length;
 const invalid=entered.flatMap((word,index)=>allowed.has(word)?[]:[index+1]);
 if(invalid.length)return {kind:'dictionary',count,positions:invalid};
 if(count===input.wordCount)return {kind:k.Mnemonic.validate(phrase)?'valid':'checksum',count};
 if(count===input.wordCount-1)return {kind:'finalWords',count,choices:words.filter(word=>k.Mnemonic.validate(phrase+' '+word))};
 return {kind:'count',count};
}
