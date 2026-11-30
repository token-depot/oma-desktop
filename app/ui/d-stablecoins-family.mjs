import { bytes, demoFamilyVersion, exact, expansionFamilyVersion, familyParameters, hex, isKrakenDemoFamily, legacyDecimals, number, precisionCommitment, redeemFamilyVersion, require } from './d-stablecoins-program.mjs';
import { canonical } from './transaction-review.mjs';
import { familyFeed, familyOracleMarketNames } from './d-stablecoins-feeds.mjs';

const markers = {
  1: 'OMA D-Stablecoin family v1\n', 2: 'OMA D-Stablecoin family v2\n', 3: 'OMA D-Stablecoin family v3\n',
  4: 'OMA D-Stablecoin family v4\n', 5: 'OMA D-Stablecoin family v5\n',
  [redeemFamilyVersion]: 'OMA D-Stablecoin family v6\n',
  [demoFamilyVersion]: 'OMA Kraken demo family on Testnet-10\n',
  [expansionFamilyVersion]: 'OMA Kraken demo vault expansion family on Testnet-10\n',
};
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export const dStablecoinDecimals = legacyDecimals;
const kasPoolRule = 'Settlement price: median of five verified KasPool KAS/kUSDT fills. Kraken is shown for comparison.';
export const dStablecoinFamilyRules = Object.freeze([
  'Independent issuers can mint into this family. Each issuance opens a new KAS vault.',
  'Opening collateral: at least 250% of the issued value.',
  kasPoolRule,
  'Redemption pays KAS from an eligible vault in this family. This pilot opens vaults with a zero margin.',
  'The covenant liquidation rule applies below 200% while collateral still covers debt. The hosted pilot offers ordinary redemption.',
]);
export const mainnetFallbackFamilyRule = 'If a Testnet-10 price proof is unavailable, Token Depot verifies the five latest confirmed Mainnet KasPool swaps and signs the median for this Testnet-10 family.';
export const krakenFamilyRule = 'Token Depot reads Kraken’s five latest KAS/USD trades and signs the median for this Testnet-10 family.';

export function dStablecoinRulesFor(version, feed) {
  if (isKrakenDemoFamily(version)) {
    const rule = 'Testnet-10 demo uses unverified Kraken prices in ' + familyFeed(feed).unit + '.';
    const rules = dStablecoinFamilyRules.map(line => line === kasPoolRule ? rule : line);
    if (version === expansionFamilyVersion) {
      rules[0] = 'Independent issuers can open new KAS vaults. Vault owners can mint more against their existing vaults.';
      rules[1] = 'Opening or expanding a vault requires collateral worth at least 250% of the resulting debt.';
    }
    return rules;
  }
  if (version === 5 || version === redeemFamilyVersion) {
    const { label } = familyFeed(feed);
    const rule = 'Token Depot Oracle signs the ' + label + ' rate from the latest eligible Kraken trades (' +
      familyOracleMarketNames(feed) + ').';
    const rules = dStablecoinFamilyRules.map(line => line === kasPoolRule ? rule : line);
    if (version === redeemFamilyVersion) rules[0] = 'Each issuance requires separate operator authorization and opens a new KAS vault.';
    return rules;
  }
  if (version === 4) return dStablecoinFamilyRules.map(rule => rule === kasPoolRule ? krakenFamilyRule : rule);
  return version === 3 ? [...dStablecoinFamilyRules, mainnetFallbackFamilyRule] : dStablecoinFamilyRules;
}

export function normalizeDStablecoinMetadata(metadata, version = 1) {
  const priced = version === 5 || version === redeemFamilyVersion || isKrakenDemoFamily(version);
  exact(metadata, ['name', 'symbol', 'decimals', ...(priced ? ['feed'] : [])]);
  require(typeof metadata.name === 'string' && typeof metadata.symbol === 'string', 'Enter a token name and ticker.');
  const name = metadata.name.trim().normalize('NFC');
  const symbol = metadata.symbol.trim().toUpperCase();
  require(name.length > 0 && encoder.encode(name).length <= 64 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(name),
    'Enter a token name of up to 64 UTF-8 bytes.');
  require(/^[A-Z0-9]{2,16}$/.test(symbol), 'Enter a ticker of 2 to 16 letters or digits.');
  const { decimals, feed } = metadata;
  require(Number.isInteger(version) && Object.hasOwn(markers, version));
  if (version > 1) precisionCommitment(decimals, version, feed);
  else require(decimals === dStablecoinDecimals, 'The legacy Testnet-10 family uses two decimals.');
  return { name, symbol, decimals, ...(priced ? { feed } : {}) };
}

export function dStablecoinGenesisPayload(metadata, capRaw, version = 1) {
  const identity = normalizeDStablecoinMetadata(metadata, version);
  const cap = number(capRaw);
  const commitment = version > 1 ? precisionCommitment(identity.decimals, version, identity.feed) : undefined;
  const { artifactSha256, maxSupplyRaw } = familyParameters(commitment);
  require(cap > 0n && cap <= maxSupplyRaw);
  return hex(encoder.encode(markers[version] + canonical({ ...identity, capRaw, artifactSha256 })));
}

export function readDStablecoinGenesisPayload(payload, capRaw, version = 1) {
  require(Number.isInteger(version) && Object.hasOwn(markers, version));
  if (payload === '' && version === 1) return null;
  require(typeof payload === 'string' && payload.length <= 1024);
  const text = decoder.decode(bytes(payload));
  const marker = markers[version];
  require(text.startsWith(marker), 'Unrecognized D-Stablecoin family metadata.');
  const { name, symbol, decimals, feed } = JSON.parse(text.slice(marker.length));
  const metadata = normalizeDStablecoinMetadata({ name, symbol, decimals,
    ...(version === 5 || version === redeemFamilyVersion || isKrakenDemoFamily(version) ? { feed } : {}) }, version);
  require(dStablecoinGenesisPayload(metadata, capRaw, version) === payload, 'D-Stablecoin metadata differs from the family deployment.');
  return metadata;
}
