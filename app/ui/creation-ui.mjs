import dictionary from './engine/bip39-english.mjs';
import {normalizeMnemonicInput} from './engine/wallet-creation.mjs';
// This form is served only to the isolated wallet credential window.
export function installWalletCreation({api,signCommand,action,isWorking,network,onCreated}){
 const $=id=>document.getElementById(id);
 let prepared=null,saved=false,keyfileSaved=false,recoverySaved=false,epoch=0,checkedPrefix='',finalChoices=[],wordRevision=0,wordTimer=null;
 const status=text=>{$('createStatus').textContent=text;};
 function clearWordCheck(){wordRevision++;clearTimeout(wordTimer);wordTimer=null;checkedPrefix='';finalChoices=[];$('createFinalWordWrap').hidden=true;$('createFinalWord').replaceChildren();$('createWordStatus').textContent='';}
 function clearInputs(){clearWordCheck();$('createWordSearch').value='';$('createWordHelp').open=true;fillDictionary();for(const id of ['createMnemonic','createPassword','createPasswordConfirm'])$(id).value='';}
 function reset(){epoch++;prepared=null;saved=false;keyfileSaved=false;recoverySaved=false;clearInputs();$('createWords').textContent='';$('createAddress').textContent='';$('createBackupChecklist').textContent='';status('');sync();}
 function sync(){
  updateWordCount();const busy=isWorking(),done=!!prepared;
  $('createInputs').hidden=done;$('createDone').hidden=!done;$('walletListDetails').hidden=done;
  for(const id of ['createMnemonic','createWordCount','createPassword','createPasswordConfirm','btnCreateGo','menuImportOMA','createFinalWord','createWordSearch','createWordPicker'])$(id).disabled=busy;
  for(const id of ['btnCreateDownloadRecovery','btnCreateDownloadKeyfile','btnCreateRetrySave','btnCreateCancelUnsaved'])$(id).disabled=busy||!done;
  $('btnCreateRetrySave').hidden=!done||saved;$('btnCreateCancelUnsaved').hidden=!done||saved;
  $('btnCreateContinueDlg').disabled=busy||!done||!saved||!keyfileSaved||!recoverySaved;
  $('walletManagerClose').disabled=busy||done;
  if(done)$('createBackupChecklist').textContent=`Recovery keys: ${recoverySaved?'saved':'not saved'} · Encrypted keyfile: ${keyfileSaved?'saved':'not saved'} · Local public identity: ${saved?'saved':'retry saving required'}`;
 }
 function close(){if(isWorking())return;if(prepared){status('Save both backup files and use Continue before closing.');return;}reset();$('walletListDialog').close();}
 async function savePrepared(){
  const ticket=epoch;
  try{await api({op:'creationBind'});if(ticket!==epoch)return;saved=true;status('Public wallet identity saved locally. Save both backup files to continue; the keyfile is required for each later unlock.');}
  catch{if(ticket===epoch)status('The wallet could not be added to the local list. Save both backups, then Retry saving this wallet. Existing wallets were not replaced.');}
  finally{sync();}
 }
 function fillDictionary(){
  const search=$('createWordSearch').value.trim().toLowerCase();$('createWordPicker').replaceChildren(new Option('Choose a word…',''));
  for(const word of dictionary.filter(word=>word.startsWith(search)))$('createWordPicker').add(new Option(word,word));
  $('createWordPicker').value='';
 }
 function updateWordCount(){
  const phrase=normalizeMnemonicInput($('createMnemonic').value),count=phrase?phrase.split(' ').length:0,total=Number($('createWordCount').value);
  $('createWordProgress').textContent=count===total?`${count} of ${total} words selected · phrase complete`:`${count} of ${total-1} words selected before the final checksum word`;
  return {phrase,count,total};
 }
 function wordsChanged(){
  clearWordCheck();const {phrase,count,total}=updateWordCount();
  if(count!==total-1&&count!==total)return;
  const revision=wordRevision,ticket=epoch;
  $('createWordStatus').textContent=count===total-1?'Finding compatible final words locally…':'Checking the complete phrase locally…';
  wordTimer=setTimeout(async()=>{
   try{const result=await signCommand('checkWords',{words:phrase,wordCount:total});
    if(revision!==wordRevision||ticket!==epoch||normalizeMnemonicInput($('createMnemonic').value)!==phrase||Number($('createWordCount').value)!==total)return;
    if(result.kind==='dictionary')$('createWordStatus').textContent='Words at positions '+result.positions.join(', ')+' are not in the OMA English word list. Choose recovery words from the list below.';
    else if(result.kind==='checksum')$('createWordStatus').textContent='The word count is correct, but the checksum does not match. For an existing wallet, verify its original backup. For a NEW phrase, enter the first '+(total-1)+' words and choose a compatible final word.';
    else if(result.kind==='valid')$('createWordStatus').textContent='The complete phrase has a valid checksum. Enter your passphrase and click Create once. Checksum validity does not measure guessing resistance.';
    else if(result.kind==='finalWords'){
     checkedPrefix=phrase;finalChoices=result.choices;$('createFinalWord').replaceChildren(new Option('Choose the final word…',''));
     for(const word of finalChoices)$('createFinalWord').add(new Option(word,word));$('createFinalWord').value='';$('createFinalWordWrap').hidden=false;
     $('createWordStatus').textContent=(total-1)+' words selected. Choose the final word below, enter your passphrase, then click Create once.';
    }
   }catch{if(revision===wordRevision&&ticket===epoch)$('createWordStatus').textContent='Word check did not finish. Edit a word to retry.';}
  },120);
 }
 $('createWordSearch').addEventListener('input',fillDictionary);
 $('createMnemonic').addEventListener('input',wordsChanged);$('createWordCount').addEventListener('change',wordsChanged);
 $('createWordPicker').addEventListener('change',()=>{
  if(isWorking())return;const picker=$('createWordPicker'),word=picker.value;if(!word)return;
  const {phrase,count,total}=updateWordCount(),scroll=picker.scrollTop;picker.value='';picker.scrollTop=scroll;
  if(count>=total-1){$('createWordStatus').textContent='Choose the compatible final word below. To change earlier words, edit Recovery words, in order.';return;}
  $('createMnemonic').value=[phrase,word].filter(Boolean).join(' ');wordsChanged();
 });
 $('createFinalWord').addEventListener('change',()=>{
  const choice=$('createFinalWord').value;if(isWorking()||!finalChoices.includes(choice)||normalizeMnemonicInput($('createMnemonic').value)!==checkedPrefix)return;
  $('createMnemonic').value=checkedPrefix+' '+choice;wordsChanged();
 });
 fillDictionary();
 $('btnCreateGo').addEventListener('click',()=>action(async()=>{
  const payload={words:$('createMnemonic').value,wordCount:Number($('createWordCount').value),passphrase:$('createPassword').value,confirmation:$('createPasswordConfirm').value};
  const ticket=epoch;status('Checking your entered words and preparing the encrypted wallet locally…');
  try{
   const value=await signCommand('create',payload);
   if(ticket!==epoch)return;
   prepared=value;clearInputs();$('createAddress').textContent=value.identity.address;$('createWords').textContent=value.recovery.mnemonic;sync();await savePrepared();
  }catch(error){if(ticket===epoch){$('createMnemonic').value=payload.words;wordsChanged();status(error.message);}}
  finally{payload.words='';payload.passphrase='';payload.confirmation='';sync();}
 }));
 async function backup(kind){
  const ticket=epoch;if(!prepared)return;
  try{
   const r=await api({op:'creationBackup',kind});
   if(ticket!==epoch)return;
   if(r.exported){if(kind==='recovery')recoverySaved=true;else keyfileSaved=true;status(kind==='recovery'?'Recovery keys saved to your chosen local file.':'Encrypted OMA keyfile saved to your chosen local file.');}
   else status('Save cancelled. Both backup files are still required before Continue.');
  }catch{if(ticket===epoch)status('Backup could not be saved. Retry Download; your prepared wallet is still here.');}
  finally{sync();}
 }
 $('btnCreateDownloadRecovery').addEventListener('click',()=>action(()=>backup('recovery')));
 $('btnCreateDownloadKeyfile').addEventListener('click',()=>action(()=>backup('keyfile')));
 $('btnCreateCancelUnsaved').addEventListener('click',()=>action(async()=>{if(!saved)await api({op:'cancel'});}));
 $('btnCreateRetrySave').addEventListener('click',()=>action(savePrepared));
 $('btnCreateContinueDlg').addEventListener('click',()=>action(async()=>{
  if(!prepared||!saved||!keyfileSaved||!recoverySaved)return;
  await onCreated();
 }));
 $('walletListDialog').addEventListener('cancel',event=>{event.preventDefault();close();});
 return {sync,close,open(){status('');$('createNetwork').textContent='Network: '+(network()==='mainnet'?'Mainnet':'Testnet-10');$('walletListDialog').showModal();}};
}
