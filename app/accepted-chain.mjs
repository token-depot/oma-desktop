const blockHash = /^[a-f0-9]{64}$/;
const u32 = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function uint64(value) {
  assert(typeof value === 'bigint' && value >= 0n && value <= 0xffffffffffffffffn,
    'Accepted transaction is missing a complete numeric field.');
  return value.toString();
}

function normalizeAcceptedTransaction(tx) {
  const id = tx.verboseData?.transactionId;
  assert(blockHash.test(id) && u32(tx.version) && Array.isArray(tx.inputs) && Array.isArray(tx.outputs) &&
    typeof tx.payload === 'string' && typeof tx.subnetworkId === 'string', 'Testnet RPC omitted full transaction data.');
  return {
    id,
    version: tx.version,
    lockTime: uint64(tx.lockTime),
    gas: uint64(tx.gas),
    storageMass: uint64(tx.storageMass),
    payload: tx.payload,
    subnetworkId: tx.subnetworkId,
    inputs: tx.inputs.map(input => {
      const outpoint = input.previousOutpoint;
      assert(blockHash.test(outpoint?.transactionId) && u32(outpoint.index) &&
        u32(input.sigOpCount) && u32(input.computeBudget) && typeof input.signatureScript === 'string',
        'Testnet RPC omitted full input data.');
      return {
        transactionId: outpoint.transactionId,
        index: outpoint.index,
        sequence: uint64(input.sequence),
        signatureScript: input.signatureScript,
        sigOpCount: input.sigOpCount,
        computeBudget: input.computeBudget,
      };
    }),
    outputs: tx.outputs.map(output => {
      const { scriptPublicKey, covenant } = output;
      assert(typeof scriptPublicKey === 'string' &&
        (covenant == null || (u32(covenant.authorizingInput) && blockHash.test(covenant.covenantId))),
        'Testnet RPC omitted full output data.');
      return { value: uint64(output.value), scriptPublicKey, covenant: covenant ?? null };
    }),
  };
}

export function verifyAcceptedTransactionId(k, tx) {
  const decoded = new k.Transaction({
    version: tx.version,
    lockTime: BigInt(tx.lockTime),
    gas: BigInt(tx.gas),
    storageMass: BigInt(tx.storageMass),
    payload: tx.payload,
    subnetworkId: tx.subnetworkId,
    inputs: tx.inputs.map(({ transactionId, index, sequence, signatureScript, sigOpCount, computeBudget }) => ({
      previousOutpoint: { transactionId, index },
      sequence: BigInt(sequence),
      signatureScript,
      sigOpCount,
      computeBudget,
    })),
    outputs: tx.outputs.map(({ value, scriptPublicKey, covenant }) => ({
      value: BigInt(value), scriptPublicKey, ...(covenant ? { covenant } : {}),
    })),
  });
  try {
    decoded.finalize();
    assert(decoded.id === tx.id, 'Accepted transaction fields do not match its reported ID.');
  } finally {
    decoded.free();
  }
}

export function requireTestnet10(info) {
  assert(info.networkId === 'testnet-10' && info.isSynced === true, 'A synced Testnet-10 node is required.');
}

export async function readAcceptedPage(rpc, startHash) {
  assert(blockHash.test(startHash), 'Invalid accepted-chain starting block.');
  const { addedChainBlockHashes, removedChainBlockHashes, chainBlockAcceptedTransactions } =
    await rpc.getVirtualChainFromBlockV2({ startHash, dataVerbosityLevel: 'Full', minConfirmationCount: 0n });
  try {
    assert(Array.isArray(addedChainBlockHashes) && Array.isArray(removedChainBlockHashes) &&
      Array.isArray(chainBlockAcceptedTransactions) &&
      addedChainBlockHashes.length === chainBlockAcceptedTransactions.length,
    'Node did not return all requested accepted-chain batches.');
    assert(removedChainBlockHashes.length === 0, 'Accepted chain changed. Replay from a stable anchor.');
    return chainBlockAcceptedTransactions.map(({ chainBlockHeader, acceptedTransactions }, index) => {
      const hash = addedChainBlockHashes[index];
      assert(blockHash.test(hash) && chainBlockHeader?.hash === hash && Array.isArray(acceptedTransactions),
        'Accepted transaction batch does not match its selected-chain block.');
      return { hash, transactions: acceptedTransactions.map(normalizeAcceptedTransaction) };
    });
  } finally {
    if (Array.isArray(chainBlockAcceptedTransactions)) {
      for (const batch of chainBlockAcceptedTransactions) batch.chainBlockHeader?.free?.();
    }
  }
}

/** Return a complete selected-chain window through a sink observed before the read. */
export async function readAcceptedWindow(rpc, startHash, { maxPages = 8 } = {}) {
  requireTestnet10(await rpc.getServerInfo());
  const { sink } = await rpc.getSink();
  assert(blockHash.test(sink) && blockHash.test(startHash) && Number.isInteger(maxPages) && maxPages > 0,
    'A valid selected-chain window is required.');
  const blocks = [];
  let cursor = startHash;
  const seen = new Set([startHash]);
  for (let page = 0; cursor !== sink && page < maxPages; page++) {
    const incremental = await readAcceptedPage(rpc, cursor);
    if (incremental.length === 0) break;
    for (const block of incremental) {
      assert(!seen.has(block.hash), 'Node repeated an accepted-chain block.');
      seen.add(block.hash);
      blocks.push(block);
      if (block.hash === sink) return blocks;
    }
    cursor = incremental.at(-1).hash;
  }
  assert(cursor === sink, 'Could not recover the complete accepted window through the observed sink.');
  return blocks;
}
