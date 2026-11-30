import {
  familyFeed, familyFeedMaxPrice, familyFeedMinPrice, familyFeedPriceDecimals, familyFeedSource, usdTrialPolicy,
} from './d-stablecoins-feeds.mjs';

const endpoint = 'https://token-depot.com/api/d-stablecoins/oracle/testnet-10/preview/';
const unavailable = 'Token Depot price preview unavailable. Enter the KAS ask manually.';

export async function readDStablecoinPricePreview(feed, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  familyFeed(feed);
  const response = await fetchImpl(endpoint + feed + (feed === 'USD' ? '?purpose=swap' : ''), {
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw Error(unavailable);
  const text = await response.text();
  if (text.length > 4096) throw Error(unavailable);
  const value = JSON.parse(text);
  if (!value || Object.keys(value).sort().join(',') !==
      'feed,network,observedAt,priceDecimals,priceScaled,pricedAt,source,validUntil,version' ||
      value.version !== 1 || value.network !== 'testnet-10' ||
      (value.source !== familyFeedSource && (feed !== 'USD' || value.source !== 'Kraken order book')) ||
      value.feed !== feed || value.priceDecimals !== familyFeedPriceDecimals ||
      typeof value.priceScaled !== 'string' || !/^[1-9][0-9]{0,8}$/.test(value.priceScaled)) throw Error(unavailable);
  const { priceScaled, observedAt, pricedAt, validUntil } = value;
  const price = BigInt(priceScaled);
  const current = now();
  if (price < familyFeedMinPrice || price > familyFeedMaxPrice ||
      ![observedAt, pricedAt, validUntil].every(Number.isSafeInteger) ||
      observedAt <= 0 || observedAt > pricedAt || pricedAt > current + 5_000 ||
      current - observedAt > usdTrialPolicy.krakenMaxAgeMs ||
      (value.source === 'Kraken order book' && observedAt !== pricedAt) ||
      validUntil <= current || validUntil <= pricedAt || validUntil > pricedAt + 30_000) throw Error(unavailable);
  return value;
}
