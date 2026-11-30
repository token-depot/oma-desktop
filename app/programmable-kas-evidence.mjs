import { PROGRAMMABLE_KAS_DAA_MAX, PROGRAMMABLE_KAS_MAINNET_ACTIVATION_DAA, PROGRAMMABLE_KAS_PROFILE,
  PROGRAMMABLE_KAS_ESCROW_REFUND, PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY,
  PROGRAMMABLE_KAS_RELATIVE_DAA_MAX, PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK,
  programmableKasHasAbsoluteTimeLock, programmableKasHasRoleTimedRelease, programmableKasNetworkId, programmableKasRelativeTargetDaa,
  programmableKasRoleRequiresDaa, programmableKasRoleTimedReleaseRole, verifyProgrammableKasResult } from './programmable-kas-request.mjs';
import { savedTransaction } from './transaction-recovery.mjs';

const HASH = /^[0-9a-f]{64}$/;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_HISTORY_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_HISTORY_BYTES = 1024;
const MAX_ARCHIVE_MEMPOOL_ENTRIES = 10000;
const MAX_ARCHIVE_MEMPOOL_INPUTS = 100000;

function networkName(network) {
  return programmableKasNetworkId(network) === 'mainnet' ? 'Mainnet' : 'Testnet-10';
}

function historyUrl(network, transactionId) {
  const host = programmableKasNetworkId(network) === 'mainnet' ? 'api.kaspa.org' : 'api-tn10.kaspa.org';
  return `https://${host}/transactions/${transactionId}`;
}

function exactInteger(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  const text = String(value);
  if (!DECIMAL.test(text) || text.length > 20 || BigInt(text) > MAX_UINT64) return null;
  return text;
}

export function requireProgrammableKasDaa({ stage, targetDaa, virtualDaaScore, policy, network = 'testnet' }) {
  const name = networkName(network);
  const label = policy === PROGRAMMABLE_KAS_ESCROW_REFUND ? 'Escrow / Refund'
    : policy === PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY ? 'Owner Release + Delayed Recovery' : 'Absolute Time Lock';
  if (!['lock', 'release'].includes(stage) || typeof targetDaa !== 'string' ||
      !/^[1-9][0-9]{0,11}$/.test(targetDaa) || BigInt(targetDaa) > PROGRAMMABLE_KAS_DAA_MAX)
    throw Error(`Invalid ${label} DAA target.`);
  if (typeof virtualDaaScore !== 'bigint' || virtualDaaScore < 0n || virtualDaaScore > MAX_UINT64)
    throw Error(`The current ${name} DAA score is unavailable for target ${targetDaa}.`);
  const target = BigInt(targetDaa);
  if (stage === 'lock' && virtualDaaScore >= target)
    throw Error(`The ${label} target DAA ${targetDaa} has been reached. Current DAA is ${virtualDaaScore}.`);
  if (stage === 'release' && virtualDaaScore <= target)
    throw Error(`The ${label} release needs a DAA above ${targetDaa}. Current DAA is ${virtualDaaScore}.`);
  return virtualDaaScore.toString();
}

export function programmableKasRelativeDaa({ delayDaa, sourceDaa, virtualDaaScore, network = 'testnet' }) {
  const name = networkName(network);
  let targetDaa;
  try { targetDaa = programmableKasRelativeTargetDaa(sourceDaa, delayDaa); }
  catch { throw Error('Invalid Relative Sequence Lock source DAA or delay.'); }
  if (typeof virtualDaaScore !== 'bigint' || virtualDaaScore < 0n || virtualDaaScore > PROGRAMMABLE_KAS_RELATIVE_DAA_MAX)
    throw Error(`The current ${name} DAA score is unavailable for target ${targetDaa}.`);
  return { currentDaa: virtualDaaScore.toString(), sourceDaa, targetDaa, mature: virtualDaaScore >= BigInt(targetDaa) };
}

export function requireProgrammableKasRelativeDaa(input) {
  const { currentDaa, sourceDaa, targetDaa, mature } = programmableKasRelativeDaa(input);
  if (!mature) throw Error(`The Relative Sequence Lock release needs DAA ${targetDaa} or later. Current DAA is ${currentDaa}.`);
  return { currentDaa, sourceDaa, targetDaa };
}

async function bounded(work) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Programmable KAS evidence lookup timed out.')), 6000);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

function outpointOf(reference) {
  const point = reference.outpoint;
  try { return { transactionId: point.transactionId, index: point.index }; }
  finally { point.free(); }
}

function fullEntryMatches(k, reference, expected) {
  if (!(reference instanceof k.UtxoEntryReference)) return false;
  const entry = reference.entry;
  const script = reference.scriptPublicKey;
  let covenant;
  try {
    if (!(entry instanceof k.UtxoEntry)) return false;
    covenant = entry.covenantId;
    const daa = exactInteger(reference.blockDaaScore);
    const spk = script.toJSON();
    const id = covenant === undefined ? null : String(covenant);
    return reference.isCoinbase === false && daa !== null &&
      exactInteger(reference.amount) === expected.amount &&
      spk.version === expected.script.version && spk.script === expected.script.script &&
      (id === null || HASH.test(id)) && id === expected.covenantId &&
      (expected.blockDaaScore === undefined || daa === expected.blockDaaScore);
  } finally { covenant?.free(); script.free(); entry.free(); }
}

async function useIndexedEntries(k, rpc, network, addresses, compare) {
  const networkId = programmableKasNetworkId(network);
  const name = networkName(network);
  return bounded(async () => {
    const [infoResult, syncResult, responseResult] = await Promise.allSettled([
      rpc.getServerInfo(), rpc.getSyncStatus(), rpc.getUtxosByAddresses({ addresses }),
    ]);
    const info = infoResult.value, sync = syncResult.value, entries = responseResult.value?.entries;
    try {
      if (info?.networkId !== networkId || info.isSynced !== true || info.hasUtxoIndex !== true ||
          sync?.isSynced !== true || !Array.isArray(entries) || entries.length > 10000)
        throw Error(`${name} indexed node is unavailable.`);
      if (network === 'mainnet' && (typeof info.virtualDaaScore !== 'bigint' ||
          info.virtualDaaScore < PROGRAMMABLE_KAS_MAINNET_ACTIVATION_DAA || info.virtualDaaScore > MAX_UINT64))
        throw Error('Mainnet Toccata activation could not be verified on the indexed node.');
      const matches = new Map();
      for (const reference of entries) {
        if (!(reference instanceof k.UtxoEntryReference)) throw Error(`Unexpected ${name} indexed entry.`);
        const point = outpointOf(reference);
        if (!HASH.test(point.transactionId) || !Number.isSafeInteger(point.index) || point.index < 0)
          throw Error(`Invalid ${name} indexed outpoint.`);
        const key = `${point.transactionId}:${point.index}`;
        if (matches.has(key)) throw Error(`Ambiguous ${name} indexed outpoint.`);
        matches.set(key, reference);
      }
      return compare(matches, info);
    } finally {
      if (Array.isArray(entries)) {
        for (const reference of new Set(entries)) if (reference instanceof k.UtxoEntryReference) reference.free();
      }
    }
  });
}

function requireIndexedFundingInput(k, matches, input, reviewedUtxo) {
  const evidence = matches.get(`${input.transactionId}:${input.index}`);
  if (!reviewedUtxo.scriptPublicKey.startsWith('0000') || !fullEntryMatches(k, evidence, {
    amount: input.amount,
    script: { version: 0, script: reviewedUtxo.scriptPublicKey.slice(4) },
    covenantId: reviewedUtxo.covenantId,
    blockDaaScore: reviewedUtxo.blockDaaScore,
  })) throw Error('A Programmable KAS input is spent or differs from the reviewed transaction.');
}

// The portable request verifier fully validates the signed lock receipt and
// recomputes its genesis. This live check independently proves the exact
// resulting outpoint exists and is unspent on the selected network immediately before
// approval, after approval, and again when the website receives the result.
export async function requireProgrammableKasInputs({ k, rpc, request, review }) {
  const network = request.network;
  programmableKasNetworkId(network);
  if (request.profile !== PROGRAMMABLE_KAS_PROFILE || review.network !== network ||
      !['lock', 'release'].includes(request.stage)) throw Error('Invalid Programmable KAS evidence scope.');
  const { safe, inputs } = savedTransaction(k, request.transactions[0], network);
  if (safe.id !== review.transactionId || inputs.length !== review.inputCount || inputs.length < 1)
    throw Error('Programmable KAS evidence differs from the reviewed transaction.');
  if (request.stage === 'release' && (inputs.length !== 1 || inputs[0].index !== 0 ||
      inputs[0].transactionId !== review.lockTransactionId || inputs[0].address !== review.lockedAddress ||
      safe.inputs[0].utxo.covenantId !== review.covenantId))
    throw Error('Programmable KAS source differs from the lock receipt.');
  const roleTimed = programmableKasHasRoleTimedRelease(request.policy);
  const absolute = programmableKasHasAbsoluteTimeLock(request.policy);
  const relative = request.policy === PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK;
  const relativeRelease = relative && request.stage === 'release';
  if ((absolute || roleTimed) && (review.policy !== request.policy || review.stage !== request.stage ||
      review.startDaa !== request.startDaa || review.delayDaa !== request.delayDaa || review.targetDaa !== request.targetDaa))
    throw Error('The committed DAA differs from the reviewed request.');
  let releaseRequiresDaa = false;
  if (roleTimed) {
    const participantField = request.policy === PROGRAMMABLE_KAS_ESCROW_REFUND ? 'sellerAddress' : 'recoveryAddress';
    const participant = request[participantField];
    const release = request.stage === 'release';
    const role = release ? programmableKasRoleTimedReleaseRole(request.policy, request.ownerAddress, participant, request.source) : null;
    releaseRequiresDaa = programmableKasRoleRequiresDaa(role);
    if ((release && !role) || review.releaseRole !== role || review.releaseRequiresDaa !== releaseRequiresDaa ||
        review.source !== request.source || review.ownerAddress !== request.ownerAddress || review[participantField] !== participant)
      throw Error('The release timing differs from the reviewed role.');
  }
  const timed = absolute || (roleTimed && (request.stage === 'lock' || releaseRequiresDaa));
  if (relative && (review.policy !== request.policy || review.stage !== request.stage || review.delayDaa !== request.delayDaa ||
      (relativeRelease ? review.sourceDaa !== safe.inputs[0].utxo.blockDaaScore ||
        review.targetDaa !== programmableKasRelativeTargetDaa(review.sourceDaa, request.delayDaa) :
        review.sourceDaa !== null || review.targetDaa !== null)))
    throw Error('The Relative Sequence Lock age differs from the reviewed request.');
  const addresses = [...new Set(inputs.map(input => input.address))];
  return useIndexedEntries(k, rpc, network, addresses, (matches, info) => {
    const currentDaa = timed
      ? requireProgrammableKasDaa({ stage: request.stage, targetDaa: review.targetDaa,
        virtualDaaScore: info.virtualDaaScore, policy: request.policy, network })
      : null;
    for (const [index, input] of inputs.entries()) {
      const utxo = safe.inputs[index].utxo;
      const evidence = matches.get(`${input.transactionId}:${input.index}`);
      if (relativeRelease && evidence instanceof k.UtxoEntryReference && exactInteger(evidence.blockDaaScore) !== review.sourceDaa)
        throw Error('The protected output confirmation DAA changed. Build a new release from the lock receipt.');
      requireIndexedFundingInput(k, matches, input, utxo);
    }
    if (timed) return { currentDaa };
    if (relativeRelease) return requireProgrammableKasRelativeDaa({
      delayDaa: review.delayDaa, sourceDaa: review.sourceDaa, virtualDaaScore: info.virtualDaaScore, network,
    });
  });
}

export function acceptedProgrammableKasRecordMatches(record, { safe, inputs, outputs }) {
  if (record?.transaction_id !== safe.id || record.is_accepted !== true ||
      !HASH.test(record.accepting_block_hash) || record.version !== 1 || safe.version !== 1 ||
      record.subnetwork_id !== safe.subnetworkId || !(record.payload === safe.payload ||
        (record.payload === null && safe.payload === '')) ||
      !Array.isArray(record.inputs) || record.inputs.length !== inputs.length ||
      !Array.isArray(record.outputs) || record.outputs.length !== outputs.length) return false;
  const byInput = new Map(record.inputs.map(input => [input?.index, input]));
  const byOutput = new Map(record.outputs.map(output => [output?.index, output]));
  if (byInput.size !== inputs.length || byOutput.size !== outputs.length) return false;
  return inputs.every((input, index) => {
    const found = byInput.get(index);
    const expected = safe.inputs[index];
    return found?.transaction_id === safe.id && found.previous_outpoint_hash === input.transactionId &&
      exactInteger(found.previous_outpoint_index) === String(input.index) &&
      found.signature_script === expected.signatureScript &&
      (found.sig_op_count === null ? expected.sigOpCount === 0 : exactInteger(found.sig_op_count) === String(expected.sigOpCount)) &&
      exactInteger(found.compute_budget) === String(expected.computeBudget) &&
      found.covenant_id === expected.utxo.covenantId;
  }) && outputs.every(output => {
    const found = byOutput.get(output.index);
    const covenant = safe.outputs[output.index].covenant;
    return found?.transaction_id === safe.id && exactInteger(found.amount) === output.amount &&
      found.script_public_key === output.script.script && found.script_public_key_address === output.address &&
      found.covenant_id === (covenant?.covenantId ?? null) &&
      found.covenant_authorizing_input === (covenant?.authorizingInput ?? null);
  });
}

async function readHistoryJson(response, maxBytes) {
  const data = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > maxBytes) throw Error('Programmable KAS history response is too large.');
    data.push(Buffer.from(bytes));
  }
  return JSON.parse(Buffer.concat(data).toString('utf8'));
}

async function fetchHistory(fetchImpl, network, transactionId) {
  const response = await fetchImpl(historyUrl(network, transactionId), {
    method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit',
    redirect: 'error', signal: AbortSignal.timeout(6000),
  });
  if (!response.ok || !response.body) return null;
  return readHistoryJson(response, MAX_HISTORY_BYTES);
}

async function requireArchiveMempoolAbsence(rpc, network, transactionId, fundingInputs) {
  const name = networkName(network);
  const response = await bounded(() => rpc.getMempoolEntries({ includeOrphanPool: true, filterTransactionPool: false }));
  const entries = response?.mempoolEntries;
  if (!Array.isArray(entries) || entries.length > MAX_ARCHIVE_MEMPOOL_ENTRIES)
    throw Error(`${name} mempool evidence is unavailable or incomplete.`);
  const funding = new Set(fundingInputs.map(input => `${input.transactionId}:${input.index}`));
  let totalInputs = 0;
  for (const entry of entries) {
    const transaction = entry?.transaction;
    const id = transaction?.verboseData?.transactionId;
    if (!HASH.test(id) || typeof entry.is_orphan !== 'boolean' || !Array.isArray(transaction.inputs) || !transaction.inputs.length)
      throw Error(`${name} returned an incomplete mempool entry.`);
    if (id === transactionId) throw Error(`The signed lock is still in the ${name} mempool.`);
    totalInputs += transaction.inputs.length;
    if (totalInputs > MAX_ARCHIVE_MEMPOOL_INPUTS) throw Error(`${name} mempool evidence exceeds the archive check limit.`);
    for (const input of transaction.inputs) {
      const point = input?.previousOutpoint;
      if (!HASH.test(point?.transactionId) || !Number.isSafeInteger(point?.index) || point.index < 0 || point.index > 0xffffffff)
        throw Error(`${name} returned an incomplete mempool input.`);
      if (funding.has(`${point.transactionId}:${point.index}`))
        throw Error(`A funding input is already used by a ${name} mempool transaction.`);
    }
  }
}

export async function verifyProgrammableKasExpiredLockArchive({ k, rpc, request, result, fetchImpl = globalThis.fetch }) {
  if (request?.profile !== PROGRAMMABLE_KAS_PROFILE || request.stage !== 'lock' ||
      request.policy !== PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY)
    throw Error('Only an Owner Release + Delayed Recovery lock can use this archive check.');
  await verifyProgrammableKasResult(k, request, result);
  const network = request.network;
  const name = networkName(network);
  const { safe, inputs, outputs } = savedTransaction(k, result.transactions[0], network);
  const transactionId = safe.id;
  const targetDaa = request.targetDaa;
  await bounded(async () => {
    const url = historyUrl(network, transactionId);
    const response = await fetchImpl(url, {
      method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit', cache: 'no-store',
      redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    const absent = `${name} history does not explicitly report this signed lock as absent.`;
    const contentType = response?.headers?.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (response?.status !== 404 || response.ok !== false || response.redirected === true ||
        (response.url && response.url !== url) || contentType !== 'application/json' || !response.body)
      throw Error(absent);
    const record = await readHistoryJson(response, MAX_ARCHIVE_HISTORY_BYTES);
    if (record?.detail !== 'Transaction not found' || Object.keys(record).length !== 1) throw Error(absent);
  });
  const addresses = [...new Set([...inputs, ...outputs].map(entry => entry.address))];
  const currentDaa = await useIndexedEntries(k, rpc, network, addresses, (matches, info) => {
    const score = info.virtualDaaScore;
    if (typeof score !== 'bigint' || score < 0n || score > MAX_UINT64)
      throw Error(`The current ${name} DAA score is unavailable.`);
    if (score < BigInt(targetDaa)) throw Error('The signed lock target DAA has not been reached.');
    for (const [index, input] of inputs.entries()) requireIndexedFundingInput(k, matches, input, safe.inputs[index].utxo);
    if (outputs.some(output => matches.has(`${transactionId}:${output.index}`)))
      throw Error(`${name} already indexes an output from this signed lock.`);
    return score.toString();
  });
  await requireArchiveMempoolAbsence(rpc, network, transactionId, inputs);
  return { status: 'expired-unsubmitted', transactionId, targetDaa, currentDaa };
}

export async function verifyProgrammableKasCompetingRelease({ k, request, result, winnerTransactionId, fetchImpl = globalThis.fetch }) {
  if (request.stage !== 'release' || !HASH.test(winnerTransactionId) ||
      !(programmableKasHasRoleTimedRelease(request.policy) || request.policy === 'immediate-recovery')) return false;
  await verifyProgrammableKasResult(k, request, result);
  const { safe, inputs } = savedTransaction(k, result.transactions[0], request.network);
  if (safe.id === winnerTransactionId || inputs.length !== 1) return false;
  const [protectedInput] = inputs;
  const record = await bounded(() => fetchHistory(fetchImpl, request.network, winnerTransactionId));
  return record?.transaction_id === winnerTransactionId && record.is_accepted === true &&
    HASH.test(record.accepting_block_hash) && Array.isArray(record.inputs) &&
    record.inputs.some(input => input?.transaction_id === winnerTransactionId &&
      input.previous_outpoint_hash === protectedInput.transactionId &&
      exactInteger(input.previous_outpoint_index) === String(protectedInput.index));
}

// A reply, absence, or a spent input never establishes acceptance. A synced
// node may prove the primary output while history catches up. Exact historical
// evidence remains available after that output has itself been spent.
/** Reconcile locally signed locks with the selected network's current UTXO index. */
export async function readLiveProgrammableKasLocks({ k, network, rows, getRpc }) {
  const locks = new Map();
  let incomplete = false;
  for (const { request, result } of rows) {
    try {
      await verifyProgrammableKasResult(k, request, result);
      const { safe, outputs } = savedTransaction(k, result.transactions[0], network);
      const [output] = outputs;
      locks.set(safe.id + ':0', {
        policy: request.policy, output, covenantId: safe.outputs[0].covenant?.covenantId ?? null,
      });
    } catch {
      incomplete = true;
    }
  }
  if (!locks.size) return { rows: [], incomplete };

  const addresses = [...new Set([...locks.values()].map(lock => lock.output.address))];
  const rpc = await getRpc();
  const live = await useIndexedEntries(k, rpc, network, addresses, matches => [...locks].flatMap(([point, lock]) => {
    const entry = matches.get(point);
    if (!entry) return [];
    const { amount, script } = lock.output;
    if (!fullEntryMatches(k, entry, { amount, script, covenantId: lock.covenantId })) {
      incomplete = true;
      return [];
    }
    return [{ outpoint: point, policy: lock.policy, amountSompi: amount }];
  }));
  return { rows: live, incomplete };
}

export async function reconcileProgrammableKas({ k, rpc, request, result, fetchImpl = globalThis.fetch }) {
  if (request.profile !== PROGRAMMABLE_KAS_PROFILE)
    throw Error('Invalid Programmable KAS evidence scope.');
  await verifyProgrammableKasResult(k, request, result);
  const network = request.network;
  const facts = savedTransaction(k, result.transactions[0], network);
  const transactionId = facts.safe.id;
  if (rpc) {
    try {
      const output = facts.outputs[0];
      const matches = await useIndexedEntries(k, rpc, network, [output.address], entries =>
        fullEntryMatches(k, entries.get(`${transactionId}:0`), {
          script: output.script, amount: output.amount,
          covenantId: facts.safe.outputs[0].covenant?.covenantId ?? null,
        }));
      if (matches) return { status: 'accepted', source: 'rpc-utxo', transactionId };
    } catch { /* Check exact public history separately. */ }
  }
  try {
    const record = await bounded(() => fetchHistory(fetchImpl, network, transactionId));
    if (acceptedProgrammableKasRecordMatches(record, facts))
      return { status: 'accepted', source: 'https-indexer', transactionId };
  } catch { /* Retain immutable signed bytes and leave acceptance unresolved. */ }
  return { status: 'unknown', reason: 'programmable_kas_acceptance_unresolved', transactionId };
}
