import { inspectKrakenDemoQuote, krakenDemoQuoteMs } from './d-stablecoins-demo-prices.mjs';
import { DKD1_TESTNET_FAMILY } from './d-stablecoins-request.mjs';
import { createPilotCatalog, validatePilotFamily } from './pilot-catalog.mjs';
import { createDesktopRedeem, quoteOrigin } from './redeem-wallet.mjs';

export function createDemoRedeem({ k, rpcPool, origin, catalogStore, fetchImpl = globalThis.fetch, now = Date.now }) {
  const root = quoteOrigin(origin) + '/api/d-stablecoins/';
  const pilots = new Map();
  let loading;

  async function read(path) {
    const response = await fetchImpl(root + path, { credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw Error('The Testnet-10 Kraken demo is temporarily unavailable.');
    return response.json();
  }

  function familyPilot(family) {
    const catalog = createPilotCatalog({ k, family, rpcPool, store: catalogStore?.(family.familyId) });
    async function getQuote() {
      const quote = await read('demo-price/' + family.feed);
      inspectKrakenDemoQuote(quote, family.feed);
      const time = now();
      if (quote.checkedAt > time + 5000 || quote.checkedAt + krakenDemoQuoteMs <= time)
        throw Error('The Kraken demo price is too old to review. Refresh the quote.');
      return quote;
    }
    return createDesktopRedeem({ k, familyId: family.familyId, catalog, rpcPool, getQuote, now });
  }

  // Bootstrap the pinned v8 family from public chain evidence if the website
  // catalog is unavailable. The same pilot still verifies every live output.
  const pinnedDKD1 = familyPilot(DKD1_TESTNET_FAMILY);

  async function refresh() {
    const { network, families } = await read('demo-families?vaultExpansion=1');
    if (network !== 'testnet-10' || !Array.isArray(families)) throw Error('Invalid Testnet-10 demo catalog.');
    for (const family of families) validatePilotFamily(family);
    const entries = new Map(families.map(family => [family.familyId, family]));
    for (const familyId of pilots.keys()) if (!entries.has(familyId)) pilots.delete(familyId);
    for (const family of entries.values()) {
      if (pilots.has(family.familyId)) continue;
      pilots.set(family.familyId, family.familyId === pinnedDKD1.familyId ? pinnedDKD1 : familyPilot(family));
    }
    return [...pilots.values()];
  }

  function active() {
    loading ??= refresh().finally(() => { loading = undefined; });
    return loading;
  }

  async function pilotForReview(familyId) {
    // DKD1 can locate and verify live outputs from its bundled descriptor.
    if (familyId === pinnedDKD1.familyId) return pinnedDKD1;
    const pilot = (await active()).find(item => item.familyId === familyId);
    if (!pilot) throw Error('Select an active Testnet-10 Kraken demo family.');
    return pilot;
  }

  return Object.freeze({
    async holdings(address) {
      const catalog = await active().catch(() => null);
      if (!catalog) return { ...await pinnedDKD1.holdings(address), incomplete: true };
      const results = await Promise.allSettled(catalog.map(pilot => pilot.holdings(address)));
      const verified = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      if (results.length && !verified.length) throw Error('D-Stablecoin holdings are unavailable.');
      return {
        rows: verified.flatMap(result => result.rows), sources: verified.flatMap(result => result.sources),
        incomplete: verified.length !== results.length,
      };
    },
    async list(address) {
      const catalog = await active().catch(() => [pinnedDKD1]);
      return Promise.all(catalog.map(pilot => pilot.list(address)));
    },
    ownedDKD1Vaults: address => pinnedDKD1.ownedVaults(address),
    async ownedVaults(address) {
      const pinned = pinnedDKD1.ownedVaults(address);
      // The full lookup handles the result after reading the website catalog.
      void pinned.catch(() => {});
      const catalog = await active().catch(() => null);
      const results = await Promise.allSettled((catalog ?? [pinnedDKD1]).map(pilot =>
        pilot === pinnedDKD1 ? pinned : pilot.ownedVaults(address)));
      return {
        rows: results.flatMap(result => result.status === 'fulfilled' ? result.value : []),
        incomplete: !catalog || results.some(result => result.status === 'rejected'),
      };
    },
    async buildVaultAction(identity, terms) {
      const pilot = await pilotForReview(terms.familyId);
      return pilot.buildVaultAction(identity, terms);
    },
    async build(identity, terms) {
      const pilot = await pilotForReview(terms.familyId);
      return pilot.build(identity, terms);
    },
  });
}
