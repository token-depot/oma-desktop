import { readDStablecoinFamily, readDStablecoinUtxos } from './d-stablecoins-evidence.mjs';
import { DK1_TESTNET_FAMILY, D_STABLECOINS_PROFILE, isDStablecoinSwapStage } from './d-stablecoins-request.mjs';
import {
  familyParameters, formatDStablecoinRaw, hashPattern, lockingScript, makeHolder,
  number, precisionCommitment, program, require,
} from './d-stablecoins-program.mjs';

const dk1 = DK1_TESTNET_FAMILY;
const dk1Commitment = precisionCommitment(dk1.decimals, dk1.familyVersion, dk1.feed);
const maxHints = 512;
const hintKey = hint => [hint.familyId, hint.commitment, hint.amountRaw].join(':');
const holderKey = (familyId, script) => familyId + ':' + script;
const positive = value => typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);

function validHint(hint) {
  if (!hint || !hashPattern.test(hint.familyId) || typeof hint.commitment !== 'string' || !positive(hint.amountRaw)) return false;
  if (hint.familyId === dk1.familyId && hint.commitment !== dk1Commitment) return false;
  try { return number(hint.amountRaw) <= familyParameters(hint.commitment).maxSupplyRaw; } catch { return false; }
}

/** Save public script inputs so a restart can rediscover the exact live outputs. */
export function createLocalDStablecoinRecords(journal, store) {
  function cached(records, owner) {
    return Array.isArray(records?.[owner]) ? records[owner].filter(validHint).slice(-maxHints) : [];
  }
  function read(owner, address) {
    const hints = new Map(), deployments = [];
    function add(familyId, commitment, amountRaw) {
      const hint = { familyId, commitment, amountRaw };
      if (validHint(hint)) hints.set(hintKey(hint), hint);
    }
    try {
      for (const hint of cached(store?.read(), owner)) add(hint.familyId, hint.commitment, hint.amountRaw);
    } catch { /* The wallet journal is independent of the hint store. */ }
    let entries;
    try { entries = journal?.list() ?? []; } catch { entries = []; }
    for (const row of entries) {
      const { request } = row;
      if (!row.result || request?.profile !== D_STABLECOINS_PROFILE || request.network !== 'testnet' ||
          ['cancelled', 'rejected'].includes(row.status)) continue;
      const { stage, source, terms } = request;
      if (stage === 'create-family' && row.status === 'accepted') {
        deployments.push(row);
        continue;
      }
      if (isDStablecoinSwapStage(stage)) {
        const plan = terms?.plan, sale = plan?.sale;
        if (sale?.familyId !== dk1.familyId || sale.commitment !== dk1Commitment || !positive(sale.amountRaw) ||
            ![source, sale.makerAddress, plan.buyerAddress].includes(address)) continue;
        add(dk1.familyId, dk1Commitment, sale.amountRaw);
        const held = plan.holder?.state;
        if (stage === 'swap-lock' && held?.owner === owner && positive(held.amount)) {
          add(dk1.familyId, dk1Commitment, held.amount);
          add(dk1.familyId, dk1Commitment, String(BigInt(held.amount) - BigInt(sale.amountRaw)));
        }
        continue;
      }
      if (!terms || !positive(terms.amountRaw) || !Array.isArray(terms.coins) ||
          source !== address && terms.recipient !== address) continue;
      const { familyId, amountRaw, coins } = terms;
      const state = coins[0]?.state;
      if (coins[0]?.point?.utxo?.covenantId !== familyId) continue;
      const commitment = state?.extension_commitment;
      if ((stage === 'open-vault' || stage === 'mint-more') && source === address || stage === 'transfer' && terms.recipient === address)
        add(familyId, commitment, amountRaw);
      if (source !== address || !['transfer', 'redeem'].includes(stage)) continue;
      const holders = coins.filter(coin => coin?.role === 'KCC20' && coin.state?.owner === owner && positive(coin.state.amount));
      for (const coin of holders) add(familyId, commitment, coin.state.amount);
      const change = holders.reduce((total, coin) => total + BigInt(coin.state.amount), 0n) - BigInt(amountRaw);
      add(familyId, commitment, String(change));
    }
    return { hints: [...hints.values()].slice(-maxHints), deployments };
  }
  function remember(owner, observed) {
    if (!store || !observed.length) return;
    try {
      const records = store.read(), previous = cached(records, owner);
      const merged = new Map(previous.map(hint => [hintKey(hint), hint]));
      for (const hint of observed) merged.set(hintKey(hint), hint);
      if (merged.size !== previous.length)
        store.write({ ...records, [owner]: [...merged.values()].slice(-maxHints) });
    } catch { /* Persistence cannot change a balance proven by the live node. */ }
  }
  return { read, remember };
}

/** The desktop holdings path uses only the local wallet and a synced Testnet-10 node. */
export async function readLocalDStablecoinHoldings({ k, rpcPool, network, address, holdingRecords }) {
  const rows = [], sources = [];
  if (network !== 'testnet') return { rows, sources };
  const selected = new k.Address(address);
  let owner;
  try {
    if (selected.version !== 'PubKey' || selected.prefix !== 'kaspatest') return { rows, sources };
    const key = k.XOnlyPublicKey.fromAddress(selected);
    try { owner = key.toString(); } finally { key.free(); }
  } finally { selected.free(); }
  const { hints } = holdingRecords.read(owner, address);
  if (!hints.length) return { rows, sources };
  const candidates = new Map();
  for (const hint of hints) {
    if (hint.familyId !== dk1.familyId) continue;
    const state = makeHolder(owner, number(hint.amountRaw), hint.commitment);
    const script = lockingScript(k, program('KCC20', state));
    candidates.set(holderKey(hint.familyId, script), { hint, script, state });
  }
  if (!candidates.size) return { rows, sources };
  const rpc = await rpcPool.get('testnet');
  const { networkId, isSynced, hasUtxoIndex } = await rpc.getServerInfo();
  require(networkId === 'testnet-10' && isSynced && hasUtxoIndex, 'A synced Testnet-10 UTXO index is required.');
  const outputs = await readDStablecoinUtxos(k, rpc, [...candidates.values()].map(candidate => candidate.script));
  const families = new Map(), observed = [];
  for (const point of outputs) {
    const { covenantId, scriptPublicKey, isCoinbase, amount } = point.utxo;
    const match = candidates.get(holderKey(covenantId, scriptPublicKey));
    if (!match || isCoinbase !== false || number(amount) === 0n) continue;
    if (!families.has(covenantId)) families.set(covenantId, new Map());
    families.get(covenantId).set(point.transactionId + ':' + point.index, { point, role: 'KCC20', state: match.state });
    observed.push(match.hint);
  }
  for (const [familyId, points] of families) {
    const holders = [...points.values()];
    const parameters = familyParameters(holders[0].state.extension_commitment);
    require(holders.every(coin => coin.state.extension_commitment === parameters.commitment),
      'The local holder records disagree on family precision.');
    const deployment = await readDStablecoinFamily(k, rpc, dk1);
    require(deployment, 'The Testnet-10 DK1 family could not be verified.');
    const { metadata } = deployment;
    const amount = holders.reduce((total, coin) => total + number(coin.state.amount), 0n);
    require(amount <= number(dk1.capRaw));
    rows.push({ id: 'D-STABLECOIN:' + familyId, kind: 'd-stablecoin', assetCovenantId: familyId,
      symbol: metadata?.symbol ?? '—', name: metadata?.name ?? 'Unnamed D-Stablecoin',
      ...(metadata?.feed ? { feed: metadata.feed } : {}), amount: formatDStablecoinRaw(amount, parameters.decimals),
      amountRaw: String(amount), decimals: parameters.decimals,
      verification: 'live-d-stablecoin-holder' });
    sources.push(...holders);
  }
  holdingRecords.remember(owner, observed);
  return { rows, sources };
}
