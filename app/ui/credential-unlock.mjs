const el = id => document.getElementById(id);
const fileInput = el('credentialFile');
const passphraseInput = el('credentialPassphrase');
const unlock = el('credentialUnlock');
const cancel = el('credentialBack');
const status = el('credentialStatus');
let working = false;

async function invoke(query) {
  const result = await window.omaCredentials.action(query);
  if (!result.ok) throw Error(result.error);
  return result;
}

function setWorking(value) {
  working = value;
  fileInput.disabled = passphraseInput.disabled = unlock.disabled = cancel.disabled = value;
}

async function action(work) {
  if (working) return;
  setWorking(true);
  status.textContent = '';
  try {
    await work();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    setWorking(false);
    if (status.textContent) (fileInput.files.length ? passphraseInput : fileInput).focus();
  }
}

const { mode, network, address } = await invoke({ op: 'state' });
const networkLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet-10';
const identity = el('credentialIdentity');
identity.textContent = address ? networkLabel + ' · ' + address.slice(0, 15) + '…' + address.slice(-8) : networkLabel;
if (address) identity.title = address;
if (mode === 'import') {
  el('credentialTitle').textContent = 'Import OMA Wallet';
  unlock.textContent = 'Import and Unlock';
}

el('credentialForm').addEventListener('submit', event => {
  event.preventDefault();
  void action(async () => {
    const file = fileInput.files[0];
    if (!file || file.size > 300_000) throw Error('Choose an OMA keyfile or recovery JSON file, up to 300 KB.');
    const passphrase = passphraseInput.value;
    if (!passphrase.trim()) throw Error('Enter the wallet file’s original passphrase.');
    passphraseInput.value = '';
    await invoke({ op: 'unlock', fileText: await file.text(), passphrase });
  });
});
fileInput.addEventListener('change', () => { if (fileInput.files.length) passphraseInput.focus(); });
cancel.addEventListener('click', () => void action(() => invoke({ op: 'cancel' })));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    cancel.click();
  }
});
setWorking(false);
fileInput.focus();
