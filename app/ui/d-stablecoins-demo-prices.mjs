import { familyFeed, familyFeedMaxPrice, familyFeedMinPrice, rateInFamilyUnits } from './d-stablecoins-feeds.mjs';

export const krakenDemoSource = 'kraken-testnet-demo';
export const krakenDemoQuoteMs = 90_000;

export function krakenDemoRate(feed, prices) {
  const { markets, operation } = familyFeed(feed);
  if (!Array.isArray(prices) || prices.length !== markets.length ||
      prices.some(price => typeof price !== 'string' || !/^[1-9][0-9]{0,17}$/.test(price)))
    throw Error('Kraken did not return a valid price for every market.');
  const rate = rateInFamilyUnits(operation, ...prices.map(BigInt));
  if (rate < familyFeedMinPrice || rate > familyFeedMaxPrice)
    throw Error('The Kraken demo rate is outside the covenant price limits.');
  return rate;
}

export function inspectKrakenDemoQuote(quote, feed) {
  if (!quote || Object.getPrototypeOf(quote) !== Object.prototype ||
      Object.keys(quote).sort().join(',') !== 'checkedAt,feed,priceScaled,prices,schema,source' ||
      quote.source !== krakenDemoSource || quote.schema !== 5 || quote.feed !== feed ||
      !Number.isSafeInteger(quote.checkedAt) || quote.checkedAt <= 0)
    throw Error('The unverified Kraken quote does not match this Testnet-10 demo family.');
  const price = krakenDemoRate(feed, quote.prices);
  if (quote.priceScaled !== String(price)) throw Error('The demo quote differs from its Kraken conversion rates.');
  const payload = new Uint8Array(8);
  new DataView(payload.buffer).setBigInt64(0, price, true);
  return { price, payload: Array.from(payload, byte => byte.toString(16).padStart(2, '0')).join('') };
}
