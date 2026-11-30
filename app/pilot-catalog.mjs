import { verifyAcceptedTransactionId } from './accepted-chain.mjs';
import { readDStablecoinUtxos } from './d-stablecoins-evidence.mjs';
import { readDStablecoinGenesisPayload } from './d-stablecoins-family.mjs';
import { exact, hashPattern, number, precisionCommitment, demoFamilyVersion, expansionFamilyVersion, redeemFamilyVersion, require } from './d-stablecoins-program.mjs';
import {
  assertCatalogArchiveProof, followCatalogSpends, orderCatalogTransactions, readCatalogGenesis, readCatalogIndexedSpend,
} from './catalog-acceptance.mjs';
import { rebuildDStablecoinCatalog } from './vault-catalog.mjs';

const pointKey = point => point.transactionId + ':' + point.index;

export function validatePilotFamily(family) {
  const demo = Object.hasOwn(family, 'feed');
  const expanded = Object.hasOwn(family, 'familyVersion');
  exact(family, ['familyId', 'transactionId', 'block', 'capRaw', 'decimals', ...(demo ? ['feed'] : []),
    ...(expanded ? ['familyVersion'] : [])]);
  require(!expanded || demo && family.familyVersion === expansionFamilyVersion, 'Invalid Testnet-10 demo family version.');
  require([family.familyId, family.transactionId, family.block].every(id => hashPattern.test(id)) &&
    number(family.capRaw) > 0n, 'Configure the deployed Testnet-10 family.');
  precisionCommitment(family.decimals, demo ? family.familyVersion ?? demoFamilyVersion : redeemFamilyVersion, demo ? family.feed : 'USD');
  return family;
}

/** Reuse the verified lineage and follow new spends via public Kaspa history. */
export function createPilotCatalog({ k, family, rpcPool, store, fetchImpl = globalThis.fetch }) {
  validatePilotFamily(family);
  const descriptor = { familyId: family.familyId, transactionId: family.transactionId,
    maxSupplyRaw: family.capRaw, decimals: family.decimals, familyVersion: family.feed ? family.familyVersion ?? demoFamilyVersion : redeemFamilyVersion, feed: family.feed ?? 'USD' };
  let records = null, pending;

  async function snapshot(rpc, rows) {
    // Exact outpoint dependencies preserve transaction order across archived blocks.
    const history = new Map(rows.map(row => [row.tx.id, { tx: row.tx, position: null }]));
    const transactions = orderCatalogTransactions(history);
    const catalog = rebuildDStablecoinCatalog(k, [descriptor],
      [{ hash: family.block, transactions }], verifyAcceptedTransactionId);
    const [resolved] = catalog.families;
    require(resolved, 'The Testnet-10 family deployment is unavailable.');
    const first = history.get(family.transactionId)?.tx;
    require(first?.inputs.length === 1 && first.outputs.length === 2 && !first.outputs[1].covenant,
      'The family deployment does not match its expected structure.');
    const metadata = readDStablecoinGenesisPayload(first.payload, family.capRaw, descriptor.familyVersion);
    require(metadata.decimals === family.decimals && metadata.feed === descriptor.feed, 'The configured price unit or precision differs from the Testnet-10 family.');
    const members = [resolved.allowance, ...resolved.vaults, ...resolved.holders];
    const live = new Map((await readDStablecoinUtxos(k, rpc, members.map(coin => coin.scriptPublicKey)))
      .map(coin => [pointKey(coin), coin]));
    const verified = new Map();
    for (const coin of members) {
      const point = live.get(pointKey(coin));
      if (point && point.utxo.isCoinbase === false && point.utxo.amount === coin.amount &&
          point.utxo.covenantId === family.familyId && point.utxo.scriptPublicKey === coin.scriptPublicKey)
        verified.set(pointKey(coin), { point, state: coin.state, role: coin.role });
    }
    if (verified.size !== members.length) return null;
    assertCatalogArchiveProof(rows, catalog.accepted, new Set([...verified.values()].map(coin => coin.point.transactionId)));
    return {
      familyId: family.familyId, metadata, allowance: verified.get(pointKey(resolved.allowance)),
      vaults: resolved.vaults.map(coin => verified.get(pointKey(coin))),
      holders: resolved.holders.map(coin => verified.get(pointKey(coin))),
    };
  }

  async function discover(rpc, previous) {
    let rows = previous;
    if (!rows?.length) {
      const birth = await readCatalogGenesis(k, rpc, family, verifyAcceptedTransactionId, fetchImpl);
      require(birth, 'The Testnet-10 family deployment is unavailable.');
      rows = [{ tx: birth.transaction, needsProof: Boolean(birth.needsProof) }];
    }
    let current = await snapshot(rpc, rows);
    if (!current) {
      const spends = await followCatalogSpends(rows.map(row => row.tx), new Set([family.familyId]), {
        readLive: scripts => readDStablecoinUtxos(k, rpc, scripts),
        readSpend: point => readCatalogIndexedSpend(k, rpc, point, verifyAcceptedTransactionId, fetchImpl),
      });
      rows = [...rows, ...spends.map(spend => ({ tx: spend.transaction, needsProof: Boolean(spend.needsProof) }))];
      current = await snapshot(rpc, rows);
    }
    require(current, 'Testnet-10 vault or holder history is still updating.');
    if (records !== rows) {
      records = rows;
      try { store?.write({ familyId: family.familyId, records }); } catch { /* A verified live snapshot is still usable. */ }
    }
    return current;
  }

  async function refresh() {
    const rpc = await rpcPool.get('testnet');
    const info = await rpc.getServerInfo();
    require(info.networkId === 'testnet-10' && info.isSynced && info.hasUtxoIndex, 'A synced Testnet-10 UTXO index is required.');
    if (records === null) {
      try {
        const saved = store?.read();
        if (saved?.familyId === family.familyId && Array.isArray(saved.records)) records = saved.records;
      } catch { /* Rebuild from the configured deployment. */ }
    }
    if (!records?.length) return discover(rpc, null);
    try { return await discover(rpc, records); }
    catch { return discover(rpc, null); }
  }

  return Object.freeze({
    read() {
      pending ??= refresh().finally(() => { pending = undefined; });
      return pending;
    },
  });
}
