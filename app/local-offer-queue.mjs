// Durable public Open offers awaiting publication. No keys or account cookies.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {inspectFinalKcc20OpenOffer} from './final-kcc20-open-offer.mjs';

const plain=value=>value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype;
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const offerId=value=>typeof value==='string'&&/^[0-9a-f]{24}$/.test(value);

export function createLocalOfferQueue(directory){
 const root=path.resolve(directory),file=path.join(root,'open-offers-v1.json');
 const empty=()=>({version:1,records:{}});
 function directoryCheck(){
  const stat=fs.lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Unsafe local offer directory.');
 }
 function validate(record){
  if(!plain(record)||Object.keys(record).sort().join(',')!==['createdAt','maker','network','offerBlob','offerId','operationId','publication','status','updatedAt','walletId'].sort().join(',')||!offerId(record.offerId)||!uuid(record.operationId)||typeof record.walletId!=='string'||!record.walletId||!['mainnet','testnet'].includes(record.network)||typeof record.maker!=='string'||!record.maker.startsWith(record.network==='mainnet'?'kaspa:':'kaspatest:')||typeof record.offerBlob!=='string'||!record.offerBlob||Buffer.byteLength(record.offerBlob)>512*1024||!['ready','publishing','published','cancelled'].includes(record.status)||!Number.isFinite(Date.parse(record.createdAt))||!Number.isFinite(Date.parse(record.updatedAt))||record.publication!==null&&!plain(record.publication))throw Error('Invalid local offer record.');
  if(record.publication!==null&&(Object.keys(record.publication).sort().join(',')!=='offerId,publishedAt'||record.publication.offerId!==record.offerId||!Number.isFinite(Date.parse(record.publication.publishedAt))))throw Error('Invalid offer publication receipt.');
  if(record.status==='published'&&record.publication===null||record.status!=='published'&&record.publication!==null)throw Error('Offer publication status differs.');
  let draft;try{draft=JSON.parse(record.offerBlob);}catch{throw Error('Invalid saved offer package.');}
  if(draft?.mode==='final_kcc20_open_v1'){
   inspectFinalKcc20OpenOffer(draft);
   if(draft.offerId!==record.offerId||draft.maker.address!==record.maker||
     draft.maker.walletId!==record.walletId||draft.networkId!==(record.network==='mainnet'?'mainnet':'testnet-10'))
    throw Error('Saved Final KCC20 offer differs from its queue record.');
  }else if(!plain(draft)||draft.mode!=='open_swap_v2'||!plain(draft.maker)||!(/^[0-9a-f]{64}$/.test(draft.listRevealTxid))||!(/^[0-9a-f]{64}$/.test(draft.termsCommitment))||draft.maker.kasReceiveAddress!==record.maker||draft.maker.walletId!==record.walletId||draft.maker.networkId!==(record.network==='mainnet'?'mainnet':'testnet-10')||createHash('sha256').update(`${draft.listRevealTxid}\n${draft.termsCommitment}`,'utf8').digest('hex').slice(0,24)!==record.offerId)throw Error('Saved offer package differs from its queue record.');
  return record;
 }
 function read(){
  if(!fs.existsSync(root))return empty();directoryCheck();
  let fd;try{
   try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(error){if(error.code==='ENOENT')return empty();throw error;}
   const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>32*1024*1024)throw Error('Unsafe local offer file.');
   const data=JSON.parse(fs.readFileSync(fd,'utf8'));if(!plain(data)||data.version!==1||!plain(data.records)||Object.keys(data).sort().join(',')!=='records,version')throw Error('Invalid local offer queue.');
   for(const [id,record] of Object.entries(data.records))if(id!==record?.offerId)throw Error('Local offer identity differs.');else validate(record);
   return data;
  }catch{throw Error('Local offers could not be read. Existing data was preserved.');}finally{if(fd!==undefined)fs.closeSync(fd);}
 }
 function write(data){
  const text=JSON.stringify(data)+'\n';if(Buffer.byteLength(text)>32*1024*1024)throw Error('Local offer queue is full.');
  fs.mkdirSync(root,{recursive:true,mode:0o700});directoryCheck();
  const temp=path.join(root,'.open-offers-'+randomUUID()+'.tmp');let fd;
  try{fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);fs.writeFileSync(fd,text);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temp,file);const dirFd=fs.openSync(root,fs.constants.O_RDONLY);try{fs.fsyncSync(dirFd);}finally{fs.closeSync(dirFd);}}
  finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
 }
 function change(id,fn){const data=read(),current=data.records[id];if(!current)throw Error('Local offer was not found.');const next=validate(fn(structuredClone(current)));if(next.offerId!==id||next.offerBlob!==current.offerBlob||next.operationId!==current.operationId||next.walletId!==current.walletId||next.maker!==current.maker||next.network!==current.network)throw Error('Saved offer identity changed.');data.records[id]=next;write(data);return structuredClone(next);}
 return Object.freeze({
  list(walletId=null){return Object.values(read().records).filter(record=>walletId===null||record.walletId===walletId).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).map(record=>structuredClone(record));},
  get(id){if(!offerId(id))throw Error('Invalid offer ID.');return structuredClone(read().records[id]||null);},
  putReady(input){const now=new Date().toISOString(),record=validate({...input,status:'ready',publication:null,createdAt:input.createdAt||now,updatedAt:now}),data=read(),old=data.records[record.offerId];if(old){if(old.offerBlob!==record.offerBlob||old.operationId!==record.operationId||old.walletId!==record.walletId||old.maker!==record.maker||old.network!==record.network)throw Error('Saved offer differs.');return structuredClone(old);}data.records[record.offerId]=record;write(data);return structuredClone(record);},
  markPublishing(id){return change(id,record=>{if(record.status==='ready')record.status='publishing';else if(!['publishing','published'].includes(record.status))throw Error('Offer cannot be published.');record.updatedAt=new Date().toISOString();return record;});},
  markPublished(id,receipt){return change(id,record=>{if(!plain(receipt)||receipt.offerId!==id||!Number.isFinite(Date.parse(receipt.publishedAt)))throw Error('Publication receipt differs.');if(record.status==='published'){if(JSON.stringify(record.publication)!==JSON.stringify(receipt))throw Error('Publication receipt changed.');return record;}if(!['ready','publishing'].includes(record.status))throw Error('Offer cannot be published.');record.status='published';record.publication={offerId:id,publishedAt:receipt.publishedAt};record.updatedAt=new Date().toISOString();return record;});},
  markCancelled(id){return change(id,record=>{if(record.status==='published')throw Error('Published offer cancellation requires board tracking.');record.status='cancelled';record.updatedAt=new Date().toISOString();return record;});}
 });
}
