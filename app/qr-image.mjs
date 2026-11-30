import {omaQrURL} from './engine/wallet-qr.mjs';
import {publicAddress} from './wallet-registry.mjs';
// Keep OMA's QR image service, while the renderer stays offline. Only a selected
// public address reaches this GET; no cookies, keys, file contents or caller URL.
export async function fetchAddressQr(address,network,fetchImpl=globalThis.fetch){
 publicAddress(address,network);
 try{
  const response=await fetchImpl(omaQrURL(address),{method:'GET',headers:{Accept:'image/png'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok||!response.body||response.headers.get('content-type')?.split(';')[0]!=='image/png')throw Error('qr_image');
  const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw Error('qr_size');chunks.push(Buffer.from(chunk));}
  const image=Buffer.concat(chunks);
  if(image.length<33||image.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||image.toString('ascii',12,16)!=='IHDR'||image.readUInt32BE(16)!==144||image.readUInt32BE(20)!==144)throw Error('qr_dimensions');
  return 'data:image/png;base64,'+image.toString('base64');
 }catch{throw Error('QR service is unavailable. Close and reopen to retry.');}
}
