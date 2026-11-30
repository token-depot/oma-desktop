import { chooseTransactionSpeed } from './transaction-speed.mjs';
import { readDStablecoinIndexedSpend, readDStablecoinUtxos } from './d-stablecoins-evidence.mjs';
import { readLiveDK1LockPair, readLiveDStablecoinOpenOffer } from './d-stablecoins-open-offer.mjs';
import { buildDStablecoinSwapRequest, dStablecoinSwapFamily, dStablecoinSwapSymbol } from './d-stablecoins-request.mjs';
import { lockingScript, makeHolder, networkId, number, precisionCommitment, program, require } from './d-stablecoins-program.mjs';

async function swapFeeRate(rpc) {
  const [info, fee] = await Promise.all([rpc.getServerInfo(), rpc.getFeeEstimate()]);
  require(info.networkId === networkId && info.isSynced === true && info.hasUtxoIndex === true,
    'Use a synced Testnet-10 node with a UTXO index.');
  const rate = fee?.estimate?.normalBuckets?.[0]?.feerate;
  require(typeof rate === 'number' && Number.isFinite(rate) && rate > 0, 'Testnet-10 fee estimate unavailable.');
  return String(Math.ceil(Math.max(rate, 100)));
}

async function ordinaryFunding(k, rpc, identity) {
  const scriptKey = k.payToAddressScript(identity.address);
  let script;
  try {
    const { version, script: body } = scriptKey.toJSON();
    script = version.toString(16).padStart(4, '0') + body;
  } finally { scriptKey.free(); }
  const points = await readDStablecoinUtxos(k, rpc, [script]);
  const eligible = points.filter(({ utxo }) =>
    utxo.covenantId === null && !utxo.isCoinbase && utxo.scriptPublicKey === script);
  eligible.sort((a, b) => BigInt(a.utxo.amount) === BigInt(b.utxo.amount) ? 0 :
    BigInt(a.utxo.amount) > BigInt(b.utxo.amount) ? -1 : 1);
  require(eligible.length > 0, 'Use a confirmed ordinary KAS output for the swap payment and fees.');
  return eligible[0];
}

function priceSompi(price) {
  require(typeof price === 'string' && /^\d{1,12}(?:\.\d{1,8})?$/.test(price), 'Enter a positive KAS price with at most eight decimal places.');
  const [whole, fraction = ''] = price.split('.');
  const priceRaw = BigInt(whole) * 100_000_000n + BigInt(fraction.padEnd(8, '0'));
  require(priceRaw > 0n, 'Enter a positive KAS price.');
  return String(priceRaw);
}

export async function prepareDK1MakerLock({ k, rpc, identity, holder, amountRaw, price, ttl, chooseFee, now = Date.now }) {
  const family = dStablecoinSwapFamily(holder?.point?.utxo.covenantId);
  require(identity.network === 'testnet' && family, 'Select a confirmed DK1 or DKD1 holding on Testnet-10.');
  require(Number.isSafeInteger(ttl) && (ttl === 0 || ttl >= 60 && ttl <= 604_800), 'Choose a valid listing duration.');
  const amount = number(amountRaw);
  require(amount > 0n && amount <= number(holder.state.amount), 'Enter an amount within one confirmed token output.');
  const sale = { familyId: family.familyId,
    commitment: precisionCommitment(family.decimals, family.familyVersion, family.feed),
    amountRaw: String(amount), makerAddress: identity.address, kasPriceSompi: priceSompi(price), authorityCarrierSompi: '200000000' };
  const [funding, feeRate] = await Promise.all([ordinaryFunding(k, rpc, identity), swapFeeRate(rpc)]);
  const createdAt = now();
  const build = rate => buildDStablecoinSwapRequest(k, identity, 'swap-lock', {
    plan: { sale, feeRate: rate, holder, funding }, listingExpiresAt: ttl ? createdAt + ttl * 1_000 : 0,
  }, createdAt);
  const standard = await build(feeRate);
  return chooseTransactionSpeed({ k, rpc, standard, buildPriority: build, chooseFee, now });
}

export async function prepareDK1OpenSpend({ k, rpc, identity, offer, refund = false,
  publishedAt, chooseFee, now = Date.now, fetchImpl = globalThis.fetch }) {
  require(identity.network === 'testnet', 'Select the Testnet-10 wallet for this D-Stablecoin swap.');
  const fee = swapFeeRate(rpc);
  const [live, feeRate] = await Promise.all([
    readLiveDStablecoinOpenOffer(k, rpc, offer, { fetchImpl, allowExpired: refund, allowLegacyRefund: refund, now: now(), publishedAt }), fee,
  ]);
  const { sale, locked, authority } = live;
  const ownsListing = identity.address === sale.makerAddress;
  const symbol = dStablecoinSwapSymbol(sale.familyId);
  require(refund ? ownsListing : !ownsListing, refund ? 'Select the maker wallet to refund ' + symbol + '.' :
    'Select a different wallet to buy this ' + symbol + ' offer.');
  const plan = { sale, feeRate, locked, authority };
  if (refund) return buildDStablecoinSwapRequest(k, identity, 'swap-refund', { plan }, now());

  const funding = await ordinaryFunding(k, rpc, identity);
  const createdAt = now();
  const build = rate => buildDStablecoinSwapRequest(k, identity, 'swap-buy', {
    plan: { ...plan, feeRate: rate, buyerAddress: identity.address, funding }, listingExpiresAt: live.expiresAt,
  }, createdAt);
  const standard = await build(feeRate);
  return chooseTransactionSpeed({ k, rpc, standard, buildPriority: build, chooseFee, now });
}

/** The preceding accepted lock can provide change before the holdings index refreshes. */
export async function readDK1LockChange(k, rpc, request) {
  const { plan } = request.terms;
  const amount = number(plan.holder.state.amount) - number(plan.sale.amountRaw);
  if (amount <= 0n) return null;
  const transaction = JSON.parse(request.transactions[0]);
  const change = transaction.outputs[2];
  const state = makeHolder(plan.holder.state.owner, amount, plan.sale.commitment);
  const script = lockingScript(k, program('KCC20', state));
  require(change?.scriptPublicKey === script && change.covenant?.covenantId === plan.sale.familyId,
    'The preceding swap lock has different change.');
  const outputs = await readDStablecoinUtxos(k, rpc, [script]);
  const point = outputs.find(coin => coin.transactionId === transaction.id && coin.index === 2 &&
    coin.utxo.scriptPublicKey === script && coin.utxo.amount === change.value && !coin.utxo.isCoinbase &&
    coin.utxo.covenantId === plan.sale.familyId);
  return point ? { point, role: 'KCC20', state } : null;
}

/** A network timeout or missing index entry keeps the signed operation reserved. */
export async function hasAcceptedDK1SwapConflict(k, rpc, request, fetchImpl) {
  const tx = JSON.parse(request.transactions[0]);
  const info = await rpc.getServerInfo();
  require(info.networkId === networkId && info.isSynced === true && info.hasUtxoIndex === true);
  const live = await readDStablecoinUtxos(k, rpc, tx.inputs.map(({ utxo }) => utxo.scriptPublicKey));
  for (const input of tx.inputs) {
    if (live.some(point => point.transactionId === input.transactionId && point.index === input.index)) continue;
    const receipt = await readDStablecoinIndexedSpend(k, rpc, { transactionId: input.transactionId, index: input.index,
      scriptPublicKey: input.utxo.scriptPublicKey }, fetchImpl);
    if (receipt && receipt.transaction.id !== tx.id) return true;
  }
  return false;
}

export async function checkDK1Lock(k, rpc, request, fetchImpl) {
  const transaction = JSON.parse(request.transactions[0]);
  const { id, outputs } = transaction;
  const info = await rpc.getServerInfo();
  require(info.networkId === networkId && info.isSynced === true && info.hasUtxoIndex === true,
    'Use a synced Testnet-10 node with a UTXO index.');
  if (await readLiveDK1LockPair(k, rpc, transaction)) return { status: 'live' };
  const receipt = await readDStablecoinIndexedSpend(k, rpc, { transactionId: id, index: 0,
    scriptPublicKey: outputs[0].scriptPublicKey }, fetchImpl);
  const spend = receipt?.transaction;
  if (!spend?.inputs.some(input => input.transactionId === id && input.index === 1) ||
      ![2, 4].includes(spend.outputs.length)) return { status: 'checking' };
  return { status: spend.outputs.length === 2 ? 'refunded' : 'filled', transactionId: spend.id };
}
