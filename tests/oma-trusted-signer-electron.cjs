// Run with the existing Electron binary, a candidate payload, and a disposable profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, dialog, powerMonitor } = require('electron');

const payload = process.argv[2];
assert(path.isAbsolute(payload), 'Supply the absolute candidate payload path.');
const version = JSON.parse(fs.readFileSync(path.join(payload, 'package.json'), 'utf8')).version;
const expectedVersion = process.argv[3];
if (expectedVersion) assert.equal(version, expectedVersion, 'Candidate package version differs from the expected release.');
const usesInlineCredentials = fs.existsSync(path.join(payload, 'inline-credentials.cjs'));
const checksInlineScroll = usesInlineCredentials && version !== '0.3.173';
const usesCompactUnlock = fs.existsSync(path.join(payload, 'ui', 'credential-unlock.html'));
const usesManualWebsiteUnlock = usesCompactUnlock && version !== '0.3.175';
const checksKasConfirmation = process.env.OMA_TEST_KAS_CONFIRMATION === '1';
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'oma-credential-electron-'));
app.setPath('appData', temporary);
app.setPath('userData', temporary);
app.setPath('sessionData', temporary);
app.setVersion(version);

let sdk, fundingAddress, approveSpend = false, nativeReviews = 0;
const submitted = [];
let kasAccepted = false, kasBalanceReads = 0, kasStatusReads = 0;

function acceptedKasRecord(tx) {
  const inputs = tx.inputs.map((input, index) => ({
    index,
    transaction_id: tx.id,
    previous_outpoint_hash: input.transactionId,
    previous_outpoint_index: input.index,
    signature_script: input.signatureScript
  }));
  const outputs = tx.outputs.map((output, index) => {
    const address = sdk.addressFromScriptPublicKey(output.scriptPublicKey, 'mainnet');
    try {
      return { index, transaction_id: tx.id, amount: output.value,
        script_public_key: output.scriptPublicKey.slice(4), script_public_key_address: address.toString() };
    } finally {
      address.free();
    }
  });
  return { transaction_id: tx.id, is_accepted: true, accepting_block_hash: 'a3'.repeat(32),
    version: tx.version, subnetwork_id: tx.subnetworkId, payload: tx.payload, inputs, outputs };
}

// The packaged app uses its normal UI and IPC. Only fixtures answer network reads.
globalThis.fetch = async input => {
  const url = new URL(input);
  if (checksKasConfirmation && url.origin === 'https://api.kaspa.org') {
    const tx = submitted[0];
    if (tx && url.pathname === '/transactions/' + tx.id) {
      kasStatusReads++;
      if (!kasAccepted) return Response.json({ transaction_id: tx.id, is_accepted: false });
      return Response.json(acceptedKasRecord(tx));
    }
    if (fundingAddress && decodeURIComponent(url.pathname) === '/addresses/' + fundingAddress + '/balance') {
      kasBalanceReads++;
      const balance = kasAccepted ? acceptedKasRecord(tx).outputs.find(output =>
        output.script_public_key_address === fundingAddress).amount : '1000000000';
      return Response.json({ address: fundingAddress, balance });
    }
  }
  throw Error('Offline qualification');
};
globalThis.WebSocket = class { constructor() { throw Error('Offline qualification'); } };
globalThis.omaSyntheticRpc = k => {
  sdk = k;
  const rpc = {
    getFeeEstimate: async () => ({ estimate: { normalBuckets: [{ feerate: 1 }] } }),
    async getUtxosByAddresses({ addresses }) {
      if (!fundingAddress || !addresses.includes(fundingAddress)) return { entries: [] };
      const script = k.payToAddressScript(fundingAddress);
      try {
        return { entries: [{ outpoint: { transactionId: '91'.repeat(32), index: 0 },
          amount: 1_000_000_000n, scriptPublicKey: script.toJSON(), blockDaaScore: 1n, isCoinbase: false }] };
      } finally { script.free(); }
    },
    async submitTransaction({ transaction }) {
      const row = JSON.parse(transaction.serializeToSafeJSON());
      submitted.push(row);
      return { transactionId: row.id };
    }
  };
  return { get: async () => rpc, close: async () => {} };
};
const chainUrl = pathToFileURL(path.join(payload, 'chain-runtime.mjs')).href;
const appearanceUrl = pathToFileURL(path.join(payload, 'local-appearance.mjs')).href;
registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (usesCompactUnlock && url === appearanceUrl) {
      // Exercise real skin preferences with a simulated entitlement in this disposable app.
      const source = Buffer.from(result.source).toString('utf8');
      const check = 'export function hasLocalTdplusPurchase(records, journal) {';
      assert.equal(source.split(check).length, 2);
      return { ...result, source: source.replace(check,
        'export function hasLocalTdplusPurchase() { return true; }\nfunction unusedPurchaseCheck(records, journal) {') };
    }
    if (url !== chainUrl) return result;
    const source = Buffer.from(result.source).toString('utf8');
    const factory = 'export function createRpcPool(k=sdk){';
    assert.equal(source.split(factory).length, 2);
    return { ...result, source: source.replace(factory, factory + 'return globalThis.omaSyntheticRpc(k); }\nfunction unusedLiveRpcPool(k=sdk){') };
  }
});
const savedFiles = new Map();
dialog.showSaveDialog = async (parent, options) => {
  assert.equal(parent.webContents.getURL(), 'oma-wallet://credentials/credential-window.html');
  assert.match(options.defaultPath, /^td-wallet-(?:recovery-)?v1-WALLET_[0-9]+_[a-f0-9]+\.json$/);
  const filePath = path.join(temporary, options.defaultPath);
  savedFiles.set(options.defaultPath.includes('recovery') ? 'recovery' : 'keyfile', filePath);
  return { canceled: false, filePath };
};
dialog.showMessageBox = async (parent, options) => {
  if (options.title === 'Confirm recovered OMA wallet') {
    assert.equal(parent.webContents.getURL(), usesInlineCredentials ? publicPage : unlockPage);
    return { response: 1 };
  }
  assert.equal(parent.webContents.getURL(), 'oma-wallet://app/wallet.html');
  assert.equal(options.title, 'Review and sign locally');
  nativeReviews++;
  return { response: approveSpend ? 1 : 0 };
};

const publicPage = 'oma-wallet://app/wallet.html';
const credentialPage = 'oma-wallet://credentials/credential-window.html';
const unlockPage = usesCompactUnlock ? 'oma-wallet://credentials/credential-unlock.html' : credentialPage;
const inlinePage = 'oma-wallet://credentials/credential-inline.html';
const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const passphrase = 'Synthetic packaged wallet credential';
const errors = [];
app.on('browser-window-created', (_event, win) => {
  win.show = () => {};
  win.webContents.on('console-message', event => {
    if (event.level === 'error' && /ReferenceError|TypeError|SyntaxError|Failed to load/i.test(event.message))
      errors.push(event.message);
  });
});

async function waitFor(check, description) {
  for (let count = 0; count < 200; count++) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error('Timed out waiting for ' + description);
}

const at = url => BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
const js = (win, source) => win.webContents.executeJavaScript(source);
const click = (win, id) => js(win, 'document.getElementById(' + JSON.stringify(id) + ').click()');
const getStatus = (win, id) => js(win, 'document.getElementById(' + JSON.stringify(id) + ').textContent');

async function selectSkin(wallet, skin, useAsDefault) {
  await waitFor(() => js(wallet, "!document.getElementById('walletColors').hidden"), 'wallet colors');
  await click(wallet, 'walletColors');
  await js(wallet, `(() => {
    const useAsDefault = document.getElementById('walletSkinDefault');
    useAsDefault.checked = ${useAsDefault};
    useAsDefault.dispatchEvent(new Event('change'));
    document.getElementById('walletSkinColor').value = ${JSON.stringify(skin)};
  })()`);
  await click(wallet, 'walletSkinSave');
  await waitFor(() => js(wallet, `document.body.dataset.skin === ${JSON.stringify(skin)} &&
    !document.getElementById('walletColorsDialog').open`), 'selected wallet skin');
}

async function checkSheet(wallet, sheet, skin) {
  assert.equal(sheet.isModal(), true);
  assert.equal(sheet.getParentWindow().id, wallet.id);
  assert.notEqual(sheet.webContents.session, wallet.webContents.session);
  const walletStyle = await js(wallet, `({
    background: getComputedStyle(document.body).getPropertyValue('--td-skin-table-bg-rgb').trim(),
    font: getComputedStyle(document.body).fontSize,
    buttonFont: getComputedStyle(document.getElementById('btnKeyfileUnlock')).fontSize
  })`);
  const appearance = await js(sheet, `(() => {
    const body = getComputedStyle(document.body);
    const button = document.getElementById('credentialUnlock');
    const rect = button.getBoundingClientRect();
    return {
      skin: document.body.dataset.skin, background: body.backgroundColor, font: body.fontSize,
      buttonFont: getComputedStyle(button).fontSize, width: innerWidth, height: innerHeight,
      buttonsBottom: rect.bottom, buttonsRight: rect.right,
      publicBridge: typeof omaDesktop, node: typeof require
    };
  })()`);
  assert.equal(appearance.skin, skin);
  assert.equal(appearance.background, 'rgb(' + walletStyle.background + ')');
  assert.equal(appearance.font, walletStyle.font);
  assert.equal(appearance.buttonFont, walletStyle.buttonFont);
  assert.equal(appearance.publicBridge, 'undefined');
  assert.equal(appearance.node, 'undefined');
  const screenshots = process.env.OMA_CREDENTIAL_SNAPSHOTS;
  if (screenshots) {
    const rect = { x: 0, y: 0, width: appearance.width, height: appearance.height };
    const image = await sheet.webContents.capturePage(rect, { stayHidden: true, stayAwake: true });
    assert(!image.isEmpty());
    fs.writeFileSync(path.join(screenshots, 'unlock-' + skin + '.png'), image.toPNG());
  }
  assert(appearance.width <= 480 && appearance.height <= 360 && appearance.buttonsBottom + 8 <= appearance.height &&
    appearance.buttonsRight <= appearance.width, JSON.stringify(appearance));
}

async function checkRedeemSurface(wallet, skin) {
  await selectSkin(wallet, skin, false);
  await click(wallet, 'btnRedeem');
  await waitFor(() => js(wallet, "document.getElementById('desktopRedeem').open && !document.getElementById('desktopRedeemCancel').disabled"), 'the Redeem dialog');
  const surface = await js(wallet, `(() => {
    const card = document.querySelector('#desktopRedeem > article');
    const style = getComputedStyle(card);
    return {
      background: style.backgroundColor,
      skinSurface: style.getPropertyValue('--td-skin-table-bg-rgb').trim(),
      image: style.backgroundImage, blur: style.backdropFilter,
      networkOpacity: getComputedStyle(card.querySelector('header small')).opacity
    };
  })()`);
  assert.equal(surface.background, 'rgb(' + surface.skinSurface + ')');
  assert.equal(surface.image, 'none');
  assert.equal(surface.blur, 'none');
  assert.equal(surface.networkOpacity, '1');
  const screenshots = process.env.OMA_CREDENTIAL_SNAPSHOTS;
  if (screenshots) {
    // Fill the display with invented values to inspect the form against its dimmed backdrop.
    await js(wallet, `(() => {
      document.getElementById('desktopRedeemStatus').textContent =
        'Choose a vault and an amount. Review the KAS payout and network fee in OMA.';
      const balance = document.getElementById('desktopRedeemBalance');
      balance.hidden = false;
      balance.textContent = 'Verified balances · 6.000000 DKD1';
      document.getElementById('desktopRedeemFields').hidden = false;
      document.getElementById('desktopRedeemSymbol').textContent = '(DKD1)';
      document.getElementById('desktopRedeemVault').replaceChildren(new Option('DKD1 · Vault …00000001 · Up to 4.000000'));
    })()`);
    await js(wallet, "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))");
    const rect = await js(wallet, "({ x: 0, y: 0, width: innerWidth, height: innerHeight })");
    const image = await wallet.webContents.capturePage(rect, { stayHidden: true, stayAwake: true });
    assert(!image.isEmpty());
    fs.writeFileSync(path.join(screenshots, 'redeem-' + skin + '.png'), image.toPNG());
  }
  await click(wallet, 'desktopRedeemCancel');
  await waitFor(() => js(wallet, "!document.getElementById('desktopRedeem').open"), 'close the Redeem dialog');
}

async function useKeyfile(win, file, password) {
  const text = fs.readFileSync(file, 'utf8'), name = path.basename(file);
  const [fileId, passwordId, buttonId] = usesInlineCredentials
    ? ['keyfileFile', 'keyfilePass', 'btnKeyfileUnlock']
    : ['credentialFile', 'credentialPassphrase', 'credentialUnlock'];
  await js(win, `(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'application/json' }));
    document.getElementById(${JSON.stringify(fileId)}).files = transfer.files;
    document.getElementById(${JSON.stringify(passwordId)}).value = ${JSON.stringify(password)};
    document.getElementById(${JSON.stringify(buttonId)}).click();
  })()`);
}

async function check() {
  const wallet = await waitFor(() => at(publicPage), 'the packaged wallet page');
  await waitFor(async () => (await getStatus(wallet, 'previewModeLabel')).trim() === 'OMA DESKTOP WALLET ' + version,
    'wallet header showing the packaged version');
  assert(app.getPath('userData').startsWith(temporary + path.sep));
  const bridge = await js(wallet, `({
    node: typeof require,
    credentialBridge: typeof omaCredentials,
    secretInput: Boolean(document.querySelector('input[type=password], #createMnemonic')),
    oldReadiness: typeof omaDesktop.reportReadiness
  })`);
  assert.deepEqual(bridge, { node: 'undefined', credentialBridge: 'undefined', secretInput: false, oldReadiness: 'undefined' });
  assert.match((await js(wallet,
    "omaDesktop.wallet({op:'creationBackup',kind:'keyfile',envelope:{},recovery:null})")).error, /trusted signer or credential window/);

  await click(wallet, 'btnCreateWalletMenu');
  const create = await waitFor(() => at(credentialPage), 'the wallet creation window');
  assert.notEqual(create.webContents.session, wallet.webContents.session);
  assert.equal(create.getParentWindow().id, wallet.id);
  await waitFor(() => js(create, "document.getElementById('walletListDialog').open"), 'the trusted creation form');
  assert.deepEqual(await js(create, "({walletBridge:typeof omaDesktop, node:typeof require, credentialBridge:typeof omaCredentials})"),
    { walletBridge: 'undefined', node: 'undefined', credentialBridge: 'object' });
  await js(create, `(() => {
    document.getElementById('createMnemonic').value=${JSON.stringify(phrase)};
    document.getElementById('createPassword').value=${JSON.stringify(passphrase)};
    document.getElementById('createPasswordConfirm').value=${JSON.stringify(passphrase)};
    document.getElementById('btnCreateGo').click();
  })()`);
  await waitFor(() => js(create, "!document.getElementById('btnCreateDownloadRecovery').disabled"), 'created wallet')
    .catch(async error => { throw Error(error.message + '. Form: ' + await getStatus(create, 'createStatus') + '. Console: ' + errors.join(' | ')); });
  await click(create, 'btnCreateDownloadRecovery');
  await waitFor(() => savedFiles.has('recovery'), 'the native recovery export');
  await waitFor(() => js(create, "!document.getElementById('btnCreateDownloadKeyfile').disabled"), 'the keyfile export button');
  await click(create, 'btnCreateDownloadKeyfile');
  await waitFor(() => js(create, "!document.getElementById('btnCreateContinueDlg').disabled"), 'both backup receipts');
  await click(create, 'btnCreateContinueDlg').catch(() => {});
  const createdStatus = usesCompactUnlock ? 'Wallet created. Use Unlock Wallet to choose its keyfile.' :
    'Wallet created. Choose its keyfile to unlock it.';
  await waitFor(async () => !at(credentialPage) && await getStatus(wallet, 'previewStatus') ===
    createdStatus, 'return to the wallet');
  for (const file of savedFiles.values()) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert(!fs.readFileSync(savedFiles.get('keyfile'), 'utf8').includes(phrase));

  async function credentialForm() {
    if (usesInlineCredentials) {
      const pane = await waitFor(() => wallet.contentView.children.find(view =>
        view.webContents?.getURL() === inlinePage && view.getVisible()), 'the attached credential view');
      assert.notEqual(pane.webContents.session, wallet.webContents.session);
      assert.equal(await js(wallet, "Boolean(document.getElementById('keyfileFile'))"), false);
      assert.equal(await js(pane, 'typeof omaDesktop'), 'undefined');
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      return pane;
    }
    await click(wallet, 'btnKeyfileUnlock');
    const panel = await waitFor(() => at(unlockPage), 'the unlock window');
    await waitFor(() => js(panel, "!document.getElementById('credentialInput').hidden && !document.getElementById('credentialFile').disabled"), 'the trusted unlock form');
    return panel;
  }
  if (usesCompactUnlock) {
    assert.equal(await getStatus(wallet, 'btnKeyfileUnlock'), 'Unlock Wallet');
    assert.equal(await getStatus(wallet, 'btnKeyfileClear'), 'Lock');
    await selectSkin(wallet, 'gold', true);
    const light = await credentialForm();
    await checkSheet(wallet, light, 'gold');
    await click(light, 'credentialBack').catch(() => {});
    await waitFor(async () => !at(unlockPage) && await getStatus(wallet, 'keyfileStatus') === 'Locked', 'cancel without unlocking');
    if (usesManualWebsiteUnlock) {
      app.emit('open-url', { preventDefault() {} }, 'oma-issue-v0132://site-connect/' + 'a'.repeat(43));
      await waitFor(async () => /Click Unlock Wallet/.test(await getStatus(wallet, 'hostedConnectionNotice')),
        'inline guidance after launching from the website');
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      assert.equal(await getStatus(wallet, 'keyfileStatus'), 'Locked');
      for (const network of ['testnet', 'mainnet']) {
        await js(wallet, `(() => {
          const select = document.getElementById('networkSelect');
          select.value = ${JSON.stringify(network)};
          select.dispatchEvent(new Event('change'));
        })()`);
        const label = network === 'testnet' ? 'testnet-10' : 'mainnet';
        await waitFor(async () => await getStatus(wallet, 'networkNote') === label, 'the selected network');
      }
      await waitFor(async () => /Connect Active Wallet again/.test(await getStatus(wallet, 'hostedConnectionNotice')),
        'fresh connection required after a network change');
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      await checkRedeemSurface(wallet, 'green');
      await checkRedeemSurface(wallet, 'green_black');
    }
    await selectSkin(wallet, 'blue_black', false);
    if (!usesManualWebsiteUnlock) {
      const { list } = await js(wallet, "omaDesktop.wallet({op:'list',network:'mainnet'})");
      wallet.webContents.send('oma-wallet:website-unlock', { network: 'mainnet', id: list.activeId });
      await waitFor(() => at(unlockPage), 'the sheet from the website unlock prompt');
      await js(wallet, "omaDesktop.wallet({op:'list',network:'testnet'})");
      await waitFor(() => !at(unlockPage), 'stale sheet closed after a network change');
      await js(wallet, "omaDesktop.wallet({op:'list',network:'mainnet'})");
    }
  }
  const unlock = await credentialForm();
  const statusOwner = usesInlineCredentials ? unlock : wallet;
  const messageId = usesInlineCredentials ? 'keyfileMessage' : 'credentialStatus';
  if (usesCompactUnlock) await checkSheet(wallet, unlock, 'blue_black');
  if (usesInlineCredentials) {
    const row = await js(wallet, `(() => {
      const box = document.getElementById('keyfileRow').getBoundingClientRect();
      return { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.right) - Math.ceil(box.x) };
    })()`);
    const bounds = unlock.getBounds();
    assert.deepEqual({ x: bounds.x, y: bounds.y, width: bounds.width }, row);
    await waitFor(() => js(unlock,
      "document.getElementById('keyfileForm').getBoundingClientRect().bottom <= window.innerHeight"),
    'the complete unlock row to fit at normal wallet width');
    await click(wallet, 'btnRedeem');
    await waitFor(() => !unlock.getVisible(), 'credential view hidden behind the Redeem dialog');
    await click(wallet, 'desktopRedeemCancel');
    await waitFor(() => unlock.getVisible(), 'credential view restored after closing Redeem');
  }
  await useKeyfile(unlock, savedFiles.get('keyfile'), 'wrong passphrase');
  await waitFor(async () => /could not be unlocked/.test(await getStatus(unlock, messageId)), 'wrong passphrase rejection');
  await useKeyfile(unlock, savedFiles.get('keyfile'), passphrase).catch(() => {});
  await waitFor(async () => !at(unlockPage) && await getStatus(statusOwner, 'keyfileStatus') === 'Unlocked', 'the signer readiness update');

  if (usesCompactUnlock) {
    await waitFor(async () => !(await getStatus(wallet, 'lastUpdated')).includes('Updating'), 'holdings refresh');
    const position = () => js(wallet, `(() => {
      const button = document.getElementById('btnKeyfileClear');
      const rect = button.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
        relativeY: rect.top - button.closest('.card').getBoundingClientRect().top, scroll: window.scrollY };
    })()`);
    const before = await position();
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    for (const distance of [96, -96]) {
      const start = await position();
      wallet.webContents.sendInputEvent({
        type: 'mouseWheel', x: Math.round(start.x), y: Math.round(start.y),
        deltaY: -distance, hasPreciseScrollingDeltas: true,
      });
      const after = await waitFor(async () => {
        const next = await position();
        if (next.scroll === start.scroll + distance) return next;
      }, 'scrolling the card and its Lock button together');
      assert.equal(after.y, start.y - distance);
      assert.equal(after.relativeY, before.relativeY);
    }
  }

  if (checksInlineScroll) {
    await waitFor(async () => !(await getStatus(wallet, 'lastUpdated')).includes('Updating'), 'holdings refresh');
    assert(unlock.getVisible(), 'the unlocked credential row is visible');
    const { width, height } = unlock.getBounds();
    const x = Math.floor(width / 2);
    const y = Math.floor(height / 2);
    for (const distance of [96, -96]) {
      const start = await js(wallet, 'window.scrollY');
      unlock.webContents.sendInputEvent({
        type: 'mouseWheel', x, y, deltaY: -distance, hasPreciseScrollingDeltas: true,
      });
      await waitFor(async () => await js(wallet, 'window.scrollY') === start + distance,
        'wallet scrolling with the pointer over the credential row');
    }
  }

  const active = await js(wallet, "omaDesktop.wallet({op:'list',network:'mainnet'})");
  const walletId = active.list.activeId;
  fundingAddress = active.snapshot.address;
  const key = new sdk.PrivateKey('92'.repeat(32)), address = key.toAddress('mainnet');
  const to = address.toString();
  address.free();
  key.free();
  const send = () => js(wallet, `(async () => {
    const walletId = ${JSON.stringify(walletId)};
    const { ok, intent, error } = await omaDesktop.wallet({op:'begin',query:{
      network:'mainnet',id:walletId,token:'KAS',to:${JSON.stringify(to)},amount:'1',useMax:false}});
    if (!ok) throw Error(error);
    return omaDesktop.signer({op:'send',walletId,operationId:intent.id});
  })()`);
  assert.match((await send()).error, /cancel/i);
  assert.equal(submitted.length, 0);
  approveSpend = true;
  if (checksKasConfirmation) {
    const balance = () => js(wallet, "document.querySelector('#assetsBody .asset-balance-cell')?.textContent");
    await click(wallet, 'btnRefresh');
    await waitFor(async () => await balance() === '10' && await js(wallet, "!document.getElementById('btnSend').disabled"),
      'initial spendable KAS balance');
    const originalReads = kasBalanceReads;
    await js(wallet, `(() => {
      document.getElementById('wTo').value = ${JSON.stringify(to)};
      document.getElementById('wAmt').value = '1';
      document.getElementById('tokenSelect').value = 'KAS';
    })()`);
    await click(wallet, 'btnSend');
    await waitFor(async () => kasStatusReads > 0 &&
      await getStatus(wallet, 'wSendResult') === 'Waiting for network confirmation…', 'pending KAS confirmation');
    assert.equal(await balance(), '10');
    assert.equal(kasBalanceReads, originalReads, 'no refresh before acceptance');
    kasAccepted = true;
    const confirmed = acceptedKasRecord(submitted[0]);
    const expectedChange = confirmed.outputs.find(output => output.script_public_key_address === fundingAddress).amount;
    await waitFor(async () => await getStatus(wallet, 'wSendResult') === 'Send confirmed.' &&
      Math.round(Number(await balance()) * 100_000_000) === Number(expectedChange), 'confirmed send refresh without clicking Refresh');
    assert.equal(kasBalanceReads, originalReads + 1);
    await waitFor(async () => (await getStatus(wallet, 'operationList')).includes('Accepted · KAS'), 'accepted transaction history');
  } else {
    assert.equal((await send()).ok, true);
  }
  assert.equal(nativeReviews, 2);
  assert.equal(submitted.length, 1);
  assert.match(submitted[0].inputs[0].signatureScript, /^[0-9a-f]+$/);

  await click(statusOwner, 'btnKeyfileClear');
  await waitFor(async () => await getStatus(statusOwner, 'keyfileStatus') === 'Locked', 'manual lock');
  let recover;
  if (usesInlineCredentials || usesCompactUnlock) {
    await click(wallet, 'btnCreateWalletMenu');
    const manage = await waitFor(() => at(credentialPage), 'the import entry point');
    await waitFor(() => js(manage, "document.getElementById('walletListDialog').open"), 'the wallet management menu');
    await click(manage, 'menuImportOMA').catch(() => {});
    if (usesCompactUnlock) {
      recover = await waitFor(() => at(unlockPage), 'compact import sheet');
      await waitFor(async () => await getStatus(recover, 'credentialTitle') === 'Import OMA Wallet', 'the import form');
    } else {
      await waitFor(async () => !at(credentialPage) &&
        await getStatus(statusOwner, 'btnKeyfileUnlock') === 'Import wallet', 'inline import');
    }
  }
  recover ??= await credentialForm();
  await useKeyfile(recover, savedFiles.get('recovery'), passphrase).catch(() => {});
  await waitFor(async () => !at(unlockPage) && await getStatus(statusOwner, 'keyfileStatus') === 'Unlocked', 'recovery unlock');
  powerMonitor.emit('lock-screen');
  await waitFor(async () => await getStatus(statusOwner, 'keyfileStatus') === 'Locked', 'system screen lock');
  const data = JSON.parse(fs.readFileSync(path.join(temporary, 'OMA Desktop Wallet', 'Wallet Data', 'wallet-data-v1.json'), 'utf8'));
  assert.deepEqual(Object.keys(data.vaults[walletId]).sort(), ['address', 'network', 'publicKey', 'sourceWalletId']);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ version, isolatedProfile: true, credentialPartition: true, inlineUnlock: usesInlineCredentials,
    inlineScroll: checksInlineScroll, creationAndBackups: true, keyfileAndRecoveryUnlock: true,
    compactSheetSkins: usesCompactUnlock, cardScroll: usesCompactUnlock, systemLock: true, mockKasSendAndCancel: true,
    manualWebsiteUnlock: usesManualWebsiteUnlock, opaqueRedeem: usesManualWebsiteUnlock,
    kasConfirmationRefresh: checksKasConfirmation }));
}

const timer = setTimeout(() => { console.error('Packaged OMA qualification timed out.'); app.exit(1); }, 55_000);
app.on('will-quit', () => { clearTimeout(timer); fs.rmSync(temporary, { force: true, recursive: true }); });
require(path.join(payload, 'main.cjs'));
app.whenReady().then(check).then(
  () => app.quit(),
  error => { console.error(error.stack); app.exit(1); }
);
