import { chooseTransactionSpeed } from './transaction-speed.mjs';
import { readDStablecoinUtxos, requireDStablecoinInputs } from './d-stablecoins-evidence.mjs';
import { buildDStablecoinRedeemPilotRequest, maxDStablecoinRedeemInputs } from './d-stablecoins-request.mjs';
import { carrier, exact, expansionFamilyVersion, familyParameters, formatDStablecoinRaw, hashPattern, inspectSignedMarketQuote, number, require } from './d-stablecoins-program.mjs';

export function quoteOrigin(value) {
  require(typeof value === 'string', 'Configure the public HTTPS quote origin.');
  const url = new URL(value);
  require(url.protocol === 'https:' && url.origin === value, 'Configure the public HTTPS quote origin.');
  return url.origin;
}

export function quoteOrigins(config) {
  exact(config, ['primary', 'standby']);
  const primary = quoteOrigin(config.primary), standby = quoteOrigin(config.standby);
  require(primary !== standby, 'Configure independent primary and standby quote services.');
  return { primary, standby };
}

export async function getPublicRedeemQuote(k, origin, familyId, { fetchImpl = globalThis.fetch, now = Date.now, timeout = 18_000 } = {}) {
  require(hashPattern.test(familyId));
  const unavailable = 'Redemption quote unavailable. Try again when a fresh signed price is available.';
  const response = await fetchImpl(quoteOrigin(origin) + '/v1/testnet-10/families/' + familyId + '/redeem-quote',
    { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout) }).catch(() => null);
  require(response?.ok, unavailable);
  const body = await response.text();
  require(body.length <= 48_000, 'The quote response is too large.');
  const packet = JSON.parse(body);
  exact(packet, ['familyId', 'quote']);
  const { quote } = packet;
  require(packet.familyId === familyId && quote?.schema === 4 && quote.purpose === 'redeem',
    'The signed quote is for a different family or operation.');
  await inspectSignedMarketQuote(k, quote, familyId);
  require(now() < quote.checkedAt + Number(number(quote.expiresAtBlueScore) - number(quote.observedScore)) * 100,
    'The public quote expired. Request a fresh quote.');
  return quote;
}

export async function getAvailableRedeemQuote(k, services, familyId, options) {
  const { primary, standby } = quoteOrigins(services);
  try {
    return await getPublicRedeemQuote(k, primary, familyId, { ...options, timeout: 10_000 });
  } catch {
    return getPublicRedeemQuote(k, standby, familyId, options);
  }
}

function ownerOf(k, address) {
  const parsed = new k.Address(address);
  let owner;
  try {
    require(parsed.prefix === 'kaspatest' && parsed.version === 'PubKey', 'Select a Testnet-10 Schnorr wallet.');
    owner = k.XOnlyPublicKey.fromAddress(parsed);
    return owner.toString();
  } finally {
    owner?.free();
    parsed.free();
  }
}

export async function ordinaryFunding(k, rpc, address) {
  const script = '000020' + ownerOf(k, address) + 'ac';
  const entries = await readDStablecoinUtxos(k, rpc, [script]);
  const funding = entries.filter(point => point.utxo.covenantId === null && point.utxo.isCoinbase === false &&
    point.utxo.scriptPublicKey === script).sort((a, b) => Number(number(b.utxo.amount) - number(a.utxo.amount)))[0];
  require(funding, 'A confirmed ordinary Testnet-10 KAS output is required for fees.');
  return funding;
}

const sum = holders => holders.reduce((total, coin) => total + number(coin.state.amount), 0n);

export function createDesktopRedeem({ k, familyId, catalog, services, getQuote, rpcPool, fetchImpl, now = Date.now }) {
  const providers = getQuote ? null : quoteOrigins(services);
  async function wallet(address) {
    const owner = ownerOf(k, address);
    const { metadata, holders, vaults } = await catalog.read();
    const owned = holders.filter(coin => coin.state.owner === owner && coin.state.owner_scheme === 0 && coin.state.borrow_scheme === 0)
      .sort((a, b) => Number(number(b.state.amount) - number(a.state.amount)));
    return { metadata, holders: owned, vaults: vaults.filter(coin => number(coin.state.debt) > 0n) };
  }

  async function holdings(address) {
    const { metadata, holders } = await wallet(address);
    if (!holders.length) return { rows: [], sources: [] };
    const amountRaw = String(sum(holders));
    return { sources: holders, rows: [{ id: 'D-STABLECOIN:' + familyId, kind: 'd-stablecoin', assetCovenantId: familyId,
      symbol: metadata.symbol, name: metadata.name, feed: metadata.feed, amountRaw, decimals: metadata.decimals,
      amount: formatDStablecoinRaw(amountRaw, metadata.decimals), verification: 'live-d-stablecoin-holder', desktopRedeem: true }] };
  }

  async function list(address) {
    const { metadata, holders, vaults } = await wallet(address);
    const total = sum(holders.slice(0, maxDStablecoinRedeemInputs));
    return { familyId, symbol: metadata.symbol, decimals: metadata.decimals, balanceRaw: String(sum(holders)),
      vaults: vaults.map(coin => {
        const debt = number(coin.state.debt);
        return { id: coin.state.vault_id, debtRaw: String(debt), maxRaw: String(debt < total ? debt : total),
          reserveSompi: String(number(coin.point.utxo.amount) - carrier) };
      }) };
  }

  async function ownedVaults(address) {
    const owner = ownerOf(k, address);
    const { metadata, vaults } = await catalog.read();
    return vaults.filter(coin => coin.state.issuer === owner).map(coin => ({
      vaultId: coin.state.vault_id,
      familyId,
      symbol: metadata.symbol,
      decimals: metadata.decimals,
      debtRaw: coin.state.debt,
      reserveSompi: String(number(coin.point.utxo.amount) - carrier),
    }));
  }

  async function build(identity, { vaultId, amountRaw, chooseFee }) {
    require(identity.network === 'testnet' && hashPattern.test(vaultId), 'Select a verified Testnet-10 vault.');
    const units = number(amountRaw);
    const { holders, vaults } = await wallet(identity.address);
    const vault = vaults.find(coin => coin.state.vault_id === vaultId);
    require(vault && units > 0n && units <= number(vault.state.debt), 'Choose an amount within the verified vault debt.');
    const spend = [];
    let total = 0n;
    for (const coin of holders.slice(0, maxDStablecoinRedeemInputs)) {
      spend.push(coin);
      total += number(coin.state.amount);
      if (total >= units) break;
    }
    require(total >= units, 'Choose an amount available across up to ' + maxDStablecoinRedeemInputs + ' confirmed token outputs.');
    const rpc = await rpcPool.get('testnet');
    const funding = await ordinaryFunding(k, rpc, identity.address);
    const quote = await (getQuote ? getQuote() : getAvailableRedeemQuote(k, providers, familyId, { fetchImpl, now }));
    const terms = { familyId, coins: [vault, ...spend], funding, amountRaw, reserveSompi: '0', recipient: null };
    return buildForReview(identity, rpc, 'redeem', terms, quote, chooseFee);
  }

  async function buildVaultAction(identity, { vaultId, stage, reserveSompi, chooseFee }) {
    require(identity.network === 'testnet' && hashPattern.test(vaultId) &&
      ['add-collateral', 'close'].includes(stage), 'Select a verified Testnet-10 vault action.');
    const owner = ownerOf(k, identity.address);
    const { vaults } = await catalog.read();
    const vault = vaults.find(coin => coin.state.vault_id === vaultId && coin.state.issuer === owner);
    require(vault && familyParameters(vault.state.extension_commitment).version === expansionFamilyVersion,
      'Select a confirmed v8 vault you own.');
    const rpc = await rpcPool.get('testnet');
    const funding = await ordinaryFunding(k, rpc, identity.address);
    const terms = { familyId, coins: [vault], funding, amountRaw: '0', reserveSompi, recipient: null };
    return buildForReview(identity, rpc, stage, terms, null, chooseFee);
  }

  async function buildForReview(identity, rpc, stage, terms, quote, chooseFee) {
    const createdAt = now();
    const standard = await buildDStablecoinRedeemPilotRequest(k, identity, stage, terms, quote, createdAt);
    const result = await chooseTransactionSpeed({ k, rpc, standard, chooseFee, now,
      buildPriority: priorityFeeRate => buildDStablecoinRedeemPilotRequest(k, identity, stage,
        { ...terms, priorityFeeRate }, quote, createdAt) });
    await requireDStablecoinInputs(k, rpc, result.request, result.review);
    return result.request;
  }

  return Object.freeze({ familyId, holdings, list, ownedVaults, build, buildVaultAction });
}
