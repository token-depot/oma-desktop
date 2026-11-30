import {
  acceptedDStablecoinTransaction, isDStablecoinHistoryPruned, readDStablecoinIndexedSpend, readSelectedTransaction,
} from './d-stablecoins-evidence.mjs';
import { hashPattern, require } from './d-stablecoins-program.mjs';

const hex = /^(?:[a-f0-9]{2})*$/;
const nativeSubnetwork = '0'.repeat(40);
const outputIndex = /^(0|[1-9][0-9]{0,9})$/;
const u32 = value => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
const historyPruned = error => /the queried hash does not have retention root on its chain$/.test(error?.message ?? String(error));
const pointKey = point => point.transactionId + ':' + point.index;

/** Follow accepted spends beyond the journal without rescanning live outputs at each step. */
export async function followCatalogSpends(transactions, familyIds, { readLive, readSpend }) {
  const seen = new Set(transactions.map(tx => tx.id));
  const spent = new Set(transactions.flatMap(tx => tx.inputs.map(pointKey)));
  const unchecked = new Map();
  const recovered = [];
  const lookupBudget = 128;
  let lookups = 0;

  function addOutputs(tx) {
    tx.outputs.forEach((output, index) => {
      const point = { transactionId: tx.id, index, scriptPublicKey: output.scriptPublicKey };
      const key = pointKey(point);
      if (familyIds.has(output.covenant?.covenantId) && !spent.has(key)) unchecked.set(key, point);
    });
  }

  transactions.forEach(addOutputs);
  while (unchecked.size && lookups < lookupBudget) {
    const current = [...unchecked.values()].slice(0, 512);
    for (const point of current) unchecked.delete(pointKey(point));
    const live = new Set((await readLive(current.map(point => point.scriptPublicKey))).map(pointKey));
    const missing = current.filter(point => !live.has(pointKey(point))).slice(0, lookupBudget - lookups);
    lookups += missing.length;
    for (let offset = 0; offset < missing.length; offset += 8) {
      const batch = await Promise.allSettled(missing.slice(offset, offset + 8).map(point => readSpend(point)));
      for (const result of batch) {
        if (result.status !== 'fulfilled' || !result.value) continue;
        const { transaction } = result.value;
        if (seen.has(transaction.id)) continue;
        seen.add(transaction.id);
        recovered.push(result.value);
        for (const input of transaction.inputs) {
          const key = pointKey(input);
          spent.add(key);
          unchecked.delete(key);
        }
        addOutputs(transaction);
      }
    }
  }
  return recovered;
}

async function readSelectedCatalogBlock(rpc, blockHash) {
  const { block } = await rpc.getBlock({ hash: blockHash, includeTransactions: false });
  try {
    const verbose = block?.verboseData;
    if (verbose?.hash !== blockHash || verbose.isChainBlock !== true ||
        !hashPattern.test(verbose.selectedParentHash)) return null;
    return { block: blockHash, parent: verbose.selectedParentHash, score: BigInt(block.header.blueScore), position: null };
  } finally {
    block?.header?.free?.();
  }
}

async function indexerJson(response, maxBytes) {
  const text = await response.text();
  require(text.length <= maxBytes, 'D-Stablecoin history exceeds the indexer response limit.');
  return JSON.parse(text);
}

export async function readCatalogAcceptance(rpc, signed, previouslyAccepted, fetchImpl = globalThis.fetch) {
  const lookup = async (url, options) => {
    const response = await fetchImpl(url, options);
    if (response.ok) hint = await indexerJson(response.clone(), 16_000);
    return response;
  };
  let hint;
  for (let attempt = 0; ; attempt++) {
    try {
      const evidence = await acceptedDStablecoinTransaction(rpc, signed, lookup);
      require(evidence || !previouslyAccepted, 'The previously confirmed D-Stablecoin transaction could not be located.');
      return evidence;
    } catch (error) {
      if (attempt === 0 && error?.message === 'The Testnet-10 tip changed during verification. Check the saved request again.') continue;
      if (!historyPruned(error)) throw error;
      if (!previouslyAccepted) return null;
      if (hint?.transaction_id !== signed.id || hint.is_accepted !== true ||
          !hashPattern.test(hint.accepting_block_hash)) throw error;
      // It was confirmed before pruning. Verify that the accepting header is
      // still selected. Replay checks the saved bytes and current outputs.
      const receipt = await readSelectedCatalogBlock(rpc, hint.accepting_block_hash);
      if (!receipt) throw error;
      return receipt;
    }
  }
}

function archivedTransaction(raw, hint, previous) {
  const { transaction_id: id, version, subnetwork_id: subnetworkId, payload, inputs, outputs } = raw;
  require(id === hint.transaction_id && raw.accepting_block_hash === hint.accepting_block_hash &&
    raw.is_accepted === true && version === 1 && subnetworkId === nativeSubnetwork &&
    (payload == null || typeof payload === 'string' && hex.test(payload)) &&
    Array.isArray(inputs) && inputs.length > 0 && inputs.length <= 256 &&
    Array.isArray(outputs) && outputs.length > 0 && outputs.length <= 256,
  'The archived D-Stablecoin transaction is incomplete.');

  const transaction = { id, version, subnetworkId, payload: payload ?? '',
    lockTime: '0', gas: '0', storageMass: '0',
    inputs: inputs.map((input, index) => {
      const { previous_outpoint_hash, previous_outpoint_index, signature_script, sig_op_count, compute_budget } = input;
      require(input.index === index && hashPattern.test(previous_outpoint_hash) &&
        outputIndex.test(previous_outpoint_index) && u32(Number(previous_outpoint_index)) &&
        (signature_script == null || typeof signature_script === 'string' && hex.test(signature_script)) &&
        u32(sig_op_count ?? 0) && u32(compute_budget ?? 0), 'The archived D-Stablecoin input is incomplete.');
      return { transactionId: previous_outpoint_hash, index: Number(previous_outpoint_index), sequence: '0',
        signatureScript: signature_script ?? '', sigOpCount: sig_op_count ?? 0, computeBudget: compute_budget ?? 0 };
    }),
    outputs: outputs.map((output, index) => {
      const { amount, script_public_key, covenant_id, covenant_authorizing_input } = output;
      require(output.index === index && Number.isSafeInteger(amount) && amount > 0 &&
        typeof script_public_key === 'string' && hex.test(script_public_key) &&
        (covenant_id == null ? covenant_authorizing_input == null
          : hashPattern.test(covenant_id) && u32(covenant_authorizing_input)), 'The archived D-Stablecoin output is incomplete.');
      return { value: String(amount), scriptPublicKey: '0000' + script_public_key,
        covenant: covenant_id == null ? null : { covenantId: covenant_id, authorizingInput: covenant_authorizing_input } };
    }),
  };
  require(!previous || transaction.inputs.some(input => input.transactionId === previous.transactionId && input.index === previous.index),
    'The archived D-Stablecoin transaction spends a different output.');
  return transaction;
}

export async function readCatalogGenesis(k, rpc, family, verifyTransactionId, fetchImpl = globalThis.fetch) {
  const { transactionId, block } = family;
  try {
    const found = await readSelectedTransaction(rpc, transactionId, block, (tx, evidence) => ({
      ...evidence, transaction: {
        id: transactionId, version: tx.version, subnetworkId: tx.subnetworkId, payload: tx.payload,
        lockTime: String(tx.lockTime), gas: String(tx.gas), storageMass: String(tx.storageMass),
        inputs: tx.inputs.map(({ previousOutpoint, sequence, signatureScript, sigOpCount, computeBudget }) =>
          ({ ...previousOutpoint, sequence: String(sequence), signatureScript, sigOpCount, computeBudget })),
        outputs: tx.outputs.map(({ value, scriptPublicKey, covenant }) =>
          ({ value: String(value), scriptPublicKey, covenant: covenant ?? null })),
      },
    }));
    if (found) verifyTransactionId(k, found.transaction);
    return found;
  } catch (error) {
    if (!isDStablecoinHistoryPruned(error)) throw error;
  }
  const evidence = await readSelectedCatalogBlock(rpc, block);
  if (!evidence) return null;
  const response = await fetchImpl('https://api-tn10.kaspa.org/transactions/' + transactionId + '?inputs=true&outputs=true',
    { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(6000) });
  if (!response.ok) return null;
  const transaction = archivedTransaction(await indexerJson(response, 480_000),
    { transaction_id: transactionId, accepting_block_hash: block });
  verifyTransactionId(k, transaction);
  return { ...evidence, transaction, needsProof: true };
}

export async function readCatalogIndexedSpend(k, rpc, previous, verifyTransactionId, fetchImpl = globalThis.fetch) {
  let hints;
  try {
    return await readDStablecoinIndexedSpend(k, rpc, previous, async (url, options) => {
      const response = await fetchImpl(url, options);
      if (response.ok) hints = await indexerJson(response.clone(), 480_000);
      return response;
    });
  } catch (error) {
    if (!historyPruned(error) || !Array.isArray(hints)) throw error;
  }
  const candidates = hints.filter(hint => hint?.is_accepted === true && hashPattern.test(hint.transaction_id) &&
    hashPattern.test(hint.accepting_block_hash) && Array.isArray(hint.inputs) &&
    hint.inputs.some(input => input.previous_outpoint_hash === previous.transactionId &&
      String(input.previous_outpoint_index) === String(previous.index)));
  for (const hint of candidates.slice(0, 3)) {
    const receipt = await readSelectedCatalogBlock(rpc, hint.accepting_block_hash);
    if (!receipt) continue;
    const response = await fetchImpl('https://api-tn10.kaspa.org/transactions/' + hint.transaction_id + '?inputs=true&outputs=true',
      { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(6000) });
    if (!response.ok) continue;
    // The indexer omits some wire fields. Use the pilot's standard values, and
    // only retain candidates that reconstruct the exact consensus transaction ID.
    const transaction = archivedTransaction(await indexerJson(response, 480_000), hint, previous);
    verifyTransactionId(k, transaction);
    return { ...receipt, transaction, needsProof: true };
  }
  return null;
}

export function assertCatalogArchiveProof(rows, accepted, liveTransactionIds) {
  const candidates = rows.filter(row => accepted.has(row.tx.id));
  if (!candidates.some(row => row.needsProof)) return;
  const byId = new Map(candidates.map(row => [row.tx.id, row.tx]));
  const verified = new Set(liveTransactionIds);
  for (const row of candidates) if (!row.needsProof) verified.add(row.tx.id);
  // A verified descendant proves its exact input transaction. An archived
  // indexer claim alone cannot prove either a historical spend or a balance.
  const pending = [...verified];
  while (pending.length) {
    for (const input of byId.get(pending.pop())?.inputs ?? []) {
      if (verified.has(input.transactionId) || !byId.has(input.transactionId)) continue;
      verified.add(input.transactionId);
      pending.push(input.transactionId);
    }
  }
  require(candidates.every(row => !row.needsProof || verified.has(row.tx.id)),
    'An archived D-Stablecoin spend has no accepted descendant or live output.');
}

export function orderCatalogTransactions(transactions) {
  const rows = [...transactions.values()];
  rows.sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER));
  if (rows.every(row => row.position !== null)) return rows.map(row => row.tx);
  // An archived journal entry has lost its within-block position. Its exact
  // input outpoints preserve the dependency order for covenant replay.
  const result = [], visiting = new Set(), visited = new Set();
  function visit(row) {
    const { id, inputs } = row.tx;
    if (visited.has(id)) return;
    if (visiting.has(id)) throw Error('Cyclic catalog transaction history.');
    visiting.add(id);
    for (const input of inputs) {
      const parent = transactions.get(input.transactionId);
      if (parent) visit(parent);
    }
    visiting.delete(id);
    visited.add(id);
    result.push(row.tx);
  }
  for (const row of rows) visit(row);
  return result;
}
