import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const bundledApp = process.env.OMA_TRUSTED_SIGNER_APP;
const baselineApp = process.env.OMA_TRUSTED_SIGNER_BASELINE;
const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const passphrase = 'Synthetic signer regression';

async function fixture(t, { approve = async () => true, now = Date.now, network = 'mainnet' } = {}) {
  const load = file => import(pathToFileURL(join(bundledApp, file)));
  const [{ initializeSDK, createChainRuntime }, { createTrustedSigners }, { createWalletRegistry },
    { createLocalState }, { createWalletRuntime }, creation] = await Promise.all([
    load('chain-runtime.mjs'), load('trusted-signers.mjs'), load('wallet-registry.mjs'),
    load('local-state.mjs'), load('wallet-runtime.mjs'),
    baselineApp ? import(pathToFileURL(join(baselineApp, 'ui/wallet-creation.mjs'))) : load('wallet-creation.mjs')
  ]);
  const root = await mkdtemp(join(tmpdir(), 'oma-trusted-signer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const k = await initializeSDK();
  const registry = createWalletRegistry(join(root, 'list'));
  const state = createLocalState(join(root, 'data'), { now });
  const created = creation.createLocalWallet(k, { network, wordCount: 12, words: phrase,
    passphrase, confirmation: passphrase });
  const { identity, envelope, recovery } = created;
  const walletId = registry.add(network, identity.address).activeId;
  const addressKey = new k.PrivateKey('b1'.repeat(32));
  const address = addressKey.toAddress(network === 'testnet' ? 'testnet-10' : network);
  const recipient = address.toString();
  address.free();
  addressKey.free();
  const script = k.payToAddressScript(identity.address);
  const funding = {
    outpoint: { transactionId: 'a1'.repeat(32), index: 0 }, scriptPublicKey: script.toJSON(),
    amount: 1_000_000_000n, blockDaaScore: 1n, isCoinbase: false
  };
  script.free();
  const submissions = [], reviews = [], signerStates = [], visibleOutputs = [];
  const rpc = {
    getFeeEstimate: async () => ({ estimate: { normalBuckets: [{ feerate: 1 }] } }),
    getUtxosByAddresses: async () => ({ entries: [funding, ...visibleOutputs] }),
    async submitTransaction({ transaction }) {
      const signed = JSON.parse(transaction.serializeToSafeJSON());
      submissions.push(signed);
      return { transactionId: signed.id };
    }
  };
  const rpcPool = { get: async () => rpc };
  const chain = createChainRuntime({ registry, state, k, rpcPool, now,
    ...(network === 'testnet' ? { helpers: { exclude: async ({ entries }) => ({ entries, exclusion: {} }) } } : {}),
    recoveryFetch: async () => new Response(null, { status: 404 }),
    approve: async details => { reviews.push(details); return approve(details); } });
  const walletRuntime = createWalletRuntime({ registry, state, k, chain, confirm: async () => true });
  const signers = createTrustedSigners({ k, registry, state, now, stage: chain.stage,
    review: chain.review, executeApp: async () => { throw Error('Fixture has no saved app request.'); },
    onChange: () => signerStates.push(signers.enumerate()) });
  t.after(signers.lockAll);
  const unlock = ({ file = envelope, guard = () => {}, importing = false, password = passphrase } = {}) =>
    signers.unlock({ fileText: JSON.stringify(file), passphrase: password,
      network, selectedId: walletId, importing, guard,
      bind: query => walletRuntime.execute(query, { guard }) });
  const prepare = () => chain.begin({ network, id: walletId,
    token: 'KAS', to: recipient, amount: '1', useMax: false });
  return { k, identity, walletId, state, signers, unlock, prepare, recipient, recovery, submissions, reviews,
    signerStates, walletRuntime, visibleOutputs };
}

test('a main-owned signer opens a v1 keyfile and submits the approved saved KAS transaction', { skip: !bundledApp }, async t => {
  const f = await fixture(t);
  assert.equal(f.signers.has(f.walletId), false);
  await assert.rejects(f.unlock({ password: 'wrong' }), /could not be unlocked/);
  assert.equal(f.signers.has(f.walletId), false);
  await f.unlock();
  assert.deepEqual(f.signerStates.at(-1), [{ id: f.walletId, identity: f.identity }]);
  const intent = await f.prepare();
  const command = { op: 'send', walletId: f.walletId, operationId: intent.id };
  await assert.rejects(f.signers.sign({ ...command, payload: intent }), /Invalid wallet request/);
  assert.equal(f.reviews.length, 0);
  await f.signers.sign(command);
  assert.equal(f.reviews.length, 1);
  assert.equal(f.reviews[0].to, f.recipient);
  assert.equal(f.submissions.length, 1);
  assert.ok(f.submissions[0].inputs[0].signatureScript);
  assert.equal(f.state.operation(intent.id).status, 'complete');
  assert.deepEqual(f.state.vault(f.walletId), f.identity);
  f.signers.lock(f.walletId);
  assert.equal(f.signers.has(f.walletId), false);
});

test('Testnet KAS checks the saved transaction while locked and records confirmation once', { skip: !bundledApp }, async t => {
  const f = await fixture(t, { network: 'testnet' });
  await f.unlock();
  const intent = await f.prepare();
  const check = (body = { stage: 'kas_status' }) =>
    f.walletRuntime.execute({ op: 'stage', id: intent.id, body });
  await assert.rejects(check(), /No saved KAS submission/);
  await f.signers.sign({ op: 'send', walletId: f.walletId, operationId: intent.id });
  f.signers.lock(f.walletId);
  await assert.rejects(check({ stage: 'kas_status', transactionId: 'a1'.repeat(32) }), /Invalid wallet operation fields/);
  assert.equal((await check()).result.status, 'pending');
  const [sent] = f.submissions;
  const script = f.k.payToAddressScript(f.recipient);
  try {
    const index = sent.outputs.findIndex(output => output.scriptPublicKey.slice(4) === script.toJSON().script);
    assert.notEqual(index, -1);
    const exact = {
      outpoint: { transactionId: sent.id, index },
      scriptPublicKey: script.toJSON(),
      isCoinbase: false,
      amount: BigInt(sent.outputs[index].value)
    };
    f.visibleOutputs.push({ ...exact, amount: exact.amount - 1n });
    assert.equal((await check()).result.status, 'pending');
    assert.equal(f.state.operation(intent.id).phases.submit.status, 'submitted');
    f.visibleOutputs[0] = exact;
    assert.equal((await check()).result.status, 'accepted');
  } finally {
    script.free();
  }
  const accepted = f.state.operation(intent.id).phases.submit;
  assert.equal(accepted.status, 'accepted');
  assert.deepEqual(accepted.txids, [sent.id]);
  f.visibleOutputs.length = 0;
  assert.equal((await check()).result.status, 'accepted');
  assert.equal(f.state.operation(intent.id).phases.submit.acceptedAt, accepted.acceptedAt);
  assert.equal(f.submissions.length, 1);
  assert.equal(f.reviews.length, 1);
});

test('cancelling native review produces no signed submission or journal phase', { skip: !bundledApp }, async t => {
  const f = await fixture(t, { approve: async () => false });
  await f.unlock();
  const intent = await f.prepare();
  await assert.rejects(f.signers.sign({ op: 'send', walletId: f.walletId, operationId: intent.id }), /cancel/i);
  assert.equal(f.reviews.length, 1);
  assert.equal(f.submissions.length, 0);
  assert.deepEqual(f.state.operation(intent.id).phases, {});
  assert.equal(f.state.operation(intent.id).status, 'cancelled');
});

test('locking while native review is pending prevents signing', { skip: !bundledApp }, async t => {
  const ready = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const f = await fixture(t, { approve: async () => { ready.resolve(); return reply.promise; } });
  await f.unlock();
  const intent = await f.prepare();
  const pending = f.signers.sign({ op: 'send', walletId: f.walletId, operationId: intent.id });
  await ready.promise;
  f.signers.lockAll();
  reply.resolve(true);
  await assert.rejects(pending, /locked|session changed/i);
  assert.equal(f.submissions.length, 0);
  assert.deepEqual(f.state.operation(intent.id).phases, {});
  assert.deepEqual(f.signers.enumerate(), []);
});

test('expired signer state is revoked and recovery keeps the original wallet identity', { skip: !bundledApp }, async t => {
  let time = Date.now();
  const f = await fixture(t, { now: () => time });
  await f.unlock({ file: f.recovery });
  assert.deepEqual(f.state.vault(f.walletId), f.identity);
  time += 15 * 60 * 1000 + 1;
  f.signers.expire();
  assert.deepEqual(f.signerStates.at(-1), []);
  assert.equal(f.signers.has(f.walletId), false);
});

test('the ordinary wallet bundle contains public flows and leaves secret inputs to the credential page', { skip: !bundledApp }, async () => {
  const publicHtml = await readFile(join(bundledApp, 'ui/wallet.html'), 'utf8');
  const credentialHtml = await readFile(join(bundledApp, 'ui/credential-window.html'), 'utf8');
  const manifest = JSON.parse(await readFile(join(bundledApp, 'asset-manifest.json'), 'utf8'));
  assert.doesNotMatch(publicHtml, /type="password"|id="createMnemonic"|id="keyfileFile"/);
  assert.match(credentialHtml, /type="password"/);
  assert.match(credentialHtml, /id="createMnemonic"/);
  for (const name of ['creation-ui.mjs', 'signer-core.mjs', 'signer-worker.mjs',
    'credential-window.html', 'credential-window.mjs', 'recovery-import.mjs'])
    assert.equal(manifest.routes['/' + name], undefined);
});
