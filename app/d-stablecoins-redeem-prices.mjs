import { usdTrialPolicy } from './d-stablecoins-feeds.mjs';

export const usdFallbackSource = 'cross-checked-kas-usd';
export const usdFallbackPolicy = 'independent-usd-rates-v1';
// Each route uses its own KAS market and its own conversion market.
export const usdFallbackRoutes = Object.freeze([
  Object.freeze(['Bitget KAS/USDT', 'Bitfinex USDT/USD']),
  Object.freeze(['Gate KAS/USDT', 'Coinbase USDT/USD']),
  Object.freeze(['Bitvavo KAS/EUR', 'Kraken EUR/USD']),
]);
export const usdFallbackMarkets = Object.freeze(usdFallbackRoutes.flat());
const scaledMicros = 10_000_000_000n;

export function freshUsdFallbackRoute(fills, decidedAt, now = decidedAt) {
  const ages = [60_000, 30_000];
  return fills.length === 2 && usdFallbackRoutes.some(route => fills.every((trade, i) =>
    trade.market === route[i] && typeof trade.id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(trade.id) &&
    Number.isSafeInteger(trade.timestamp) && trade.timestamp > 0 && trade.timestamp <= decidedAt &&
    now - trade.timestamp <= ages[i] && typeof trade.priceScaled === 'string' && /^[1-9][0-9]{0,17}$/.test(trade.priceScaled)));
}

export function usdFallbackRate(fills, { policy, decidedAt }, now = decidedAt) {
  if (policy !== usdFallbackPolicy || !Number.isSafeInteger(decidedAt) || now < decidedAt ||
      ![4, 6].includes(fills.length)) throw Error('Two fresh independent USD rates are required.');
  const prices = [];
  let last = -1;
  for (let offset = 0; offset < fills.length; offset += 2) {
    const legs = fills.slice(offset, offset + 2);
    const index = usdFallbackRoutes.findIndex(route => route[0] === legs[0].market);
    if (index <= last || !freshUsdFallbackRoute(legs, decidedAt, now)) throw Error('Two fresh independent USD rates are required.');
    last = index;
    const [base, conversion] = legs.map(leg => BigInt(leg.priceScaled));
    prices.push((base * conversion + scaledMicros / 2n) / scaledMicros);
  }
  const [primary, ...others] = prices;
  for (const independent of others) {
    const gap = primary >= independent ? primary - independent : independent - primary;
    if (primary === 0n || independent === 0n || gap * 10_000n > primary * usdTrialPolicy.agreementBps)
      throw Error('The independent USD fallback rates disagree.');
  }
  return primary;
}
