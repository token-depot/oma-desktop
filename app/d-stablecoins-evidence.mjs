import { krakenDemoSource } from './d-stablecoins-demo-prices.mjs';
import {
  carrier, familyParameters, formatDStablecoinRaw, hashPattern, legacyDecimals, lockingScript,
  krakenQuoteSource, mainnetFallbackSource, networkId, number, precisionCommitment, program, require,
} from './d-stablecoins-program.mjs';
import { dStablecoinRulesFor, readDStablecoinGenesisPayload } from './d-stablecoins-family.mjs';
import { familyFeed, familyFeedMarkets, familyFeedPriceDecimals, familyFeedSource, krakenMarkets } from './d-stablecoins-feeds.mjs';
import { usdFallbackSource } from './d-stablecoins-redeem-prices.mjs';
import { deriveGenesis, DK1_TESTNET_FAMILY, DKD1_TESTNET_FAMILY, LEGACY_DK1_TESTNET_FAMILY, dStablecoinSwapSymbol, D_STABLECOINS_WALLET_ORIGIN, isDStablecoinSwapStage } from './d-stablecoins-request.mjs';

const key = point => point.transactionId + ':' + point.index;

export async function readDStablecoinUtxos(k, rpc, scripts, network = networkId) {
  const addresses = [...new Set(scripts)].map(script => {
    const address = k.addressFromScriptPublicKey(script, network);
    try {
      require(address, 'The Testnet-10 input has no indexable address.');
      return address.toString();
    } finally {
      address?.free();
    }
  });
  const { entries } = await rpc.getUtxosByAddresses({ addresses });
  try {
    return entries.map(entry => {
      const point = entry.outpoint, spk = entry.scriptPublicKey, reference = entry.entry;
      const covenant = reference.covenantId;
      try {
        const { version, script } = spk.toJSON();
        return { transactionId: point.transactionId, index: point.index, utxo: {
          address: null, amount: String(entry.amount), scriptPublicKey: version.toString(16).padStart(4, '0') + script,
          blockDaaScore: String(reference.blockDaaScore), isCoinbase: reference.isCoinbase,
          covenantId: covenant?.toString() ?? null,
        }};
      } finally {
        covenant?.free();
        reference.free();
        spk.free();
        point.free();
      }
    });
  } finally {
    entries.forEach(entry => entry.free());
  }
}

async function readHeader(rpc, hash, { allowUnselected = false } = {}) {
  const { block } = await rpc.getBlock({ hash, includeTransactions: false });
  try {
    require(block.verboseData.hash === hash, 'The node returned a different quote anchor.');
    if (allowUnselected && !block.verboseData.isChainBlock) return null;
    require(block.verboseData.isChainBlock === true, 'A quote anchor was reorganized. Request a fresh quote.');
    return { commitment: block.header.acceptedIdMerkleRoot, score: BigInt(block.header.blueScore) };
  } finally {
    block.header?.free?.();
  }
}

async function readTip(rpc) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const tip = await readHeader(rpc, (await rpc.getSink()).sink, { allowUnselected: true });
    if (tip) return tip;
  }
  throw Error('The Testnet-10 tip changed during verification. Check the saved request again.');
}

export async function requireDStablecoinInputs(k, rpc, request, review, { checkMarketHead = false, acceptExpired = false } = {}) {
  require(request.network === 'testnet', 'Use a Testnet-10 wallet for the D-Stablecoin pilot.');
  const info = await rpc.getServerInfo();
  require(info.networkId === networkId && info.isSynced === true && info.hasUtxoIndex === true,
    'A synced, indexed Testnet-10 node is required.');
  const snapshots = review.prices;
  const market = checkMarketHead && snapshots ? snapshots.head : null;
  const scripts = review.transaction.inputs.map(input => input.utxo.scriptPublicKey);
  if (market) scripts.push(market.poolScript, market.quoteScript);
  const live = await readDStablecoinUtxos(k, rpc, scripts);
  const lookup = new Map(live.map(point => [key(point), point.utxo]));
  for (const input of review.transaction.inputs) {
    const confirmed = lookup.get(key(input));
    require(confirmed && Object.keys(input.utxo).every(name => confirmed[name] === input.utxo[name]),
      'A reviewed input has changed or is already spent.');
  }
  if (market) {
    const pool = lookup.get(market.id + ':0'), quote = lookup.get(market.id + ':1');
    require(pool && quote && pool.scriptPublicKey === market.poolScript && pool.amount === String(market.kas) &&
      quote.scriptPublicKey === market.quoteScript && quote.amount === String(market.quoteValue),
    'The KasPool head changed. Request a fresh quote.');
  }
  if (!snapshots) return { expired: false };
  if (request.quote?.source === krakenDemoSource) {
    const expired = Date.now() >= request.expiresAt;
    require(acceptExpired || !expired, 'The Kraken demo quote expired. Request a fresh quote.');
    return { expired };
  }
  const [current, ...observed] = await Promise.all([readTip(rpc), ...snapshots.opens.map(anchor => readHeader(rpc, anchor.block))]);
  require(observed.every((anchor, i) => anchor.commitment === snapshots.opens[i].commitment &&
    anchor.score === snapshots.opens[i].score),
  'The Testnet-10 anchor changed. Request a fresh quote.');
  require(current.score >= number(request.quote.approvalScore), 'The Testnet-10 tip is behind the quote approval anchor.');
  const expired = current.score >= snapshots.deadline;
  require(acceptExpired || !expired, 'The D-Stablecoin quote expired. Request a fresh quote.');
  return { expired };
}

export async function readSelectedTransaction(rpc, transactionId, blockHash, inspect, includeTime = false) {
  require(hashPattern.test(transactionId) && hashPattern.test(blockHash));
  const { block } = await rpc.getBlock({ hash: blockHash, includeTransactions: false });
  let parent, score, timestamp;
  try {
    if (block.verboseData.hash !== blockHash || !block.verboseData.isChainBlock) return null;
    parent = block.verboseData.selectedParentHash;
    score = BigInt(block.header.blueScore);
    if (includeTime) timestamp = Number(block.header.timestamp);
    require(hashPattern.test(parent));
  } finally {
    block.header?.free?.();
  }
  const tip = await readTip(rpc);
  const confirmations = tip.score - score - 1n;
  const page = await rpc.getVirtualChainFromBlockV2({ startHash: parent, dataVerbosityLevel: 'Full',
    minConfirmationCount: confirmations > 0n ? confirmations : 0n });
  try {
    if (page.removedChainBlockHashes.length || page.addedChainBlockHashes[0] !== blockHash) return null;
    const batch = page.chainBlockAcceptedTransactions[0];
    if (batch?.chainBlockHeader?.hash !== blockHash) return null;
    const position = batch.acceptedTransactions.findIndex(tx => tx.verboseData?.transactionId === transactionId);
    const accepted = batch.acceptedTransactions[position];
    if (!accepted || accepted.version !== 1) return null;
    return inspect(accepted, { block: blockHash, parent, score, position, ...(includeTime ? { timestamp } : {}) });
  } finally {
    page.chainBlockAcceptedTransactions.forEach(item => item.chainBlockHeader?.free?.());
  }
}

/** Use the indexer as a location hint. Only the selected Testnet node can confirm a saved transaction. */
export async function acceptedDStablecoinTransaction(rpc, signed, fetchImpl = globalThis.fetch) {
  require(hashPattern.test(signed.id));
  const response = await fetchImpl('https://api-tn10.kaspa.org/transactions/' + signed.id + '?inputs=false&outputs=false',
    { redirect: 'error', signal: AbortSignal.timeout(6000) });
  if (!response.ok) return null;
  const hint = await response.json();
  if (hint.transaction_id !== signed.id || hint.is_accepted !== true || !hashPattern.test(hint.accepting_block_hash)) return null;
  return readSelectedTransaction(rpc, signed.id, hint.accepting_block_hash, (accepted, receipt) => {
    if (accepted.payload !== signed.payload || accepted.inputs.length !== signed.inputs.length ||
        !accepted.inputs.every((item, i) => item.signatureScript === signed.inputs[i].signatureScript &&
          item.computeBudget === signed.inputs[i].computeBudget)) return null;
    return receipt;
  });
}

/** Find a missing covenant output's spender and verify it in the selected chain. */
export async function readDStablecoinIndexedSpend(k, rpc, previous, fetchImpl = globalThis.fetch) {
  const address = k.addressFromScriptPublicKey(previous.scriptPublicKey, networkId);
  if (!address) return null;
  let url;
  try {
    url = new URL('https://api-tn10.kaspa.org/addresses/' + address.toString() + '/full-transactions');
  } finally { address.free(); }
  url.search = 'limit=24&fields=transaction_id,is_accepted,accepting_block_hash,inputs';
  const response = await fetchImpl(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(6000) });
  if (!response.ok) return null;
  const text = await response.text();
  require(text.length <= 480_000);
  const hints = JSON.parse(text);
  require(Array.isArray(hints) && hints.length <= 24);
  const candidates = hints.filter(hint => hint?.is_accepted === true && hashPattern.test(hint.transaction_id) &&
    hashPattern.test(hint.accepting_block_hash) && Array.isArray(hint.inputs) && hint.inputs.some(input =>
      input.previous_outpoint_hash === previous.transactionId && String(input.previous_outpoint_index) === String(previous.index)));
  for (const hint of candidates.slice(0, 3)) {
    const verified = await readSelectedTransaction(rpc, hint.transaction_id, hint.accepting_block_hash, (accepted, receipt) => {
      if (!accepted.inputs.some(input => input.previousOutpoint?.transactionId === previous.transactionId &&
          input.previousOutpoint.index === previous.index)) return null;
      const inputs = accepted.inputs.map(({ previousOutpoint, sequence, sigOpCount, computeBudget, signatureScript }) =>
        ({ ...previousOutpoint, sequence: String(sequence), sigOpCount, computeBudget, signatureScript }));
      const outputs = accepted.outputs.map(({ value, scriptPublicKey, covenant }) =>
        ({ value: String(value), scriptPublicKey, covenant: covenant ?? null }));
      const { version, lockTime, gas, storageMass, subnetworkId, payload } = accepted;
      return { ...receipt, transaction: { id: hint.transaction_id, version, inputs, outputs,
        lockTime: String(lockTime), gas: String(gas), storageMass: String(storageMass), subnetworkId, payload } };
    });
    if (verified) return verified;
  }
  return null;
}

/** Release a saved expansion only after an exact input spent in a different accepted transaction. */
export async function hasAcceptedVaultExpansionConflict(k, rpc, signed, fetchImpl = globalThis.fetch) {
  const points = signed.inputs.map(input => ({
    transactionId: input.transactionId, index: input.index, scriptPublicKey: input.utxo.scriptPublicKey,
  }));
  const live = new Set((await readDStablecoinUtxos(k, rpc, points.map(point => point.scriptPublicKey))).map(key));
  for (const point of points.filter(point => !live.has(key(point)))) {
    const spend = await readDStablecoinIndexedSpend(k, rpc, point, fetchImpl);
    if (spend?.transaction.id && spend.transaction.id !== signed.id) return true;
  }
  return false;
}

export function isDStablecoinHistoryPruned(error) {
  return /the queried hash does not have retention root on its chain$/.test(error?.message ?? String(error));
}

/** Verify public family hints with the pinned genesis script and the selected chain. */
export async function readDStablecoinFamily(k, rpc, family) {
  const { transactionId, block, familyId, capRaw, decimals, familyVersion, feed } = family;
  const parameters = familyParameters(decimals === undefined ? undefined : precisionCommitment(decimals, familyVersion, feed));
  const cap = number(capRaw);
  require(hashPattern.test(familyId) && cap > 0n && cap <= parameters.maxSupplyRaw);
  const lock = lockingScript(k, program('Family', { max_supply: capRaw, remaining: capRaw, extension_commitment: parameters.commitment }));
  function inspectGenesis(accepted) {
    const out = accepted.outputs[0], previous = accepted.inputs[0]?.previousOutpoint;
    if (accepted.inputs.length !== 1 || accepted.outputs.length !== 2 || !previous ||
        String(out?.value) !== String(carrier) || out.scriptPublicKey !== lock ||
        out.covenant?.authorizingInput !== 0 || out.covenant?.covenantId !== familyId || accepted.outputs[1].covenant ||
        deriveGenesis(k, { transactionId: previous.transactionId, index: previous.index }, out) !== familyId) return null;
    const metadata = readDStablecoinGenesisPayload(accepted.payload, capRaw, parameters.version);
    if (metadata && (metadata.decimals !== parameters.decimals || metadata.feed !== parameters.feed)) return null;
    return { familyId, metadata };
  }
  try {
    return await readSelectedTransaction(rpc, transactionId, block, inspectGenesis);
  } catch (error) {
    const pinned = [
      [DK1_TESTNET_FAMILY, '6f4ea65cb5c93ecd47857139f2bf048f83db0ac56460bbbf025d0a352b90878a'],
      [LEGACY_DK1_TESTNET_FAMILY, 'd1d02c15962c3632a167dd6f6ade08242707db684063434ec767f188cea06299'],
      [DKD1_TESTNET_FAMILY, '8f60fc96b046d58e3a8a2f9b5cf87d49f667b204252146c54d92fd8790e13223'],
    ].find(([descriptor]) => Object.entries(descriptor).every(([key, value]) => family[key] === value));
    if (!isDStablecoinHistoryPruned(error) || !pinned) throw error;
    // The shipped swap-family deployment was verified before pruning. Recheck its
    // accepting header on the selected chain before reusing that identity.
    const { block: retained } = await rpc.getBlock({ hash: block, includeTransactions: false });
    try {
      if (retained.verboseData.hash !== block || retained.verboseData.isChainBlock !== true ||
          retained.header.acceptedIdMerkleRoot !== pinned[1]) return null;
      return { familyId, metadata: { name: 'DollarKAS', symbol: dStablecoinSwapSymbol(familyId), decimals, feed } };
    } finally { retained.header?.free?.(); }
  }
}

export function dStablecoinApprovalDetails(request, review, formatKas) {
  if (isDStablecoinSwapStage(request.stage)) {
    const { plan, listingExpiresAt } = request.terms;
    const symbol = dStablecoinSwapSymbol(plan.sale.familyId);
    const lock = request.stage === 'swap-lock', buy = request.stage === 'swap-buy';
    const outputs = review.transaction.outputs;
    const info = [
      'Testnet-10 · ' + (lock ? 'Lock' : buy ? 'Buy' : 'Refund') + ' ' + symbol,
      'Wallet: ' + request.source,
      'Family covenant ID: ' + review.family,
      symbol + ': ' + formatDStablecoinRaw(plan.sale.amountRaw, review.decimals),
    ];
    if (!lock) info.push('Offer lock: ' + plan.locked.transactionId);
    if (lock || buy) info.push((lock ? 'KAS ask: ' : 'Pay seller: ') + formatKas(plan.sale.kasPriceSompi) + ' KAS',
      'Seller address: ' + plan.sale.makerAddress,
      (lock ? 'Refund carrier locked: ' : 'Carrier returned to seller: ') + formatKas(plan.sale.authorityCarrierSompi) + ' KAS');
    if (lock && review.tokenChangeRaw !== '0') info.push(symbol + ' change: ' + formatDStablecoinRaw(review.tokenChangeRaw, review.decimals),
      'Change token carrier: ' + formatKas(outputs[2].value) + ' KAS');
    if (listingExpiresAt) info.push('Listing expires: ' + new Date(listingExpiresAt).toLocaleString());
    info.push('Token carrier: ' + formatKas(outputs[buy ? 1 : 0].value) + ' KAS',
      'Network fee: ' + formatKas(review.feeSompi) + ' KAS',
      (request.stage === 'swap-refund' ? 'Refund carrier returned: ' : 'Ordinary KAS change: ') + formatKas(review.changeSompi) + ' KAS',
      'Transaction ID: ' + review.transaction.id,
      'Approve to sign with the active wallet and submit this exact transaction on Testnet-10.');
    return { title: 'Review ' + symbol + ' Open Swap', message: info[0], detail: info.slice(1).join('\n') };
  }
  const operation = request.stage === 'add-collateral' ? 'add vault collateral' : request.stage.replaceAll('-', ' ');
  const quote = request.quote;
  const decimals = review.decimals ?? legacyDecimals;
  const info = [
    'Testnet-10',
    'Wallet: ' + request.source,
    'Family covenant ID: ' + review.family,
  ];
  if (request.stage === 'create-family' && request.terms.metadata) {
    const { name, symbol, decimals } = request.terms.metadata;
    if (request.terms.familyVersion === 6) info.push('Contract version: 6');
    info.push('Token name: ' + name, 'Ticker: ' + symbol, 'Decimals: ' + decimals);
  }
  if (review.vaultId) info.push('Vault ID: ' + review.vaultId);
  const selectedVault = request.terms.coins.find(coin => coin.role === 'Vault');
  if (selectedVault) info.push('Vault input: ' + key(selectedVault.point));
  if (request.terms.amountRaw !== '0') {
    info.push((request.stage === 'create-family' ? 'Family supply cap: ' : 'D-Stablecoins: ') +
      formatDStablecoinRaw(request.terms.amountRaw, decimals));
  }
  if (request.stage === 'create-family' && request.terms.metadata)
    info.push(...dStablecoinRulesFor(request.terms.familyVersion, request.terms.metadata.feed));
  if (request.terms.recipient) info.push('Recipient: ' + request.terms.recipient);
  if (request.stage === 'transfer' && request.origin === D_STABLECOINS_WALLET_ORIGIN) {
    info.push('Recipient token carrier: ' + formatKas(review.transaction.outputs[0].value) + ' KAS');
    if (review.holderChangeRaw !== '0') {
      info.push('Token change to your wallet: ' + formatDStablecoinRaw(review.holderChangeRaw, decimals),
        'Your token change carrier: ' + formatKas(review.transaction.outputs[1].value) + ' KAS');
    }
  }
  if (request.stage === 'mint-more') info.push(
    'KAS added to this vault: ' + formatKas(request.terms.reserveSompi) + ' KAS',
    'Vault reserve: ' + formatKas(String(number(selectedVault.point.utxo.amount) - carrier)) + ' → ' + formatKas(review.reserveSompi) + ' KAS',
    'Vault debt: ' + formatDStablecoinRaw(selectedVault.state.debt, decimals) + ' → ' + formatDStablecoinRaw(review.debtRaw, decimals) + ' tokens',
    'Collateral backing: ' + (review.backingBeforeBps === null ? 'no prior debt' : formatDStablecoinRaw(review.backingBeforeBps, 2) + '%') +
      ' → ' + formatDStablecoinRaw(review.backingAfterBps, 2) + '%');
  if (request.stage === 'add-collateral') info.push('KAS added to this vault: ' + formatKas(request.terms.reserveSompi) + ' KAS');
  if (['open-vault', 'redeem', 'add-collateral'].includes(request.stage)) info.push('Vault reserve after this action: ' + formatKas(review.reserveSompi) + ' KAS',
    'Vault debt after this action (base units): ' + review.debtRaw);
  const independent = quote?.source === usdFallbackSource;
  const priced = independent || quote?.source === familyFeedSource;
  const kraken = priced || quote?.source === krakenQuoteSource;
  if (request.stage === 'redeem') {
    if (kraken) info.push('Vault margin: ' + formatKas(selectedVault.state.margin) + ' KAS per token');
    const holders = request.terms.coins.filter(coin => coin.role === 'KCC20');
    if (holders.length > 1) info.push('Token outputs used: ' + holders.length);
    const total = holders.reduce((sum, coin) => sum + number(coin.state.amount), 0n);
    const carrierReturned = holders.slice(total > number(request.terms.amountRaw) ? 1 : 0)
      .reduce((sum, coin) => sum + number(coin.point.utxo.amount), 0n);
    info.push('Token carrier returned: ' + formatKas(String(carrierReturned)) + ' KAS');
  }
  if (review.payoutSompi !== '0') info.push('Vault payout: ' + formatKas(review.payoutSompi) + ' KAS');
  const payout = request.stage === 'redeem' ? number(review.payoutSompi) : 0n;
  let feeShare = '';
  let highRedemptionFee = false;
  if (payout > 0n) {
    const fee = number(review.feeSompi);
    const percentScaled = fee * 100n * 10_000n / payout;
    const percent = fee > 0n && percentScaled === 0n
      ? '<0.0001' : formatDStablecoinRaw(percentScaled, 4);
    feeShare = ' (' + percent + '% of vault payout)';
    highRedemptionFee = fee * 100n >= payout * 5n;
  }
  info.push('Network fee: ' + formatKas(review.feeSompi) + ' KAS' + feeShare,
    'Ordinary KAS change: ' + formatKas(review.changeSompi) + ' KAS');
  if (quote) {
    const quoteDecimals = priced ? familyFeedPriceDecimals : 8;
    if (quote.source === krakenDemoSource) {
      info.push('Kraken · unverified Testnet-10 demo price: ' + formatDStablecoinRaw(quote.priceScaled, familyFeedPriceDecimals) +
        ' ' + familyFeed(quote.feed).unit + ' per KAS',
        'Kraken markets: ' + familyFeedMarkets(quote.feed),
        'Review expires: ' + new Date(request.expiresAt).toLocaleString());
    } else {
      const fallback = quote.source === mainnetFallbackSource;
      const oracle = [2, 3, 4].includes(quote.schema);
      const label = independent ? 'Token Depot Oracle rate from cross-checked USD markets: '
        : oracle ? 'Token Depot Oracle ' + quote.pair + ' rate from latest Kraken trades: '
        : priced ? 'Kraken ' + familyFeedMarkets(quote.feed) + ' price signed by Token Depot: '
        : kraken ? 'Kraken KAS/USD median signed by Token Depot: '
        : fallback ? 'Mainnet KasPool median signed by Token Depot: ' : 'KasPool median: ';
      const unit = priced ? familyFeed(quote.feed).unit : kraken ? 'USD' : fallback ? 'kUSDT' : 'test kUSDT';
      info.push(label + formatDStablecoinRaw(oracle ? quote.priceScaled : quote.medianScaled, quoteDecimals) + ' ' + unit + ' per KAS',
        'Review expires: ' + new Date(request.expiresAt).toLocaleString(),
        'On-chain expiry blue score: ' + quote.expiresAtBlueScore);
      if (priced) {
        for (const market of new Set(quote.fills.map(fill => fill.market))) {
          const ids = quote.fills.filter(fill => fill.market === market).map(fill => fill.id);
          info.push((independent ? market : 'Kraken ' + krakenMarkets[market].pair) + ' trade IDs: ' + ids.join(', '));
        }
      } else {
        info.push(kraken ? 'Five Kraken trade IDs:' : 'Five price transactions:', ...quote.fills.map(item => item.id));
      }
    }
  }
  info.push('Transaction ID: ' + review.transaction.id, request.submitOnApproval
    ? 'Approve to sign with the active wallet and submit this exact transaction on Testnet-10.'
    : 'Review each amount and approve to sign with the active wallet. Submission is a separate action.');
  const message = (highRedemptionFee ? 'High network fee · ' : '') + 'Testnet-10 · ' + operation;
  return { title: 'Review D-Stablecoin ' + operation, message, detail: info.join('\n') };
}
