// Separate atomic journal for public hosted-app plans and signed results. Never keys.
import fs from 'node:fs';import path from 'node:path';import {randomUUID,createHash} from 'node:crypto';
import {exact} from './app-request.mjs';
import {PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY,PROGRAMMABLE_KAS_PROFILE} from './programmable-kas-request.mjs';
export function createAppJournal(directory){
 const root=path.resolve(directory);
 const draftKey=(owner,id)=>{if(typeof owner!=='string'||!owner||owner.length>160||!uuid(id))throw Error('Invalid app operation.');return createHash('sha256').update(JSON.stringify([owner,id])).digest('hex');};
 const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
 const dir=()=>{const s=fs.lstatSync(root);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077))throw Error('App journal directory is unsafe.');};
 function read(name='app-requests-v1.json'){const file=path.join(root,name);let fd;try{
  if(!fs.existsSync(root))return {version:1,records:{}};dir();
  try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(e){if(e.code==='ENOENT')return {version:1,records:{}};throw e;}
  const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)||st.size>32*1024*1024)throw Error('bad file');
  const data=JSON.parse(fs.readFileSync(fd,'utf8'));exact(data,['version','records']);if(data.version!==1||!data.records||Object.getPrototypeOf(data.records)!==Object.prototype)throw Error('bad journal');if(name==='abandoned-drafts-v1.json'&&Object.entries(data.records).some(([key,value])=>!/^[0-9a-f]{64}$/.test(key)||value!==true))throw Error('bad draft journal');return data;
 }catch{throw Error('App journal cannot be read. Existing data was preserved.');}finally{if(fd!==undefined)fs.closeSync(fd);}}
 function put(record){
  exact(record,['request','requestHash','owner','status','result']);
  if(!/^[0-9a-f-]{36}$/.test(record.request?.requestId)||typeof record.owner!=='string'||!record.owner||record.owner.length>160||!/^[0-9a-f]{64}$/.test(record.requestHash)||!['prepared','signed','pending','accepted','cancelled','unknown','rejected','archived'].includes(record.status))throw Error('Invalid app journal record.');
  const data=read(),id=record.request.requestId,old=data.records[id];
  if(old&&(old.requestHash!==record.requestHash||old.owner!==record.owner||JSON.stringify(old.request)!==JSON.stringify(record.request)||old.result&&JSON.stringify(old.result)!==JSON.stringify(record.result)))throw Error('App journal immutable record changed.');
  const archiving=record.status==='archived';
  if((archiving&&(!['signed','unknown','archived'].includes(old?.status)||!old.result||
      record.request.profile!==PROGRAMMABLE_KAS_PROFILE||record.request.policy!==PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY||
      record.request.stage!=='lock'))||(old?.status==='archived'&&!archiving))
   throw Error('App archive must retain its exact signed lock.');
  data.records[id]=structuredClone(record);write('app-requests-v1.json',data);return structuredClone(record);
 }
 function write(name,data){const file=path.join(root,name),text=JSON.stringify(data)+'\n';if(Buffer.byteLength(text)>32*1024*1024)throw Error('App journal is full.');
  fs.mkdirSync(root,{recursive:true,mode:0o700});dir();const temp=path.join(root,'.app-'+randomUUID()+'.tmp');let fd;
  try{fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);fs.writeFileSync(fd,text);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temp,file);const parent=fs.openSync(root,fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}}
  finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
 }
 function isAbandoned(owner,id){return read('abandoned-drafts-v1.json').records[draftKey(owner,id)]===true;}
 function abandonDraft(owner,id){
  const key=draftKey(owner,id);
  if(Object.values(read().records).some(r=>r.owner===owner&&r.request.operationId===id))throw Error('An existing app request cannot be discarded as a draft.');
  const data=read('abandoned-drafts-v1.json');data.records[key]=true;write('abandoned-drafts-v1.json',data);
 }
 function settlement(id){if(!uuid(id))throw Error('Invalid settlement identity.');return structuredClone(read('direct-settlements-v1.json').records[id]||null);}
 function putSettlement(id,proof){
  if(!uuid(id))throw Error('Invalid settlement identity.');exact(proof,['request','result']);
  const row=read().records[id],a=proof.request?.authorization;
  if(row?.request?.stage!=='direct_authorize'||!row.result||proof.request?.stage!=='direct_buy'||JSON.stringify(a?.request)!==JSON.stringify(row.request)||JSON.stringify(a?.result)!==JSON.stringify(row.result))throw Error('Settlement identity differs.');
  const data=read('direct-settlements-v1.json'),old=data.records[id];
  if(old&&JSON.stringify(old)!==JSON.stringify(proof))throw Error('Saved settlement changed.');
  data.records[id]=structuredClone(proof);write('direct-settlements-v1.json',data);
 }
 return Object.freeze({get:id=>read().records[id]||null,list:()=>Object.values(read().records),put,isAbandoned,abandonDraft,settlement,putSettlement});
}
