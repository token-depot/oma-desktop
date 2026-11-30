import { createSigner } from './signer-core.mjs';
import { recoverOmaWallet } from './recovery-import.mjs';
import { exactFields } from './wallet-registry.mjs';

const spendMethods = new Set(['send', 'signKcc20Send', 'signKcc20OpenMaker', 'signKcc20OpenSpend', 'signApp']);
const reviewWindow = 180_000;
const appRequestId = /^[0-9a-f-]{36}$/;
const walletOperationId = /^OP_[0-9a-f-]{36}$/;

function methodForOperation(operation) {
  switch (operation.build?.stage) {
    case 'kcc20_public_build':
      return 'signKcc20Send';
    case 'kcc20_open_maker_public_build':
      return 'signKcc20OpenMaker';
    case 'kcc20_open_claim_public_build':
    case 'kcc20_open_refund_public_build':
      return 'signKcc20OpenSpend';
    default:
      return 'send';
  }
}

export function createTrustedSigners({ k, artifactBytes, registry, state, stage, review, executeApp,
  onChange, now = Date.now }) {
  const slots = new Map();
  let signing = false;

  function identity(slot) {
    return slot?.signer.status() ?? null;
  }

  function enumerate() {
    const wallets = [];
    for (const [id, slot] of slots) {
      const wallet = identity(slot);
      if (wallet) wallets.push({ id, identity: wallet });
    }
    return wallets;
  }

  function lock(id) {
    const slot = slots.get(id);
    if (!slot) return;
    slot.signer.lock();
    slots.delete(id);
    onChange();
  }

  function lockAll() {
    if (!slots.size) return;
    for (const slot of slots.values()) slot.signer.lock();
    slots.clear();
    onChange();
  }

  function expire() {
    let changed = false;
    for (const [id, slot] of slots) {
      if (identity(slot)) continue;
      slots.delete(id);
      changed = true;
    }
    if (changed) onChange();
  }

  async function unlock({ fileText, passphrase, network, selectedId, importing, guard, bind }) {
    guard();
    const list = registry.list(network);
    if (list.activeId !== selectedId) throw Error('Wallet selection changed. Open the wallet dialog again.');
    const selected = list.wallets.find(wallet => wallet.id === selectedId);
    if (!importing && !selected) throw Error('Select an OMA wallet first.');
    if (typeof fileText !== 'string' || Buffer.byteLength(fileText) > 300_000)
      throw Error('Choose a wallet JSON file up to 300 KB.');
    if (typeof passphrase !== 'string' || !passphrase.trim() || passphrase.length > 4096)
      throw Error('Enter the wallet file’s original passphrase.');
    let file;
    try { file = JSON.parse(fileText); } catch { throw Error('Choose a valid OMA keyfile or recovery JSON file.'); }
    if (!file || Object.getPrototypeOf(file) !== Object.prototype)
      throw Error('Choose a valid OMA keyfile or recovery JSON file.');
    const recovered = file.kind === 'td-wallet-recovery';
    const envelope = recovered
      ? recoverOmaWallet(k, { recovery: file, passphrase, expectedNetwork: network }).envelope
      : file;
    if (selectedId) lock(selectedId);

    const signer = createSigner(k, {
      artifactBytes,
      now,
      publicStage: stage,
      async approve(details, transactions) {
        const until = now() + reviewWindow;
        const approval = await review(details, transactions);
        if (now() >= until) throw Error('Transaction approval timed out. No signature saved.');
        return approval;
      },
      async approveApp(request, requestHash) {
        const deadline = now() + reviewWindow;
        const { result } = await executeApp({ op: 'review', request, requestHash, deadline });
        if (now() >= deadline) throw Error('App approval timed out. No signature saved.');
        return result;
      }
    });
    let published = false;
    try {
      const wallet = await signer.unlock({
        envelope,
        passphrase: recovered ? passphrase.trim() : passphrase,
        expectedAddress: importing ? null : selected.address,
        expectedNetwork: importing ? null : network
      });
      guard();
      const registered = await bind({
        op: recovered ? 'bindRecovered' : 'bind',
        identity: wallet,
        envelope: { ...envelope, wallet_id: wallet.sourceWalletId, wallet_type: 'standard' }
      });
      guard();
      const id = registered.list.activeId;
      if (!id || state.vault(id)?.publicKey !== wallet.publicKey) throw Error('Wallet could not be selected after unlock.');
      slots.get(id)?.signer.lock();
      slots.set(id, { signer });
      published = true;
      onChange();
      return { kind: 'unlocked', network: wallet.network };
    } finally {
      if (!published) signer.lock();
    }
  }

  async function sign(query) {
    exactFields(query, ['op', 'walletId', 'operationId']);
    const { op, walletId, operationId } = query;
    const idPattern = op === 'signApp' ? appRequestId : walletOperationId;
    if (!spendMethods.has(op) || typeof walletId !== 'string' || walletId.length > 160 ||
        typeof operationId !== 'string' || !idPattern.test(operationId))
      throw Error('Invalid signing request.');
    const slot = slots.get(walletId);
    const wallet = identity(slot);
    if (!wallet) throw Error('Wallet is locked.');
    if (signing) throw Error('A wallet operation is already running.');
    signing = true;
    const assertCurrent = () => {
      if (slots.get(walletId) !== slot || !identity(slot)) throw Error('Wallet is locked.');
    };
    try {
      if (op === 'signApp') {
        const { input } = await executeApp({ op: 'input', id: operationId });
        assertCurrent();
        if (input.request.source !== wallet.address || input.request.network !== wallet.network ||
            input.request.publicKey !== wallet.publicKey) throw Error('Saved request belongs to a different wallet.');
        const result = await slot.signer.signApp(input);
        assertCurrent();
        return result;
      }
      const operation = state.operation(operationId);
      if (operation?.intent?.walletId !== walletId || operation.intent.network !== wallet.network ||
          operation.intent.address !== wallet.address || methodForOperation(operation) !== op)
        throw Error('Saved operation does not match this wallet or signing action.');
      const result = await slot.signer[op]({ ...operation.intent, whitelist: state.whitelist(walletId) });
      assertCurrent();
      return result;
    } finally {
      signing = false;
    }
  }

  return Object.freeze({
    unlock, sign, lock, lockAll, expire, enumerate,
    has: id => Boolean(identity(slots.get(id))),
    busy: () => signing
  });
}
