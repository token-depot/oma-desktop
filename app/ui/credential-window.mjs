import { installWalletCreation } from './creation-ui.mjs';

const el = id => document.getElementById(id);

async function invoke(query) {
  const result = await window.omaCredentials.action(query);
  if (!result.ok) throw Error(result.error);
  return result;
}

const { network } = await invoke({ op: 'state' });
let working = false;
let creation;

async function action(next) {
  if (working) return;
  working = true;
  creation.sync();
  try {
    await next();
  } catch (error) {
    el('createStatus').textContent = error.message;
  } finally {
    working = false;
    creation.sync();
  }
}

creation = installWalletCreation({
  api: invoke,
  signCommand: async (op, payload) => (await invoke({ op, ...payload })).value,
  action,
  isWorking: () => working,
  network: () => network,
  onCreated: () => invoke({ op: 'finish' })
});
el('walletListDialog').addEventListener('close', () => void action(() => invoke({ op: 'cancel' })));
el('walletManagerClose').addEventListener('click', () => creation.close());
el('menuImportOMA').addEventListener('click', () => void action(() => invoke({ op: 'begin-import' })));
creation.open();
