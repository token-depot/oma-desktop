import { actors, hashModule, artifactSha256, precisionActors, precisionArtifactSha256 } from './d-stablecoins-review-artifacts.mjs';
import { fallbackActors, fallbackArtifactSha256, fallbackSigner } from './d-stablecoins-fallback-artifact.mjs';
import { krakenActors, krakenArtifactSha256 } from './d-stablecoins-kraken-artifact.mjs';
import { feedActors, feedArtifactSha256 } from './d-stablecoins-feed-artifact.mjs';
import { expansionArtifact } from './d-stablecoins-expansion-artifact.mjs';
import { demoArtifact } from './d-stablecoins-demo-artifact.mjs';
import { redeemArtifact } from './d-stablecoins-redeem-artifact.mjs';
import { usdFallbackMarkets, usdFallbackRate, usdFallbackSource } from './d-stablecoins-redeem-prices.mjs';
import {
  familyFeed, familyFeeds, familyFeedMaxPrice, familyFeedMinPrice, familyFeedPriceDecimals, familyFeedRate, familyFeedSource,
  familyOracleMarkets, familyOracleRate,
} from './d-stablecoins-feeds.mjs';

export { artifactSha256, precisionArtifactSha256, fallbackArtifactSha256, krakenArtifactSha256, feedArtifactSha256, fallbackSigner };
export const networkId = 'testnet-10';
export const carrier = 500_000_000n;
export const maxSupply = 1_000_000n;
export const extension = '2e'.repeat(32);
export const legacyDecimals = 2;
export const defaultDecimals = 3;
export const maxDecimals = 6;
const precisionDomain = '424f389a9bd17879d8c03c0858c52670955bcb05e33ad241c083bc4eef439e';
const fallbackDomain = 'f42fb192217561ca74fd4f179d5f015aed7ef61061380c2cec774333721363';
const krakenDomain = '9c530bb4c8bb57980bc852b5c615c62fd83f713fed827e9561dc8471618b0d';
const familyFeedDomain = 'ac53c46b172b260f4a02b69f3407602b8f6068bfcca7b02146183c25f987';
const redeemFamilyDomain = 'b3aac677b44034efd19db23a41d03b58f9c04c713fbfd80c617e8ba5ebe3';
const redeemQuoteDomain = '6c60e73b06908ddecb591d2bec449500a47f7451c8347f18f00da8feb4ec4d1c';
export const redeemFamilyVersion = 6;
export const demoFamilyVersion = 7;
export const expansionFamilyVersion = 8;
export const isKrakenDemoFamily = version => version === demoFamilyVersion || version === expansionFamilyVersion;
export const supportsCombinedRedemption = version => version === redeemFamilyVersion || isKrakenDemoFamily(version);
export const mainnetFallbackSource = 'mainnet-kaspool';
export const krakenQuoteSource = 'kraken-kas-usd';
const precisionDomains = [precisionDomain, fallbackDomain, krakenDomain];
const markets = {
  [mainnetFallbackSource]: { pair: 'KAS/kUSDT', label: 'Mainnet KasPool',
    domain: '1c6f6bca09286c81fc5a0b3f7d71d76abb3ba801c578b908f542f0c6fb4306d6',
    message: 'Token Depot Testnet-10 KasPool fallback v1' },
  [krakenQuoteSource]: { pair: 'KAS/USD', label: 'Kraken KAS/USD',
    domain: 'b9d30349b042371a99124261b9db25ac1e835557dba6bea5973d26aadc9acfd0',
    message: 'Token Depot Testnet-10 Kraken KAS/USD quote v1' },
  [familyFeedSource]: { label: 'Kraken family feed',
    domain: '3720c6f10960facaba7ec5195f31fe334b7ff6eed329b830d4371cf9c18b4e59',
    message: 'Token Depot Testnet-10 Kraken family quote v1' },
  [usdFallbackSource]: { label: 'cross-checked USD fallback', pair: 'KAS/USD',
    message: 'OMA Testnet-10 cross-checked USD fallback quote v1' },
};
export const zeroHash = '00'.repeat(32);
export const zeroSignature = '00'.repeat(64) + '01';
export const hashPattern = /^[0-9a-f]{64}$/;
const poolId = '99445008e36139d0a57040f562414e298a3022fb739c0e9374b1dbb9f4c42171';
const quoteId = 'a1d9fd1347128011ad0036b077949d63274d5d3b8ac8351776c30c945ef2c2fb';
const laneIds = [
  '9b9036639356542d7a8275d8d86d5a21b026a8d38255b57ffac2a7a5ddde9e03',
  '8aa78027db66a16cb69692ee0af5cb76738ef80ad14c9d13920d7fa3cc40b9e4',
];
const fields = {
  Family: [['max_supply', 8], ['remaining', 8], ['extension_commitment', 32]],
  Vault: [['vault_id', 32], ['issuer', 32], ['debt', 8], ['margin', 8], ['extension_commitment', 32]],
  KCC20: [['amount', 8], ['owner', 32], ['owner_scheme', 1], ['borrow_scheme', 1], ['borrow_guard', 32], ['extension_commitment', 32]],
};
const text = new TextEncoder();
let loadedHash;

export function require(condition, message = 'Invalid D-Stablecoin transaction.') {
  if (!condition) throw Error(message);
}

export function precisionCommitment(decimals, version = 2, feed) {
  require(Number.isInteger(decimals) && decimals >= 0 && decimals <= maxDecimals,
    'Decimals must be a whole number from 0 to 6.');
  const domain = version === redeemFamilyVersion ? (feed === 'USD' && redeemArtifact && redeemFamilyDomain + '01')
    : isKrakenDemoFamily(version) ? (version === demoFamilyVersion ? demoArtifact : expansionArtifact).domain + familyFeed(feed).code.toString(16).padStart(2, '0')
      : version === 5 ? familyFeedDomain + familyFeed(feed).code.toString(16).padStart(2, '0')
      : precisionDomains[version - 2];
  require(Number.isInteger(version) && domain, 'Unknown D-Stablecoin family version.');
  return domain + decimals.toString(16).padStart(2, '0');
}

export function familyParameters(commitment = extension) {
  const legacy = commitment === extension;
  require(typeof commitment === 'string');
  const redeem = commitment.startsWith(redeemFamilyDomain);
  const demo = commitment.startsWith(demoArtifact.domain);
  const expansion = commitment.startsWith(expansionArtifact.domain);
  const priced = redeem || demo || expansion || commitment.startsWith(familyFeedDomain);
  const version = legacy ? 1 : redeem ? redeemFamilyVersion : expansion ? expansionFamilyVersion : demo ? demoFamilyVersion : priced ? 5 : precisionDomains.indexOf(commitment.slice(0, 62)) + 2;
  if (!legacy) {
    require(version >= 2 && commitment.length === 64 &&
      /^0[0-6]$/.test(commitment.slice(62)), 'Unknown D-Stablecoin precision commitment.');
  }
  const decimals = legacy ? legacyDecimals : Number(commitment.slice(62));
  const feed = priced ? familyFeeds.find(item => item.code.toString(16).padStart(2, '0') === commitment.slice(60, 62)) : null;
  require(!priced || feed, 'Unknown D-Stablecoin price feed commitment.');
  require(!redeem || redeemArtifact && feed.id === 'USD', 'The Testnet-10 Redeem policy is not available.');
  const scale = 10n ** BigInt(decimals);
  const priceDecimals = priced ? familyFeedPriceDecimals : 8;
  return { decimals, scale, unitMicros: 1_000_000n / scale, maxSupplyRaw: 10_000n * scale,
    version, commitment, feed: feed?.id, priceDecimals, priceDenominator: 10n ** BigInt(priceDecimals + 2),
    artifactSha256: [artifactSha256, precisionArtifactSha256, fallbackArtifactSha256, krakenArtifactSha256,
      feedArtifactSha256, redeemArtifact?.sha256, demoArtifact.sha256, expansionArtifact.sha256][version - 1] };
}

export function formatDStablecoinRaw(value, decimals) {
  const digits = String(value).padStart(decimals + 1, '0');
  return decimals === 0 ? digits : digits.slice(0, -decimals) + '.' + digits.slice(-decimals);
}

function templates(commitment) {
  return [actors, precisionActors, fallbackActors, krakenActors, feedActors,
    redeemArtifact?.actors, demoArtifact.actors, expansionArtifact.actors][familyParameters(commitment).version - 1];
}

export function exact(value, names) {
  require(value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).sort().join(',') === [...names].sort().join(','));
}

export function number(value) {
  require(typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value));
  const n = BigInt(value);
  require(n <= 0x7fff_ffff_ffff_ffffn);
  return n;
}

export function bytes(value, length) {
  require(typeof value === 'string' && /^(?:[0-9a-f]{2})*$/.test(value) &&
    (length === undefined || value.length === length * 2));
  return Uint8Array.from(value.match(/../g) ?? [], octet => Number.parseInt(octet, 16));
}

export function hex(value) {
  return Array.from(value, octet => octet.toString(16).padStart(2, '0')).join('');
}

function concat(...values) {
  const result = new Uint8Array(values.reduce((n, value) => n + value.length, 0));
  let offset = 0;
  for (const value of values) {
    result.set(value, offset);
    offset += value.length;
  }
  return result;
}

function readUInt(bytes, start, length) {
  require(start + length <= bytes.length, 'A covenant field was truncated.');
  let n = 0n;
  for (let i = length - 1; i >= 0; i--) n = (n << 8n) + BigInt(bytes[start + i]);
  return n;
}

function int64(value) {
  const data = new Uint8Array(8);
  new DataView(data.buffer).setBigUint64(0, number(value), true);
  return data;
}

function fieldBytes(value, size) {
  if (size === 8) return int64(value);
  if (size === 1) {
    require(Number.isInteger(value) && value >= 0 && value <= 255);
    return Uint8Array.of(value);
  }
  return bytes(value, size);
}

export function makeHolder(owner, amount, commitment = extension) {
  return { amount: String(amount), owner, owner_scheme: 0, borrow_scheme: 0,
    borrow_guard: zeroHash, extension_commitment: commitment };
}

export function holderColumns(state, ...additional) {
  const holders = state ? [state, ...additional] : [];
  return fields.KCC20.map(([name, size]) => concat(...holders.map(holder => fieldBytes(holder[name], size))));
}

export function program(role, state) {
  require(!!fields[role]);
  exact(state, fields[role].map(([name]) => name));
  const compiled = templates(state.extension_commitment);
  const template = compiled[role];
  const verifiesFamily = role !== 'KCC20' && familyParameters(state.extension_commitment).version === expansionFamilyVersion;
  const values = [...(verifiesFamily ? [bytes(compiled.Family.templateHash, 32)] : []),
    bytes(compiled.KCC20.templateHash, 32), bytes(compiled.Vault.templateHash, 32),
    ...fields[role].map(([name, size]) => fieldBytes(state[name], size))];
  const encoded = concat(...values.map(value => concat(Uint8Array.of(value.length), value)));
  require(encoded.length === template.length);
  return template.prefix + hex(encoded) + template.suffix;
}

export function lockingScript(k, script) {
  const builder = k.ScriptBuilder.fromScript(script, { flags: { covenantsEnabled: true } });
  let lock;
  try {
    lock = builder.createPayToScriptHashScript();
    const { version, script: data } = lock.toJSON();
    require(version === 0);
    return '0000' + data;
  } finally {
    lock?.free();
    builder.free();
  }
}

export function decodePushes(script) {
  const data = bytes(script);
  const result = [];
  for (let offset = 0; offset < data.length;) {
    const op = data[offset++];
    if (op >= 0x51 && op <= 0x60) {
      result.push(Uint8Array.of(op - 0x50));
      continue;
    }
    let size = op;
    if (op >= 0x4c && op <= 0x4e) {
      const width = 1 << (op - 0x4c);
      size = Number(readUInt(data, offset, width));
      offset += width;
    } else require(op <= 0x4b);
    require(offset + size <= data.length);
    result.push(data.subarray(offset, offset + size));
    offset += size;
  }
  return result;
}

export function spendEntry(role, state, witness) {
  const parts = decodePushes(witness);
  require(hex(parts.pop() ?? []) === program(role, state), 'The spend used a different covenant preimage.');
  const tag = hex(parts.pop() ?? []);
  const entries = templates(state.extension_commitment)[role].entries;
  const entry = Object.keys(entries).find(name => entries[name] === tag);
  require(entry, 'Unknown D-Stablecoin covenant entry.');
  return { entry, args: parts };
}

export function decodeHolderColumns(args, count) {
  require(Number.isInteger(count) && count > 0 && count <= 8);
  return Array.from({ length: count }, (_, i) => Object.fromEntries(fields.KCC20.map(([name, size], j) => {
    require(args[j]?.length === size * count, 'Malformed holder continuation.');
    const value = args[j].subarray(i * size, (i + 1) * size);
    return [name, size === 8 ? String(readUInt(value, 0, size)) : size === 1 ? value[0] : hex(value)];
  })));
}

export function positiveInt(value) {
  require(value && value.length <= 8 && value.length > 0 && (value.at(-1) & 0x80) === 0);
  const n = readUInt(value, 0, value.length);
  require(n > 0n);
  return n;
}

export async function createHash() {
  loadedHash ??= WebAssembly.instantiate(Uint8Array.from(atob(hashModule), char => char.charCodeAt(0)));
  const { memory, input_pointer, output_pointer, key_pointer, hash } = (await loadedHash).instance.exports;
  return (value, name = null) => {
    require(value.length <= 16_384);
    const buffer = new Uint8Array(memory.buffer);
    buffer.set(value, input_pointer());
    if (name !== null) {
      const key = text.encode(name);
      require(key.length <= 32);
      buffer.fill(0, key_pointer(), key_pointer() + 32);
      buffer.set(key, key_pointer());
    }
    require(hash(value.length, Number(name !== null)) === 1);
    return buffer.slice(output_pointer(), output_pointer() + 32);
  };
}

function proofFrame(hash, wire, lane) {
  require(wire.length >= 137 && wire[136] <= 32 && wire.length === 137 + wire[136] * 32);
  const key = bytes(lane, 32);
  const leaf = hash(wire.subarray(0, 40), 'SeqCommitActiveLeaf');
  let node = hash(concat(key, leaf), 'SeqCommitActiveCollapsedNode');
  for (let depth = wire[136] - 1; depth >= 0; depth--) {
    const sibling = wire.subarray(137 + depth * 32, 169 + depth * 32);
    const right = key[depth >> 3] & (0x80 >> (depth % 8));
    node = hash(right ? concat(sibling, node) : concat(node, sibling), 'SeqCommitActiveNode');
  }
  const branch = (left, right) => hash(concat(left, right), 'SeqCommitmentMerkleBranchHash');
  const activity = hash(concat(wire.subarray(72, 104), node), 'SeqCommitActivityRoot');
  return {
    commitment: hex(branch(wire.subarray(40, 72), branch(activity, wire.subarray(104, 136)))),
    score: readUInt(wire, 32, 8),
  };
}

function readMarketFrames(k, hash, witness) {
  const raw = bytes(witness.window);
  require(raw.length <= 14_000);
  const frames = [];
  for (let start = 0; start < raw.length;) {
    require(frames.length < 6);
    const size = Number(readUInt(raw, start, 2));
    require(size > 176 && size <= 2048 && start + 179 + size <= raw.length);
    const state = raw.subarray(start + 34, start + 179);
    const body = raw.subarray(start + 179, start + 179 + size);
    const id = hex(hash(concat(raw.subarray(start + 2, start + 34), hash(body, 'TransactionRest')), 'TransactionV1Id'));
    const count = Number(readUInt(body, 2, 8));
    require(readUInt(body, 0, 2) === 1n && count >= 2 && count <= 8);
    const pool = 18 + 52 * count;
    const quote = pool + 88;
    require(readUInt(body, pool - 8, 8) >= 2n && body.length >= quote + 88 &&
      readUInt(body, pool + 10, 8) === 35n && hex(body.subarray(pool + 56, pool + 88)) === poolId &&
      readUInt(body, quote + 10, 8) === 35n && hex(body.subarray(quote + 56, quote + 88)) === quoteId);
    require(hex(state.subarray(43, 75)) === poolId && state[76] === 4);
    const lock = lockingScript(k, witness.quotePrefix + hex(state) + witness.quoteSuffix);
    require(lock === '0000' + hex(body.subarray(quote + 18, quote + 53)));
    const parent = hex(body.subarray(10, 42));
    require(parent === hex(body.subarray(62, 94)) &&
      readUInt(body, 42, 4) === 0n && readUInt(body, 94, 4) === 1n);
    frames.push({ id, parent, kas: readUInt(body, pool, 8), units: readUInt(state, 34, 8),
      poolScript: '0000' + hex(body.subarray(pool + 18, pool + 53)),
      quoteScript: lock, quoteValue: readUInt(body, quote, 8) });
    start += 179 + size;
  }
  require(frames.length === 6);
  return frames;
}

export async function inspectMarketQuote(k, q) {
  exact(q, ['schema', 'network', 'pair', 'head', 'checkedAt', 'approvalScore', 'observedScore',
    'expiresAtBlueScore', 'medianScaled', 'fills', 'payload', 'witness']);
  require(q.schema === 1 && q.network === networkId && q.pair === 'KAS/kUSDT' && Number.isSafeInteger(q.checkedAt));
  exact(q.witness, ['window', 'quotePrefix', 'quoteSuffix', 'anchors', 'inclusion', 'tradeFrame', 'quoteFrame', 'expiryFrame']);
  const w = q.witness;
  require(w.quotePrefix.length <= 128 && w.quoteSuffix.length <= 16_384);
  const hash = await createHash();
  const anchors = bytes(w.anchors, 96);
  require(q.payload === hex(hash(concat(anchors, bytes(w.window)))), 'The quote does not match the transaction commitment.');
  const frames = readMarketFrames(k, hash, w);
  require(q.head === frames[0].id && q.fills?.length === 5);
  const rates = [];
  for (let i = 0; i < 5; i++) {
    const current = frames[i], previous = frames[i + 1], displayed = q.fills[4 - i];
    const kas = current.kas - previous.kas;
    const quote = current.units - previous.units;
    require(current.parent === previous.id && (kas > 0n) !== (quote > 0n));
    const sompi = kas < 0n ? -kas : kas, units = quote < 0n ? -quote : quote;
    require(sompi >= 100_000_000n && units > 0n && units <= 900_000_000n);
    const rate = units * 10_000_000_000n / sompi;
    exact(displayed, ['id', 'timestamp', 'priceScaled']);
    require(displayed.id === current.id && number(displayed.priceScaled) === rate &&
      Number.isSafeInteger(displayed.timestamp) && displayed.timestamp > 0 && displayed.timestamp <= q.checkedAt);
    rates.push(rate);
  }
  rates.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const price = number(q.medianScaled);
  require(price === rates[2] && price >= 100n && price <= 9_000_000n);
  const opens = [w.tradeFrame, w.quoteFrame, w.expiryFrame].map((frame, i) =>
    ({ ...proofFrame(hash, bytes(frame), laneIds[Math.min(i, 1)]), block: hex(anchors.subarray(i * 32, (i + 1) * 32)) }));
  const [trade, approval, expiry] = opens;
  const deadline = expiry.score + 432_000n;
  const observed = number(q.observedScore);
  require(approval.score === number(q.approvalScore) && trade.score <= approval.score && approval.score <= observed &&
    observed < deadline && deadline === number(q.expiresAtBlueScore) &&
    deadline <= approval.score + 600n && deadline <= trade.score + 432_000n, 'The quote window has expired.');
  const inclusion = bytes(w.inclusion);
  require(inclusion.length >= 73 && inclusion[72] <= 16 && inclusion.length === 73 + 32 * inclusion[72]);
  let position = readUInt(inclusion, 68, 4);
  let leaf = hash(concat(bytes(q.head, 32), Uint8Array.of(1, 0), inclusion.subarray(64, 68)), 'SeqCommitActivityLeaf');
  for (let offset = 73; offset < inclusion.length; offset += 32) {
    const sibling = inclusion.subarray(offset, offset + 32);
    leaf = hash(position % 2n === 0n ? concat(leaf, sibling) : concat(sibling, leaf), 'SeqCommitmentMerkleBranchHash');
    position /= 2n;
  }
  const update = hash(concat(inclusion.subarray(0, 32), bytes(laneIds[0], 32), leaf, inclusion.subarray(32, 64)), 'SeqCommitLaneTip');
  require(position === 0n && hex(update) === w.tradeFrame.slice(0, 64), 'The latest fill is missing from the authenticated lane.');
  return { price, deadline, opens, head: frames[0] };
}

export function signedMarketPair(source, feed) {
  require(Object.hasOwn(markets, source), 'Unknown signed quote source.');
  return source === familyFeedSource ? 'KAS/' + familyFeed(feed).id : markets[source].pair;
}

function marketTradeId(hash, source, id, market) {
  if (source === mainnetFallbackSource) return bytes(id, 32);
  if (source === usdFallbackSource) {
    require(usdFallbackMarkets.includes(market) && typeof id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(id));
    return hash(text.encode(market + ' trade ' + id));
  }
  require(typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id), 'Invalid Kraken trade ID.');
  return hash(text.encode('Kraken ' + (source === familyFeedSource ? market : 'KAS/USD') + ' trade ' + id));
}

export async function krakenTradeHead(id) {
  return hex(marketTradeId(await createHash(), krakenQuoteSource, id));
}

export async function familyFeedTradeHead(fills) {
  const hash = await createHash();
  return hex(hash(concat(...fills.map(fill => marketTradeId(hash, familyFeedSource, fill.id, fill.market)))));
}

export async function usdFallbackTradeHead(fills) {
  const hash = await createHash();
  return hex(hash(concat(...fills.map(fill => marketTradeId(hash, usdFallbackSource, fill.id, fill.market)))));
}

function trialEvidence(quote) {
  const { trial } = quote;
  exact(trial, ['policy', 'decidedAt', 'reference', 'corroboration']);
  const { reference, corroboration } = trial;
  require(quote.checkedAt <= trial.decidedAt && quote.fills[0].market === 'KASUSD');
  if (reference !== null) exact(reference, ['priceScaled', 'signedAt']);
  function leg(trade) {
    exact(trade, ['id', 'timestamp', 'priceScaled']);
    require(typeof trade.id === 'string' && /^[1-9][0-9]{0,19}$/.test(trade.id));
    return [trade.id, trade.timestamp, trade.priceScaled];
  }
  if (corroboration !== null) exact(corroboration, ['gate', 'coinbase']);
  const commitment = text.encode(JSON.stringify([trial.policy, trial.decidedAt,
    reference && [reference.priceScaled, reference.signedAt],
    corroboration && [leg(corroboration.gate), leg(corroboration.coinbase)]]));
  return { commitment, price: familyOracleRate(quote.feed, quote.fills, trial) };
}

function quoteAuthorization(quote) {
  require(redeemArtifact && quote.feed === 'USD', 'The Testnet-10 Redeem policy is not available.');
  if (quote.purpose === 'redeem') {
    require(!Object.hasOwn(quote, 'issuance'));
    return Uint8Array.of(2);
  }
  require(quote.purpose === 'issue', 'Unknown Testnet-10 quote purpose.');
  const { issuance } = quote;
  exact(issuance, ['issuer', 'familyTransactionId', 'amountRaw', 'reserveSompi', 'marginSompi']);
  require(number(issuance.amountRaw) > 0n && number(issuance.reserveSompi) > 0n);
  return concat(Uint8Array.of(1), bytes(issuance.issuer, 32), bytes(issuance.familyTransactionId, 32),
    int64(issuance.amountRaw), int64(issuance.reserveSompi), int64(issuance.marginSompi));
}

export async function signedQuoteCommitment(quote, familyId) {
  const fallback = quote.source === usdFallbackSource;
  const feed = fallback || quote.source === familyFeedSource ? familyFeed(quote.feed) : null;
  const scoped = quote.schema === 4;
  const trial = [2, 3, 4].includes(quote.schema);
  require((quote.schema === 1 || quote.schema === 2 && feed?.id === 'USD' ||
    quote.schema === 3 && feed && feed.id !== 'USD' || scoped && feed?.id === 'USD') && (!fallback || scoped) &&
    quote.network === networkId && quote.pair === signedMarketPair(quote.source, quote.feed) &&
    Number.isSafeInteger(quote.checkedAt) && quote.checkedAt > 0);
  const fillCounts = fallback ? [4, 6] :
    [trial ? familyOracleMarkets(feed.id).length : (feed?.markets.length ?? 1) * 5];
  require(Array.isArray(quote.fills) && fillCounts.includes(quote.fills.length));
  const hash = await createHash();
  const market = markets[quote.source];
  const ids = new Set();
  const rates = [];
  const trades = quote.fills.map(fill => {
    exact(fill, ['id', 'timestamp', 'priceScaled', ...(feed ? ['market'] : [])]);
    const id = marketTradeId(hash, quote.source, fill.id, fill.market);
    const tradeKey = feed ? fill.market + ':' + fill.id : fill.id;
    require(!ids.has(tradeKey) && Number.isSafeInteger(fill.timestamp) &&
      fill.timestamp > 0 && fill.timestamp <= quote.checkedAt);
    ids.add(tradeKey);
    const rate = number(fill.priceScaled);
    require(rate > 0n);
    rates.push(rate);
    return concat(id, int64(String(fill.timestamp)), int64(fill.priceScaled));
  });
  const head = fallback ? await usdFallbackTradeHead(quote.fills) :
    feed ? await familyFeedTradeHead(quote.fills) : hex(marketTradeId(hash, quote.source, quote.fills.at(-1).id));
  require(quote.head === head);
  rates.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  let evidence;
  if (fallback) {
    exact(quote.trial, ['policy', 'decidedAt']);
    require(quote.checkedAt <= quote.trial.decidedAt);
    evidence = { commitment: text.encode(JSON.stringify([quote.trial.policy, quote.trial.decidedAt])),
      price: usdFallbackRate(quote.fills, quote.trial) };
  } else if (trial) {
    evidence = trialEvidence(quote);
  }
  const scaled = trial ? quote.priceScaled : quote.medianScaled;
  const price = number(scaled);
  const expectedPrice = evidence?.price ?? (feed ? familyFeedRate(feed.id, quote.fills) : rates[2]);
  require(price === expectedPrice && price >= (feed ? familyFeedMinPrice : 100n) && price <= (feed ? familyFeedMaxPrice : 9_000_000n));
  if (evidence) trades.push(evidence.commitment);
  const prefix = concat(int64(scaled), int64(String(quote.checkedAt)), hash(concat(...trades)));
  const { anchors, quoteFrame, expiryFrame } = quote.witness;
  const idsRaw = bytes(anchors, 96);
  require(hex(idsRaw.subarray(0, 32)) === zeroHash);
  const frames = [bytes(quoteFrame), bytes(expiryFrame)];
  const opens = frames.map((frame, i) => ({
    ...proofFrame(hash, frame, laneIds[1]), block: hex(idsRaw.subarray(32 + i * 32, 64 + i * 32)),
  }));
  const [approval, expiry] = opens;
  const deadline = expiry.score + 432_000n;
  const observed = number(quote.observedScore);
  require(approval.score === number(quote.approvalScore) && approval.score <= observed &&
    observed < deadline && deadline <= approval.score + 600n && deadline === number(quote.expiresAtBlueScore),
  'The ' + market.label + ' quote window has expired.');
  const authorization = scoped ? [quoteAuthorization(quote)] : feed ? [Uint8Array.of(feed.code)] : [];
  const domain = scoped ? redeemQuoteDomain : market.domain;
  const payload = hex(hash(concat(bytes(domain, 32), bytes(familyId, 32), ...authorization,
    bytes(quote.head, 32), idsRaw, ...frames, prefix)));
  return { price, deadline, opens, prefix, payload };
}

// The SDK verifies this wallet review signature over the same committed quote
// and the raw BIP340 signature that the covenant checks.
export function signedQuoteReviewMessage(source, payload, signature) {
  require(Object.hasOwn(markets, source), 'Unknown signed quote source.');
  return markets[source].message + '\n' + payload + '\n' + signature;
}

export async function inspectSignedMarketQuote(k, quote, familyId) {
  const scoped = quote?.schema === 4;
  exact(quote, ['schema', 'network', 'source', 'pair', 'head', 'checkedAt', 'approvalScore', 'observedScore',
    'expiresAtBlueScore', 'fills', 'payload', 'witness', 'reviewSignature',
    ...([2, 3, 4].includes(quote?.schema) ? ['priceScaled', 'trial'] : ['medianScaled']),
    ...(scoped ? ['purpose', ...(quote.purpose === 'issue' ? ['issuance'] : [])] : []),
    ...([familyFeedSource, usdFallbackSource].includes(quote?.source) ? ['feed'] : [])]);
  exact(quote.witness, ['anchors', 'quoteFrame', 'expiryFrame', 'signature']);
  const { price, deadline, opens, prefix, payload } = await signedQuoteCommitment(quote, familyId);
  const sig = bytes(quote.witness.signature, 64);
  bytes(quote.reviewSignature, 64);
  const signer = scoped ? (quote.purpose === 'redeem' ? redeemArtifact.redeemKey : redeemArtifact.issueKey) : fallbackSigner;
  require(payload === quote.payload && k.verifyMessage({
    message: signedQuoteReviewMessage(quote.source, payload, quote.witness.signature),
    signature: quote.reviewSignature, publicKey: signer,
  }), 'Token Depot did not attest this ' + markets[quote.source].label + ' quote.');
  return { price, deadline, opens, head: null, signedQuote: hex(concat(prefix, sig)) };
}

export function inspectMainnetQuote(k, quote, familyId) {
  require(quote?.source === mainnetFallbackSource);
  return inspectSignedMarketQuote(k, quote, familyId);
}

export function covenantWitness(k, role, state, entry, args) {
  const script = new k.ScriptBuilder({ flags: { covenantsEnabled: true } });
  try {
    for (const argument of args) {
      if (typeof argument === 'bigint') script.addI64(argument);
      else script.addData(argument);
    }
    script.addData(templates(state.extension_commitment)[role].entries[entry]);
    return script.addData(program(role, state)).toString();
  } finally {
    script.free();
  }
}

export function templateParts(role, commitment = extension) {
  const template = templates(commitment)[role];
  return [template.prefix, template.suffix];
}
