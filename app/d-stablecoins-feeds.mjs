export const familyFeedSource = 'kraken-family';
export const familyFeedPriceDecimals = 6;
export const familyFeedMinPrice = 1n;
export const familyFeedMaxPrice = 900_000_000n;

export const usdTrialPolicy = Object.freeze({
  id: 'td-kas-usd-last-trade-trial-v1',
  lookbackMs: 300_000,
  movementBps: 200n,
  agreementBps: 75n,
  krakenMaxAgeMs: 120_000,
  corroborationMaxAgeMs: 30_000,
});

const marketScale = 100_000_000n;
const basisPointScale = 10_000n;
const absolute = value => value < 0n ? -value : value;
const positivePrice = value => typeof value === 'string' && /^[1-9][0-9]{0,17}$/.test(value);
const fresh = (trade, now, maxAge) => trade && Number.isSafeInteger(trade.timestamp) &&
  trade.timestamp > 0 && trade.timestamp <= now && now - trade.timestamp <= maxAge && positivePrice(trade.priceScaled);

export function usdTrialNeedsCorroboration(priceScaled, reference) {
  if (reference === null) return true;
  const prior = BigInt(reference.priceScaled);
  return absolute(BigInt(priceScaled) - prior) * basisPointScale >= prior * usdTrialPolicy.movementBps;
}

export function usdTrialPrice(trade, trial, now = trial.decidedAt) {
  if (trial.policy !== usdTrialPolicy.id || !Number.isSafeInteger(trial.decidedAt) || trial.decidedAt > now ||
      !fresh(trade, trial.decidedAt, usdTrialPolicy.krakenMaxAgeMs) ||
      !fresh(trade, now, usdTrialPolicy.krakenMaxAgeMs))
    throw Error('A fresh Kraken KAS/USD trade is required.');
  const { reference, corroboration } = trial;
  if (reference !== null && (!positivePrice(reference?.priceScaled) || !Number.isSafeInteger(reference.signedAt) ||
      reference.signedAt <= 0 || reference.signedAt > trade.timestamp - usdTrialPolicy.lookbackMs))
    throw Error('Invalid five-minute Oracle reference.');

  const price = BigInt(trade.priceScaled);
  if (usdTrialNeedsCorroboration(trade.priceScaled, reference)) {
    const { gate, coinbase } = corroboration ?? {};
    if (![gate, coinbase].every(leg => fresh(leg, trial.decidedAt, usdTrialPolicy.corroborationMaxAgeMs) &&
        fresh(leg, now, usdTrialPolicy.corroborationMaxAgeMs)))
      throw Error('Gate and Coinbase must both supply a trade at most 30 seconds old.');
    const independent = BigInt(gate.priceScaled) * BigInt(coinbase.priceScaled);
    const kraken = price * marketScale;
    if (absolute(independent - kraken) * basisPointScale > kraken * usdTrialPolicy.agreementBps)
      throw Error('The Gate/Coinbase price is outside 0.75% of Kraken.');
  } else if (corroboration !== null) {
    throw Error('Unexpected Oracle corroboration evidence.');
  }
  return price * 10n ** BigInt(familyFeedPriceDecimals) / marketScale;
}

export const krakenMarkets = Object.freeze({
  KASUSD: { pair: 'KAS/USD', resultKey: 'KASUSD' },
  KASEUR: { pair: 'KAS/EUR', resultKey: 'KASEUR' },
  EURUSD: { pair: 'EUR/USD', resultKey: 'ZEURZUSD' },
  GBPUSD: { pair: 'GBP/USD', resultKey: 'ZGBPZUSD' },
  AUDUSD: { pair: 'AUD/USD', resultKey: 'AUDUSD' },
  USDCAD: { pair: 'USD/CAD', resultKey: 'ZUSDZCAD' },
  USDJPY: { pair: 'USD/JPY', resultKey: 'ZUSDZJPY' },
  XBTUSD: { pair: 'BTC/USD', resultKey: 'XXBTZUSD' },
});

export const familyFeeds = Object.freeze([
  { id: 'USD', code: 1, unit: 'USD', label: 'US dollar', markets: ['KASUSD'], operation: 'direct' },
  { id: 'EUR', code: 2, unit: 'EUR', label: 'Euro', markets: ['KASEUR'], operation: 'direct' },
  { id: 'GBP', code: 3, unit: 'GBP', label: 'British pound', markets: ['KASUSD', 'GBPUSD'], operation: 'divide' },
  { id: 'AUD', code: 4, unit: 'AUD', label: 'Australian dollar', markets: ['KASUSD', 'AUDUSD'], operation: 'divide' },
  { id: 'CAD', code: 5, unit: 'CAD', label: 'Canadian dollar', markets: ['KASUSD', 'USDCAD'], operation: 'multiply' },
  { id: 'JPY', code: 6, unit: 'JPY', label: 'Japanese yen', markets: ['KASUSD', 'USDJPY'], operation: 'multiply' },
  { id: 'SAT', code: 7, unit: 'sats', label: 'Satoshi', markets: ['KASUSD', 'XBTUSD'], operation: 'sats' },
]);

export function familyFeed(id) {
  const feed = familyFeeds.find(item => item.id === id);
  if (!feed) throw Error('Choose a supported Kraken price feed.');
  return feed;
}

export function familyFeedMarkets(id) {
  return familyFeed(id).markets.map(market => krakenMarkets[market].pair).join(' and ');
}

export function familyOracleMarkets(id) {
  const { markets } = familyFeed(id);
  return id === 'EUR' ? ['KASUSD', 'EURUSD'] : markets;
}

export function familyOracleMarketNames(id) {
  return familyOracleMarkets(id).map(market => krakenMarkets[market].pair).join(' and ');
}

// The KAS/USD leg always uses the existing USD movement and freshness policy.
const fiatConversionMaxAgeMs = 600_000;
export function familyOracleRate(id, fills, trial, now = trial.decidedAt) {
  const markets = familyOracleMarkets(id);
  if (!Array.isArray(fills) || fills.length !== markets.length ||
      fills.some((fill, index) => fill?.market !== markets[index]))
    throw Error('Oracle trades do not match the family’s reference unit.');
  const [kas, conversion] = fills;
  const usd = usdTrialPrice(kas, trial, now);
  if (id === 'USD') return usd;
  const maxAge = id === 'SAT' ? usdTrialPolicy.krakenMaxAgeMs : fiatConversionMaxAgeMs;
  if (!fresh(conversion, trial.decidedAt, maxAge) || !fresh(conversion, now, maxAge))
    throw Error('A fresh Kraken ' + krakenMarkets[conversion.market].pair + ' conversion trade is required.');
  const operation = id === 'EUR' ? 'divide' : familyFeed(id).operation;
  return rateInFamilyUnits(operation, BigInt(kas.priceScaled), BigInt(conversion.priceScaled));
}

/** Median of the last five executed trades for each market. Round once into the family's quote units. */
export function familyFeedRate(id, trades) {
  const { markets, operation } = familyFeed(id);
  if (!Array.isArray(trades) || trades.length !== markets.length * 5)
    throw Error('Expected five trades for each Kraken market.');
  const rates = markets.map((market, index) => {
    const leg = trades.slice(index * 5, index * 5 + 5);
    if (leg.some(row => row?.market !== market || typeof row.priceScaled !== 'string' ||
        !/^[1-9][0-9]{0,17}$/.test(row.priceScaled)))
      throw Error('Kraken trades do not match the committed price feed.');
    const sorted = leg.map(row => BigInt(row.priceScaled)).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    return sorted[2];
  });
  const [kas, conversion] = rates;
  return rateInFamilyUnits(operation, kas, conversion);
}

export function rateInFamilyUnits(operation, kas, conversion) {
  const decimals = 10n ** BigInt(familyFeedPriceDecimals);
  if (operation === 'direct') return kas * decimals / marketScale;
  if (operation === 'divide') return kas * decimals / conversion;
  if (operation === 'multiply') return kas * conversion * decimals / (marketScale * marketScale);
  return kas * marketScale * decimals / conversion;
}
