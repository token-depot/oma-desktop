'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { authorizedSender } = require('./security.cjs');

const CREDENTIAL_PAGE = 'oma-wallet://credentials/credential-window.html';
const UNLOCK_ASSET = '/credential-unlock.html';
const UNLOCK_PAGE = 'oma-wallet://credentials' + UNLOCK_ASSET;
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
const assets = new Map([
  ['/credential-window.html', 'text/html; charset=utf-8'],
  ['/credential-window.mjs', 'text/javascript'],
  [UNLOCK_ASSET, 'text/html; charset=utf-8'],
  ['/credential-unlock.mjs', 'text/javascript'],
  ['/credential-unlock.css', 'text/css'],
  ['/creation-ui.mjs', 'text/javascript'],
  ['/engine/bip39-english.mjs', 'text/javascript'],
  ['/engine/wallet-creation.mjs', 'text/javascript'],
  ['/vendor/pico.min.css', 'text/css'],
  ['/static/css/style.css', 'text/css']
]);

function credentialAsset(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'oma-wallet:' && url.host === 'credentials' &&
      !url.username && !url.password && !url.port && !url.search && !url.hash &&
      assets.has(url.pathname) ? url.pathname : null;
  } catch {
    return null;
  }
}

function exact(input, keys) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key)))
    throw Error('Invalid wallet credential action.');
}

function credentialPreferences(partition) {
  return {
    session: partition, preload: path.join(__dirname, 'credential-preload.cjs'),
    nodeIntegration: false, contextIsolation: true, sandbox: true,
    webSecurity: true, devTools: false, webviewTag: false,
  };
}

function restrictCredentialContents(contents) {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const eventName of ['will-navigate', 'will-frame-navigate', 'will-attach-webview', 'page-title-updated'])
    contents.on(eventName, event => event.preventDefault());
}

function createCredentialWindow({ BrowserWindow, session, ipcMain, walletWindow, registry,
  walletNetwork, skinFor, signerBusy, unlock, create, checkWords, bind, saveBackup, onInterrupted }) {
  let active = null;
  const partition = session.fromPartition('oma-credentials-memory', { cache: false });
  partition.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  partition.setPermissionCheckHandler(() => false);
  partition.on('will-download', event => event.preventDefault());
  partition.webRequest.onBeforeRequest((details, respond) => respond({ cancel: !credentialAsset(details.url) }));
  partition.protocol.handle('oma-wallet', request => {
    const asset = credentialAsset(request.url);
    if (!asset || request.method !== 'GET') return new Response('', { status: 403 });
    const source = fs.readFileSync(path.join(__dirname, 'ui', asset.slice(1)));
    // The main process resolves the selected wallet's skin before the first paint.
    const body = asset === UNLOCK_ASSET
      ? source.toString('utf8').replace('data-skin="classic_teal"', 'data-skin="' + (active?.skinId ?? 'classic_teal') + '"')
      : source;
    return new Response(body, {
      headers: { 'Content-Type': assets.get(asset), 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }
    });
  });

  function finish(flow, result) {
    flow.result = result;
    flow.window.destroy();
  }

  ipcMain.handle('oma-credentials:action', async (event, input) => {
    const flow = active;
    if (!authorizedSender(event, flow?.window.webContents, flow?.page)) throw Error('Credential sender denied.');
    const guard = () => {
      if (active !== flow || flow.window.isDestroyed() || flow.window.webContents.getURL() !== flow.page)
        throw Error('The wallet credential window is closed.');
    };
    try {
      if (input?.op === 'state') {
        exact(input, ['op']);
        return { ok: true, network: flow.network, mode: flow.mode, address: flow.address };
      }
      if (flow.busy) throw Error('A wallet credential action is already running.');
      flow.busy = true;
      try {
        if (input?.op === 'cancel') {
          exact(input, ['op']);
          if (flow.bound) throw Error('Save both backup files and use Continue before closing.');
          finish(flow, null);
          return { ok: true };
        }
        if (flow.mode !== 'manage') {
          exact(input, ['op', 'fileText', 'passphrase']);
          if (input.op !== 'unlock') throw Error('Invalid wallet credential action.');
          let selected = { network: flow.network, id: flow.walletId };
          const guardSelection = () => {
            guard();
            if (walletNetwork() !== flow.network || registry.list(selected.network).activeId !== selected.id)
              throw Error('Wallet selection changed. Open the wallet dialog again.');
          };
          const result = await unlock({
            fileText: input.fileText, passphrase: input.passphrase,
            network: flow.network, selectedId: flow.walletId, importing: flow.mode === 'import',
            guard: guardSelection,
            bind: async query => {
              const bound = await bind(query, guardSelection);
              selected = { network: bound.list.network, id: bound.list.activeId };
              return bound;
            },
          });
          guardSelection();
          finish(flow, result);
          return { ok: true };
        }
        if (input?.op === 'begin-import') {
          exact(input, ['op']);
          if (flow.prepared) throw Error('Finish saving the prepared wallet first.');
          finish(flow, { kind: 'import', network: flow.network });
          return { ok: true };
        }
        if (input?.op === 'checkWords') {
          exact(input, ['op', 'words', 'wordCount']);
          return { ok: true, value: checkWords({ words: input.words, wordCount: input.wordCount }) };
        }
        if (input?.op === 'create') {
          exact(input, ['op', 'words', 'wordCount', 'passphrase', 'confirmation']);
          if (flow.prepared) throw Error('A wallet is already prepared in this window.');
          const { words, wordCount, passphrase, confirmation } = input;
          flow.prepared = create({ network: flow.network, words, wordCount, passphrase, confirmation });
          const { identity, recovery } = flow.prepared;
          return { ok: true, value: { identity, recovery: { mnemonic: recovery.mnemonic } } };
        }
        if (!flow.prepared) throw Error('Prepare a wallet first.');
        const { identity, envelope, recovery } = flow.prepared;
        if (input?.op === 'creationBind') {
          exact(input, ['op']);
          await bind({ op: input.op, identity, envelope }, guard);
          guard();
          flow.bound = true;
          return { ok: true };
        }
        if (input?.op === 'creationBackup') {
          exact(input, ['op', 'kind']);
          const { kind } = input;
          const { exported } = await saveBackup({
            op: input.op, kind, envelope, recovery: kind === 'recovery' ? recovery : null
          }, guard);
          guard();
          if (exported) flow.backups.add(kind);
          return { ok: true, exported };
        }
        exact(input, ['op']);
        if (input.op !== 'finish' || !flow.bound || !flow.backups.has('recovery') || !flow.backups.has('keyfile'))
          throw Error('Save the wallet and both backups before continuing.');
        finish(flow, { kind: 'created', network: flow.network });
        return { ok: true };
      } finally {
        flow.busy = false;
      }
    } catch (error) {
      return { ok: false, error: String(error?.message || 'Wallet credential action failed.').slice(0, 250) };
    }
  });

  function show({ mode, network, walletId }) {
    const list = registry.list(network);
    if (walletNetwork() !== network || list.activeId !== walletId || (mode === 'unlock' && !walletId))
      throw Error('Select the matching OMA wallet first.');
    if (active) throw Error('A wallet credential window is already open.');
    if (signerBusy()) throw Error('Finish the current wallet operation before opening credentials.');
    const parent = walletWindow();
    if (!parent || parent.isDestroyed()) throw Error('The wallet window is unavailable.');
    const manage = mode === 'manage';
    const page = manage ? CREDENTIAL_PAGE : UNLOCK_PAGE;
    const skinId = manage ? 'classic_teal' : skinFor({ network, id: walletId });
    const size = manage
      ? { width: 680, height: 720, title: 'OMA Desktop Wallet Credentials', backgroundColor: '#101820' }
      : { width: 440, height: 326, useContentSize: true, resizable: false,
          title: mode === 'import' ? 'Import OMA Wallet' : 'Unlock OMA Wallet' };
    const window = new BrowserWindow({
      parent, modal: true, show: false, ...size,
      webPreferences: credentialPreferences(partition)
    });
    const address = mode === 'unlock' ? list.wallets.find(wallet => wallet.id === walletId)?.address : undefined;
    const flow = { window, page, network, walletId, mode, address, skinId,
      busy: false, bound: false, prepared: null, backups: new Set(), result: null, loadError: null };
    active = flow;
    restrictCredentialContents(window.webContents);
    window.webContents.once('render-process-gone', () => {
      flow.loadError = Error('The wallet credential window closed unexpectedly.');
      window.destroy();
      if (!manage) onInterrupted();
    });
    window.on('close', event => { if (flow.busy || flow.bound) event.preventDefault(); });
    return new Promise((resolve, reject) => {
      window.once('closed', () => {
        if (active === flow) active = null;
        flow.prepared = null;
        if (flow.loadError) reject(flow.loadError);
        else resolve(flow.result);
      });
      window.once('ready-to-show', () => { if (active === flow) window.show(); });
      window.loadURL(page).catch(() => {
        if (window.isDestroyed()) return;
        flow.loadError = Error('The wallet credential window could not load.');
        window.destroy();
      });
    });
  }

  async function open(input) {
    exact(input, ['mode', 'network', 'walletId']);
    if (!['manage', 'unlock'].includes(input.mode) || !['mainnet', 'testnet'].includes(input.network))
      throw Error('Invalid wallet credential action.');
    const result = await show(input);
    return result?.kind === 'import' ? show({ ...input, mode: 'import' }) : result;
  }

  return Object.freeze({
    open,
    walletChanged(network, id) {
      if (active && active.mode !== 'manage' && (active.network !== network || active.walletId !== id))
        active.window.destroy();
    },
    window: () => active?.window ?? null,
    close: () => active?.window.destroy()
  });
}

module.exports = { createCredentialWindow };
