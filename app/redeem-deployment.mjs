import { requireDStablecoinInputs } from './d-stablecoins-evidence.mjs';
import { normalizeDStablecoinMetadata } from './d-stablecoins-family.mjs';
import { redeemArtifact } from './d-stablecoins-redeem-artifact.mjs';
import { hashPattern, redeemFamilyVersion, require } from './d-stablecoins-program.mjs';
import { buildDStablecoinRedeemPilotRequest, D_STABLECOINS_PROFILE, isLocalDStablecoinRedeemPilot } from './d-stablecoins-request.mjs';
import { createPilotCatalog, validatePilotFamily } from './pilot-catalog.mjs';
import { createDesktopRedeem, ordinaryFunding, quoteOrigins } from './redeem-wallet.mjs';

export async function prepareRedeemFamily(k, rpc, identity, metadata, capRaw, now = Date.now) {
  require(identity.network === 'testnet', 'Select a Testnet-10 wallet.');
  require(metadata?.decimals === 6 && metadata.feed === 'USD', 'Use a six-decimal USD family.');
  const funding = await ordinaryFunding(k, rpc, identity.address);
  const result = await buildDStablecoinRedeemPilotRequest(k, identity, 'create-family', {
    familyId: null, funding, coins: [], amountRaw: capRaw, reserveSompi: '0', recipient: null,
    metadata: normalizeDStablecoinMetadata(metadata, redeemFamilyVersion), familyVersion: redeemFamilyVersion,
  }, null, now());
  await requireDStablecoinInputs(k, rpc, result.request, result.review);
  return result;
}

/** Activate Desktop only after the saved deployment is confirmed by Kaspa. */
export function createRedeemDeployment({ k, fixedFamily, quotes, rpcPool, store, catalogStore, now = Date.now }) {
  const services = quoteOrigins(quotes);
  const policy = redeemArtifact?.sha256;
  require(hashPattern.test(policy), 'The compiled Redeem covenant is missing.');
  let family = null, redeem = null;
  let available = true;

  function activate(descriptor) {
    const verified = validatePilotFamily(descriptor);
    const catalog = createPilotCatalog({ k, family: verified, rpcPool, store: catalogStore });
    redeem = createDesktopRedeem({ k, familyId: verified.familyId, catalog, services, rpcPool, now });
    family = verified;
  }

  try {
    const saved = fixedFamily ?? store.read()[policy];
    if (saved) activate(saved);
  } catch {
    available = false;
  }

  const matches = request => request?.profile === D_STABLECOINS_PROFILE &&
    request.stage === 'create-family' && request.terms?.familyVersion === redeemFamilyVersion &&
    request.artifactSha256 === policy && request.submitOnApproval === true &&
    (request.origin === 'https://token-depot.com' || isLocalDStablecoinRedeemPilot(request));

  function record(row, evidence) {
    if (!matches(row.request)) return;
    const signed = JSON.parse(row.result.transactions[0]);
    const descriptor = {
      familyId: signed.outputs[0].covenant.covenantId, transactionId: signed.id, block: evidence.block,
      capRaw: row.request.terms.amountRaw, decimals: row.request.terms.metadata.decimals,
    };
    validatePilotFamily(descriptor);
    require(!family || family.transactionId === descriptor.transactionId, 'This installation already has a different deployment.');
    store.write({ ...store.read(), [policy]: descriptor });
    activate(descriptor);
    available = true;
  }

  async function prepare(identity, name, symbol, capRaw) {
    require(available, 'The saved Redeem family is unavailable.');
    require(!family, 'The new family has already been deployed.');
    const rpc = await rpcPool.get('testnet');
    const { request } = await prepareRedeemFamily(k, rpc, identity, { name, symbol, decimals: 6, feed: 'USD' }, capRaw, now);
    return request;
  }

  function active() {
    require(redeem, 'Confirm the new Testnet-10 family deployment first.');
    return redeem;
  }

  return Object.freeze({
    prepare, record, matches,
    status: () => ({ available, family }),
    get familyId() { return redeem?.familyId ?? null; },
    holdings: address => redeem?.holdings(address) ?? Promise.resolve({ rows: [], sources: [] }),
    list: address => active().list(address),
    build: (identity, terms) => active().build(identity, terms),
  });
}
