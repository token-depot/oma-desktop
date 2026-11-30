import { readDStablecoinFamily, readDStablecoinUtxos } from './d-stablecoins-evidence.mjs';
import { exact, formatDStablecoinRaw, networkId, require } from './d-stablecoins-program.mjs';
import { dStablecoinSwapFamily, dStablecoinSwapSymbol, verifyDStablecoinResult } from './d-stablecoins-request.mjs';
import { digest } from './transaction-review.mjs';

export const DK1_OPEN_MODE = 'd_stablecoin_open_v1';
export const dk1OfferId = /^[a-f0-9]{24}$/;

async function signedLock(k, request, result, now) {
  require(request?.stage === 'swap-lock', 'Use a signed D-Stablecoin Open Swap lock.');
  await verifyDStablecoinResult(k, request, result, { now });
  const transaction = JSON.parse(result.transactions[0]);
  const offerId = (await digest(DK1_OPEN_MODE + '\n' + transaction.id)).slice(0, 24);
  return { transaction, offerId, sale: request.terms.plan.sale, expiresAt: request.terms.listingExpiresAt };
}

/** The native approval attestation binds the sale, listing lifetime, and signed lock. */
export async function makeDStablecoinOpenOffer(k, request, result, { now = Date.now() } = {}) {
  const { offerId } = await signedLock(k, request, result, now);
  return { mode: DK1_OPEN_MODE, version: 1, offerId, request, result };
}

export function dk1ListingDuration(request) {
  const end = request.terms.listingExpiresAt;
  const duration = end ? end - request.createdAt : 0;
  require(Number.isSafeInteger(duration) && duration >= 0 && duration <= 604_800_000, 'Invalid D-Stablecoin listing lifetime.');
  return duration;
}

export async function inspectDStablecoinOpenOffer(k, offer, { now = Date.now(), allowExpired = false,
  publishedAt } = {}) {
  exact(offer, ['mode', 'version', 'offerId', 'request', 'result']);
  require(offer.mode === DK1_OPEN_MODE && offer.version === 1 && dk1OfferId.test(offer.offerId), 'Invalid D-Stablecoin offer.');
  const lock = await signedLock(k, offer.request, offer.result, now);
  require(lock.offerId === offer.offerId, 'The offer ID differs from the signed D-Stablecoin lock.');
  if (publishedAt !== undefined) {
    require(Number.isSafeInteger(publishedAt) && publishedAt >= offer.request.createdAt && publishedAt <= now,
      'Invalid D-Stablecoin publication time.');
    const duration = dk1ListingDuration(offer.request);
    lock.expiresAt = duration ? publishedAt + duration : 0;
  }
  require(allowExpired || !lock.expiresAt || lock.expiresAt > now, 'This D-Stablecoin listing has expired.');
  return lock;
}

/** Match the exact outputs of the reviewed lock against the synced node. */
export async function readLiveDK1LockPair(k, rpc, transaction) {
  const outputs = transaction.outputs.slice(0, 2);
  require(outputs.length === 2, 'Invalid D-Stablecoin lock outputs.');
  const entries = await readDStablecoinUtxos(k, rpc, outputs.map(out => out.scriptPublicKey));
  const points = outputs.map((out, index) => entries.find(point => point.transactionId === transaction.id &&
    point.index === index && point.utxo.amount === out.value && point.utxo.scriptPublicKey === out.scriptPublicKey &&
    point.utxo.covenantId === (out.covenant?.covenantId ?? null) && point.utxo.isCoinbase === false));
  return points.every(Boolean) ? points : null;
}

export async function readLiveDStablecoinOpenOffer(k, rpc, offer, options = {}) {
  const lock = await inspectDStablecoinOpenOffer(k, offer, options);
  const descriptor = dStablecoinSwapFamily(lock.sale.familyId, options);
  require(descriptor, 'The offer belongs to an unavailable D-Stablecoin family.');
  const info = await rpc.getServerInfo();
  require(info.networkId === networkId && info.isSynced && info.hasUtxoIndex, 'Use a synced Testnet-10 node with a UTXO index.');
  // Use a caller's short-lived promise when checking several offers in one board.
  const family = await (options.readFamily?.(descriptor) ?? options.family ?? readDStablecoinFamily(k, rpc, descriptor));
  require(family?.familyId === descriptor.familyId && family.metadata?.symbol === dStablecoinSwapSymbol(descriptor.familyId) &&
    family.metadata?.decimals === descriptor.decimals, 'The public D-Stablecoin deployment could not be verified.');
  // A live pair proves acceptance without replaying historical transaction data.
  const points = await readLiveDK1LockPair(k, rpc, lock.transaction);
  require(points, 'The D-Stablecoin lock outputs are still pending or have been spent.');
  require(options.allowExpired || !lock.expiresAt || lock.expiresAt > (options.now ?? Date.now()), 'This D-Stablecoin listing has expired.');
  return { ...lock, locked: points[0], authority: points[1] };
}

export function dStablecoinOpenOfferSummary({ offerId, sale, expiresAt, transaction }) {
  const descriptor = dStablecoinSwapFamily(sale.familyId, { allowLegacyRefund: true });
  require(descriptor, 'Unknown D-Stablecoin swap family.');
  return { offerId, familyId: sale.familyId, transactionId: transaction.id, maker: sale.makerAddress,
    sellSymbol: dStablecoinSwapSymbol(sale.familyId), sellDecimals: descriptor.decimals,
    amount: formatDStablecoinRaw(sale.amountRaw, descriptor.decimals),
    ask: formatDStablecoinRaw(sale.kasPriceSompi, 8), expiresAt };
}
