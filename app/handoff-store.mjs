// Atomic local relay metadata. Contains ticket hashes and public IDs, never wallet secrets.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
export function createHandoffStore(directory,recordId=/^[0-9a-f]{64}$/){
 const root=path.resolve(directory),file=path.join(root,'issue-handoffs-v1.json');
 function directorySafe(){const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('Handoff storage is unsafe.');}
 function read(){let fd;try{
  if(!fs.existsSync(root))return {};directorySafe();
  try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(e){if(e.code==='ENOENT')return {};throw e;}
  const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)||st.size>2*1024*1024)throw Error('Invalid store.');
  const data=JSON.parse(fs.readFileSync(fd,'utf8'));
  if(data.version!==1||Object.keys(data).sort().join(',')!=='records,version'||!data.records||Object.getPrototypeOf(data.records)!==Object.prototype||Object.keys(data.records).some(k=>!recordId.test(k)))throw Error('Invalid store.');
  return data.records;
 }catch{throw Error('Handoff storage unavailable. Existing operations were preserved.');}finally{if(fd!==undefined)fs.closeSync(fd);}}
 function write(records){const text=JSON.stringify({version:1,records})+'\n';if(Buffer.byteLength(text)>2*1024*1024)throw Error('Handoff storage full.');
  fs.mkdirSync(root,{recursive:true,mode:0o700});directorySafe();const temp=path.join(root,'.handoff-'+randomUUID());let fd;
  try{fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);fs.writeFileSync(fd,text);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temp,file);const d=fs.openSync(root,fs.constants.O_RDONLY);try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}
  finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch{}}
 }
 return Object.freeze({read,write});
}
