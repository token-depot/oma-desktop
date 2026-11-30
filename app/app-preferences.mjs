import {createHash} from 'node:crypto';
import {createHandoffStore} from './handoff-store.mjs';
// Reuse the existing private, atomic metadata store in a separate preferences directory.
const KEY=createHash('sha256').update('oma-automatic-app-requests-v1').digest('hex');
export function createAppPreferences(directory){
 const store=createHandoffStore(directory);
 function get(){
  const records=store.read(),value=records[KEY];
  if(Object.keys(records).some(key=>key!==KEY)||value&&(Object.keys(value).join(',')!=='automaticAppRequests'||typeof value.automaticAppRequests!=='boolean'))throw Error('App preferences are invalid.');
  return value===undefined?true:value.automaticAppRequests;
 }
 function set(enabled){if(typeof enabled!=='boolean')throw Error('Invalid automatic handoff setting.');get();store.write({[KEY]:{automaticAppRequests:enabled}});}
 return Object.freeze({get,set});
}
