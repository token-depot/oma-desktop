import { canonical, digest } from './transaction-review.mjs';
import { kcc20BurnRelayFeeFloor } from './kcc20-burn-request.mjs';
import { dStablecoinGenesisPayload, normalizeDStablecoinMetadata } from './d-stablecoins-family.mjs';
import { inspectKrakenDemoQuote, krakenDemoQuoteMs, krakenDemoSource } from './d-stablecoins-demo-prices.mjs';
import { familyFeedSource } from './d-stablecoins-feeds.mjs';
import { buildKcc20OpenPolicyWitness, buildOpenSaleAuthority, feeFraction } from './kcc20-program.mjs';
import {
  bytes, carrier, covenantWitness, decodePushes, demoFamilyVersion, exact, extension, expansionFamilyVersion, familyParameters, hashPattern, isKrakenDemoFamily,
  hex, holderColumns, inspectMarketQuote, inspectSignedMarketQuote, krakenQuoteSource, lockingScript, mainnetFallbackSource, makeHolder, networkId, number,
  precisionCommitment, program, redeemFamilyVersion, require, supportsCombinedRedemption, templateParts, zeroHash, zeroSignature,
} from './d-stablecoins-program.mjs';

export const D_STABLECOINS_PROFILE = 'oma-d-stablecoins-testnet-v1';
export const D_STABLECOINS_WALLET_ORIGIN = 'oma-wallet://app';
export const stages = Object.freeze(['create-family', 'open-vault', 'mint-more', 'transfer', 'redeem', 'repay', 'add-collateral', 'close']);
export const LEGACY_DK1_TESTNET_FAMILY = Object.freeze({
  familyId: 'a1dea1178a8d0e846d6ad64a0d1fe1ae27638eb692c40212ca0d0c0c8326b96d',
  transactionId: '7c39a2439608a0df8f1c0cb1fb3d114e643f59abdd4922d9c1b3515079699083',
  block: '44a6229824b20c69f84641a9d69e08f8c5d7abae4ee275683571af3408d78987',
  capRaw: '10000000000', decimals: 6, familyVersion: 5, feed: 'USD',
});
export const DK1_TESTNET_FAMILY = Object.freeze({
  familyId: 'fe0f33eeb22a5c1ab19ab575a75ed0f237c8e100cb3baa590e23487dec94b10b',
  transactionId: '5e7f270040ec9e779ef666b1d6a89d8251c42adfe02bf94294c0761398dfb3c4',
  block: 'ba33170373954ae7b985f9c3c2b0f8c99b6c2c2ca8b98be6881c559526803a39',
  capRaw: '10000000000', decimals: 6, familyVersion: 5, feed: 'USD',
});
export const DKD1_TESTNET_FAMILY = Object.freeze({
  familyId: 'ad872e3ae1c20be4f708f546cc19e48c9f8aa4f42e9eae72fa01459508946a8b',
  transactionId: '413cb718de734763f0b0d7dfc642cfa243cb3d340154568b1cb0b9e9c1c44c72',
  block: '312e111a903e89029913c6a8b9be595f0504ae744293cacad1ac2ba5e1baa284',
  capRaw: '10000000000', decimals: 6, familyVersion: expansionFamilyVersion, feed: 'USD',
});
export function dStablecoinSwapFamily(familyId, { allowLegacyRefund = false } = {}) {
  if (familyId === DKD1_TESTNET_FAMILY.familyId) return DKD1_TESTNET_FAMILY;
  if (familyId === DK1_TESTNET_FAMILY.familyId) return DK1_TESTNET_FAMILY;
  if (allowLegacyRefund && familyId === LEGACY_DK1_TESTNET_FAMILY.familyId) return LEGACY_DK1_TESTNET_FAMILY;
  return null;
}
export const dStablecoinSwapSymbol = familyId => familyId === DKD1_TESTNET_FAMILY.familyId ? 'DKD1' : 'DK1';

const swapStages = Object.freeze({ 'swap-lock': 'lock', 'swap-buy': 'buy', 'swap-refund': 'refund' });
export const isDStablecoinSwapStage = stage => Object.hasOwn(swapStages, stage);
const localVaultActions = new Set(['add-collateral', 'close']);
const redeemPilotStages = new Set(['create-family', 'open-vault', 'redeem', ...localVaultActions]);

export function isLocalDStablecoinRedeemPilot(request) {
  if (request?.profile !== D_STABLECOINS_PROFILE || request.origin !== D_STABLECOINS_WALLET_ORIGIN ||
      request.submitOnApproval !== true || !redeemPilotStages.has(request.stage)) return false;
  if (request.stage === 'create-family') return request.terms?.familyVersion === redeemFamilyVersion;
  try {
    const version = familyParameters(request.terms?.coins?.[0]?.state?.extension_commitment).version;
    if (localVaultActions.has(request.stage)) return version === expansionFamilyVersion;
    return version === redeemFamilyVersion || isKrakenDemoFamily(version) && request.stage === 'redeem';
  } catch {
    return false;
  }
}
const origin = 'https://token-depot.com';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const maxVaultReserve = 100_000_000_000_000n;
const minimumChange = 100_000_000n;
const maxFee = 100_000_000n;
export const maxDStablecoinRedeemInputs = 7;

function expectHash(value) {
  bytes(value, 32);
  return value;
}

function sourceKey(k, address, publicKey) {
  require(typeof address === 'string' && address.startsWith('kaspatest:') &&
    /^(02|03)[a-f0-9]{64}$/.test(publicKey));
  const key = new k.PublicKey(publicKey);
  let expected, owner;
  try {
    expected = key.toAddress(networkId);
    require(expected.toString() === address, 'The connected Testnet-10 wallet differs from the request.');
    owner = key.toXOnlyPublicKey();
    return owner.toString().toLowerCase();
  } finally {
    owner?.free();
    expected?.free();
    key.free();
  }
}

function nativeScript(owner) {
  return '000020' + expectHash(owner) + 'ac';
}

function recipientKey(k, address) {
  require(typeof address === 'string' && address.startsWith('kaspatest:') && k.Address.validate(address),
    'Enter a valid Testnet-10 recipient address.');
  const lock = k.payToAddressScript(address);
  try {
    const { version, script } = lock.toJSON();
    require(version === 0 && /^20[a-f0-9]{64}ac$/.test(script), 'Choose a Testnet-10 Schnorr recipient.');
    return script.slice(2, -2);
  } finally {
    lock.free();
  }
}

function validatePoint(point) {
  exact(point, ['transactionId', 'index', 'utxo']);
  expectHash(point.transactionId);
  require(Number.isInteger(point.index) && point.index >= 0 && point.index <= 65535);
  const u = point.utxo;
  exact(u, ['address', 'amount', 'scriptPublicKey', 'blockDaaScore', 'isCoinbase', 'covenantId']);
  require(u.address === null && u.isCoinbase === false && number(u.amount) > 0n);
  number(u.blockDaaScore);
  require(/^0000[a-f0-9]{68,70}$/.test(u.scriptPublicKey));
  if (u.covenantId !== null) expectHash(u.covenantId);
}

function sameRole(k, record, role, familyId, commitment) {
  exact(record, ['point', 'state', 'role']);
  validatePoint(record.point);
  require(record.role === role && record.point.utxo.covenantId === familyId &&
    record.state?.extension_commitment === commitment &&
    record.point.utxo.scriptPublicKey === lockingScript(k, program(role, record.state)),
    'The accepted coin does not match the family covenant and precision.');
  return record.state;
}

function controlledHolder(k, role, familyId, holderKey, { commitment, maxSupplyRaw }) {
  const state = sameRole(k, role, 'KCC20', familyId, commitment);
  const amount = number(state.amount);
  require(amount > 0n && amount <= maxSupplyRaw &&
    canonical(state) === canonical(makeHolder(holderKey, amount, commitment)), 'The holder token does not belong to the connected wallet.');
  return amount;
}

function outpoint(point) {
  return point.transactionId + ':' + point.index;
}

function output(k, role, state, amount, familyId) {
  return { value: String(amount), scriptPublicKey: lockingScript(k, program(role, state)),
    covenant: { authorizingInput: 0, covenantId: familyId } };
}

function payment(scriptPublicKey, amount) {
  require(amount > 0n);
  return { value: String(amount), scriptPublicKey, covenant: null };
}

function quoteArgs(quote, version, { signedQuote }) {
  if (isKrakenDemoFamily(version)) return [];
  const w = quote.witness;
  if (signedQuote) return ['', '', '', quote.head, w.anchors, '', '', w.quoteFrame, w.expiryFrame, signedQuote];
  return [w.window, w.quotePrefix, w.quoteSuffix, quote.head, w.anchors, w.inclusion, w.tradeFrame, w.quoteFrame, w.expiryFrame,
    ...(version === 3 ? [''] : [])];
}

function lengths(role, commitment) {
  return templateParts(role, commitment).map(part => BigInt(part.length / 2));
}

function inputWithScript(point, computeBudget, signatureScript) {
  return { ...point, sequence: '0', sigOpCount: 0, computeBudget, signatureScript };
}

export function deriveGenesis(k, input, output) {
  const lock = new k.ScriptPublicKey(0, output.scriptPublicKey.slice(4));
  let id;
  try {
    id = k.covenantId({ transactionId: input.transactionId, index: input.index },
      [{ index: 0, output: { value: BigInt(output.value), scriptPublicKey: lock } }]);
    return id.toString();
  } finally {
    id?.free();
    lock.free();
  }
}

function createTransaction(k, safe, rate, exactStorage = false) {
  const tx = k.Transaction.deserializeFromSafeJSON(JSON.stringify(safe));
  try {
    require(k.updateTransactionMass(networkId, tx, 1), 'The funding outputs are too small for this transaction.');
    tx.finalize();
    const relay = kcc20BurnRelayFeeFloor(tx);
    require(relay.computeMass <= 500_000n && relay.transientMass <= 1_000_000n);
    let fee = relay.feeSompi + 100_000n;
    if (rate) {
      const sdkFee = k.calculateTransactionFee(networkId, tx, 1);
      require(sdkFee !== undefined, 'The swap exceeds the Testnet-10 transaction mass limit.');
      const mass = relay.computeMass > relay.normalizedTransientMass ? relay.computeMass : relay.normalizedTransientMass;
      const requested = (mass * rate.numerator + rate.scale - 1n) / rate.scale;
      if (requested > fee) fee = requested;
      if (sdkFee > fee) fee = sdkFee;
    }
    if (rate || exactStorage) {
      tx.storageMass = standardStorageMass(safe.inputs, safe.outputs);
      require(tx.storageMass <= k.maximumStandardTransactionMass(), 'The transaction exceeds the Testnet-10 storage mass limit.');
      if (exactStorage && fee < tx.storageMass) fee = tx.storageMass;
      if (exactStorage && rate) {
        const storageFee = (tx.storageMass * rate.numerator + rate.scale - 1n) / rate.scale;
        if (storageFee > fee) fee = storageFee;
      }
    }
    return { safe: JSON.parse(tx.serializeToSafeJSON()), fee };
  } finally {
    tx.free();
  }
}

/** Build exactly the same unsigned transaction on Token Depot and in OMA. */
export async function composeDStablecoin(k, stage, source, publicKey, terms, quote, signatures = {}) {
  require(stages.includes(stage));
  const termFields = ['familyId', 'coins', 'funding', 'amountRaw', 'reserveSompi', 'recipient'];
  const namedGenesis = stage === 'create-family' && terms && Object.hasOwn(terms, 'metadata');
  const versionedGenesis = namedGenesis && Object.hasOwn(terms, 'familyVersion');
  const priority = Object.hasOwn(terms, 'priorityFeeRate');
  exact(terms, [...termFields, ...(namedGenesis ? ['metadata'] : []), ...(versionedGenesis ? ['familyVersion'] : []),
    ...(priority ? ['priorityFeeRate'] : [])]);
  require(!priority || (stage === 'transfer' || stage === 'redeem' || localVaultActions.has(stage)) && typeof terms.priorityFeeRate === 'string',
    'Priority fees are available for local transfers, redemptions and vault actions.');
  const rate = priority ? feeFraction(terms.priorityFeeRate) : null;
  require(!versionedGenesis || [2, 3, 4, 5, redeemFamilyVersion, demoFamilyVersion, expansionFamilyVersion].includes(terms.familyVersion), 'Unknown D-Stablecoin family version.');
  if (namedGenesis) require(canonical(terms.metadata) === canonical(normalizeDStablecoinMetadata(terms.metadata, terms.familyVersion)),
    'The token name and ticker must match their canonical deployment values.');
  require(Array.isArray(terms.coins));
  const owner = sourceKey(k, source, publicKey);
  const changeScript = nativeScript(owner);
  const { coins, funding } = terms;
  validatePoint(funding);
  require(funding.utxo.covenantId === null && funding.utxo.scriptPublicKey === changeScript, 'Select ordinary KAS funding from the connected wallet.');
  const commitment = stage === 'create-family'
    ? versionedGenesis ? precisionCommitment(terms.metadata.decimals, terms.familyVersion, terms.metadata.feed) : extension
    : coins[0]?.state?.extension_commitment;
  require(typeof commitment === 'string', 'The accepted coin is missing its family precision commitment.');
  const parameters = familyParameters(commitment);
  const { decimals, unitMicros, maxSupplyRaw, version, feed, priceDenominator } = parameters;
  const expansion = stage === 'mint-more';
  require(!expansion || version === expansionFamilyVersion, 'This vault family does not support additional issuance.');
  const multiRedeem = stage === 'redeem' && supportsCombinedRedemption(version);
  require(multiRedeem ? coins.length >= 2 && coins.length <= 1 + maxDStablecoinRedeemInputs :
    coins.length === (stage === 'create-family' ? 0 : stage === 'redeem' || stage === 'repay' || expansion ? 2 : 1));
  let family = stage === 'create-family' ? null : expectHash(terms.familyId);
  let prices = null;
  if (stage === 'open-vault' || stage === 'redeem' || expansion) {
    if (isKrakenDemoFamily(version)) {
      prices = inspectKrakenDemoQuote(quote, feed);
    } else if (version === 5 || version === redeemFamilyVersion) {
      const scoped = version === redeemFamilyVersion;
      require(quote?.feed === feed && (scoped ? quote.schema === 4 : quote.source === familyFeedSource && quote.schema !== 4),
        'This family requires its committed Oracle quote format.');
      if (scoped) {
        require(quote.purpose === (stage === 'open-vault' ? 'issue' : 'redeem'), 'The quote is for a different operation.');
        if (stage === 'open-vault') {
          require(quote.issuance?.issuer === owner && quote.issuance.familyTransactionId === coins[0].point.transactionId &&
            coins[0].point.index === 0 && quote.issuance.amountRaw === terms.amountRaw &&
            quote.issuance.reserveSompi === terms.reserveSompi && quote.issuance.marginSompi === '0',
          'The issue authorization differs from this issuer, vault opening, or family output.');
        }
      }
      prices = await inspectSignedMarketQuote(k, quote, family);
    } else if (version === 4) {
      require(quote?.source === krakenQuoteSource, 'This family requires a Token Depot-signed Kraken KAS/USD quote.');
      prices = await inspectSignedMarketQuote(k, quote, family);
    } else if (quote?.source === mainnetFallbackSource) {
      require(version === 3, 'This family requires a Testnet-10 KasPool proof.');
      prices = await inspectSignedMarketQuote(k, quote, family);
    } else {
      prices = await inspectMarketQuote(k, quote);
    }
  } else {
    require(quote === null);
  }
  require(stage !== 'create-family' || terms.familyId === null);
  require(stage === 'transfer' ? typeof terms.recipient === 'string' : terms.recipient === null);
  const addsReserve = stage === 'open-vault' || stage === 'add-collateral';
  require(expansion || (addsReserve ? number(terms.reserveSompi) > 0n : terms.reserveSompi === '0'));
  const units = number(terms.amountRaw);
  const inputs = [], outputs = [], signSlots = [];
  let backingBeforeBps, backingAfterBps;
  let payout = 0n, redeemPayment = 0n, reserve = 0n, debt = 0n, remaining = 0n, vaultId = null, holderChange = 0n;
  function signature(index, position = 0, prefix = '') {
    signSlots.push({ index, position, prefix });
    const sig = signatures[index] ?? zeroSignature;
    require(/^[a-f0-9]{128}01$/.test(sig));
    return prefix + sig;
  }
  function covenant(index, role, name, budget, args) {
    const coin = coins[index];
    inputs.push(inputWithScript(coin.point, budget, covenantWitness(k, role, coin.state, name, args)));
  }
  function authorizeHolder(index) {
    covenant(index, 'KCC20', 'authorize_redemption', 60, [signature(index), ...lengths('Vault', commitment)]);
  }

  if (stage === 'create-family') {
    require(units > 0n && units <= maxSupplyRaw);
    const state = { max_supply: String(units), remaining: String(units), extension_commitment: commitment };
    const first = output(k, 'Family', state, carrier, zeroHash);
    family = deriveGenesis(k, funding, first);
    first.covenant.covenantId = family;
    outputs.push(first);
    remaining = units;
  } else if (stage === 'open-vault' || expansion) {
    const state = sameRole(k, coins[0], 'Family', family, commitment);
    const added = number(terms.reserveSompi);
    const vault = expansion ? sameRole(k, coins[1], 'Vault', family, commitment) : null;
    const beforeReserve = vault ? number(coins[1].point.utxo.amount) - carrier : 0n;
    require(!vault || vault.issuer === owner && beforeReserve >= 0n, 'Only the vault owner can mint more into this vault.');
    reserve = beforeReserve + added;
    remaining = number(state.remaining);
    vaultId = vault?.vault_id ?? coins[0].point.transactionId;
    debt = units + (vault ? number(vault.debt) : 0n);
    const cap = number(state.max_supply);
    require(cap > 0n && cap <= maxSupplyRaw && remaining <= cap && units > 0n &&
      units <= remaining && debt <= cap && reserve <= maxVaultReserve &&
      2n * (reserve * prices.price / priceDenominator) >= 5n * debt * unitMicros,
    'The resulting reserve is below 250% of total vault debt or the family allowance is too small.');
    remaining -= units;
    if (expansion) {
      const priorDebt = number(vault.debt);
      backingBeforeBps = priorDebt === 0n ? null : String(beforeReserve * prices.price / priceDenominator * 10_000n / (priorDebt * unitMicros));
      backingAfterBps = String(reserve * prices.price / priceDenominator * 10_000n / (debt * unitMicros));
      covenant(0, 'Family', 'mint_more', 220, [
        owner, signature(0, 1), units, added, prices.price, ...templateParts('KCC20', commitment), ...lengths('Vault', commitment),
      ]);
      covenant(1, 'Vault', 'authorize_mint_more', 100, [signature(1), ...lengths('Family', commitment)]);
    } else {
      covenant(0, 'Family', 'open_vault', 160, [
        owner, signature(0, 1), units, 0n, prices.price, ...quoteArgs(quote, version, prices), ...templateParts('KCC20', commitment), ...templateParts('Vault', commitment),
      ]);
    }
    outputs.push(
      output(k, 'Family', { ...state, remaining: String(remaining) }, number(coins[0].point.utxo.amount), family),
      output(k, 'Vault', { vault_id: vaultId, issuer: owner, debt: String(debt), margin: vault?.margin ?? '0', extension_commitment: commitment }, reserve + carrier, family),
      output(k, 'KCC20', makeHolder(owner, units, commitment), carrier, family),
    );
  } else if (stage === 'transfer') {
    const held = controlledHolder(k, coins[0], family, owner, parameters);
    require(units > 0n && units <= held, 'Choose an amount within one verified D-Stablecoin output.');
    holderChange = held - units;
    const recipient = makeHolder(recipientKey(k, terms.recipient), units, commitment);
    const change = holderChange ? makeHolder(owner, holderChange, commitment) : null;
    const columns = change ? holderColumns(recipient, change) : holderColumns(recipient);
    covenant(0, 'KCC20', 'transfer', change ? 105 : 85, [...columns, signature(0, 6, '00')]);
    outputs.push(output(k, 'KCC20', recipient, number(coins[0].point.utxo.amount), family));
    if (change) outputs.push(output(k, 'KCC20', change, carrier, family));
  } else {
    const state = sameRole(k, coins[0], 'Vault', family, commitment);
    const collateral = number(coins[0].point.utxo.amount);
    const beforeDebt = number(state.debt);
    vaultId = state.vault_id;
    reserve = collateral - carrier;
    require(reserve >= 0n && beforeDebt <= maxSupplyRaw && number(state.margin) === 0n);
    if (stage === 'close') {
      require(state.issuer === owner && units === 0n && beforeDebt === 0n, 'Only the issuer can close a debt-free vault.');
      covenant(0, 'Vault', 'close', 50, [signature(0)]);
      payout = collateral;
      outputs.push(payment(changeScript, payout));
    } else if (stage === 'add-collateral') {
      const added = number(terms.reserveSompi);
      require(state.issuer === owner && units === 0n, 'Only the vault issuer can add collateral.');
      require(reserve + added <= maxVaultReserve, 'The top-up would exceed the vault’s maximum reserve.');
      reserve += added;
      debt = beforeDebt;
      covenant(0, 'Vault', 'add_collateral', 65, [added, signature(0, 1)]);
      outputs.push(output(k, 'Vault', state, collateral + added, family));
    } else {
      const holders = coins.slice(1);
      const held = holders.reduce((sum, coin) => sum + controlledHolder(k, coin, family, owner, parameters), 0n);
      const tokenCarrier = holders.reduce((sum, coin) => sum + number(coin.point.utxo.amount), 0n);
      require(units > 0n && units <= held && units <= beforeDebt, 'The input token or vault balance is too small.');
      debt = beforeDebt - units;
      if (stage === 'repay') {
        require(state.issuer === owner && units === held, 'Repayment uses a full issuer-owned token input.');
        covenant(0, 'Vault', 'repay_all_tokens', 80, [signature(0), ...lengths('KCC20', commitment)]);
        outputs.push(output(k, 'Vault', { ...state, debt: String(debt) }, collateral, family), payment(changeScript, tokenCarrier));
      } else {
        require(reserve * prices.price / priceDenominator >= beforeDebt * unitMicros, 'Redemption is paused because this vault’s reserve is worth less than its debt at the review price.');
        payout = units * unitMicros * priceDenominator / prices.price;
        require(payout > 0n && payout <= reserve);
        reserve -= payout;
        const next = held > units ? makeHolder(owner, held - units, commitment) : null;
        const changeCarrier = next ? number(holders[0].point.utxo.amount) : 0n;
        covenant(0, 'Vault', 'redeem', 150 + 55 * (holders.length - 1), [
          units, prices.price, 2n, ...holderColumns(next), ...quoteArgs(quote, version, prices), ...lengths('KCC20', commitment),
        ]);
        outputs.push(output(k, 'Vault', { ...state, debt: String(debt) }, collateral - payout, family));
        if (next) outputs.push(output(k, 'KCC20', next, changeCarrier, family));
        const paid = payout + tokenCarrier - changeCarrier;
        if (isKrakenDemoFamily(version)) redeemPayment = paid;
        else outputs.push(payment(changeScript, paid));
      }
      holders.forEach((_, index) => authorizeHolder(index + 1));
    }
  }

  const fundingIndex = inputs.length;
  inputs.push(inputWithScript(funding, version === redeemFamilyVersion ? 12 : 10, '41' + signature(fundingIndex)));
  require(new Set(inputs.map(outpoint)).size === inputs.length);
  const available = inputs.reduce((sum, input) => sum + number(input.utxo.amount), 0n) -
    outputs.reduce((sum, item) => sum + number(item.value), 0n) - redeemPayment;
  const transaction = {
    id: zeroHash, version: 1, inputs, outputs: [...outputs, payment(changeScript, minimumChange)],
    subnetworkId: '00'.repeat(20), lockTime: '0', gas: '0',
    payload: namedGenesis ? dStablecoinGenesisPayload(terms.metadata, terms.amountRaw, terms.familyVersion) : prices && isKrakenDemoFamily(version) ? prices.payload : quote?.payload ?? '',
    storageMass: '0',
  };
  require(available > minimumChange, 'Select one larger ordinary Testnet-10 KAS output for funding and change.');
  transaction.outputs.at(-1).value = String(available - 100_000n + redeemPayment);
  const exactStorage = supportsCombinedRedemption(version);
  const { fee } = createTransaction(k, transaction, rate, exactStorage);
  require(fee > 0n && fee <= maxFee && available - fee >= minimumChange, 'The selected funding input cannot cover the amount and relay fee.');
  transaction.outputs.at(-1).value = String(available - fee + redeemPayment);
  const built = createTransaction(k, transaction, rate, exactStorage);
  require(built.fee === fee);
  return {
    transaction: built.safe, signSlots, family, vaultId, prices, owner, decimals, artifactSha256: parameters.artifactSha256,
    payoutSompi: String(payout), feeSompi: String(fee), changeSompi: String(available - fee),
    reserveSompi: String(reserve), debtRaw: String(debt), remainingRaw: String(remaining), holderChangeRaw: String(holderChange),
    ...(expansion ? { backingBeforeBps, backingAfterBps } : {}),
  };
}

// The SDK's updateTransactionMass writes its overall wallet mass. The node
// checks the storage commitment separately. For these P2PK/P2SH outputs, an
// ordinary UTXO occupies one storage unit and a covenant UTXO occupies two.
function standardStorageMass(inputs, outputs) {
  const parameter = 1_000_000_000_000n;
  const inputUnits = inputs.reduce((sum, input) => sum + (input.utxo.covenantId === null ? 1n : 2n), 0n);
  const inputValue = inputs.reduce((sum, input) => sum + number(input.utxo.amount), 0n);
  const harmonicOutputs = outputs.reduce((sum, out) =>
    sum + parameter * (out.covenant ? 4n : 1n) / number(out.value), 0n);
  const outputUnits = outputs.reduce((sum, out) => sum + (out.covenant ? 2n : 1n), 0n);
  const harmonic = outputUnits === 1n || inputUnits === 1n || inputUnits === 2n && outputUnits === 2n;
  const inputMass = harmonic
    ? inputs.reduce((sum, input) => sum + parameter * (input.utxo.covenantId === null ? 1n : 4n) / number(input.utxo.amount), 0n)
    : inputUnits * (parameter / (inputValue / inputUnits));
  return harmonicOutputs > inputMass ? harmonicOutputs - inputMass : 0n;
}

function buildOpenSwapTransaction(k, inputs, outputs, changeScript, rate, exactStorage) {
  require(new Set(inputs.map(outpoint)).size === inputs.length, 'The swap inputs must be distinct.');
  const available = inputs.reduce((sum, input) => sum + number(input.utxo.amount), 0n) -
    outputs.reduce((sum, item) => sum + number(item.value), 0n);
  require(available > minimumChange, 'The swap needs more ordinary KAS for payment, carriers, and fees.');
  const safe = {
    id: zeroHash, version: 1, inputs, outputs: [...outputs, payment(changeScript, available)],
    subnetworkId: '00'.repeat(20), lockTime: '0', gas: '0', payload: '', storageMass: '0',
  };
  let change = available;
  for (let attempt = 0; attempt < 12; attempt++) {
    safe.outputs.at(-1).value = String(change);
    const built = createTransaction(k, safe, rate, exactStorage);
    const next = available - built.fee;
    require(built.fee <= maxFee && next >= minimumChange, 'The swap funding cannot cover the relay fee and change.');
    if (next === change) return { transaction: built.safe, feeSompi: String(built.fee), changeSompi: String(change) };
    change = next;
  }
  throw Error('The swap fee did not converge.');
}

/** Testnet-10 Open Swap transaction construction from authenticated UTXO evidence.
 * The caller verifies accepted, unspent inputs before approval and submission. */
export async function composeDStablecoinOpenSwap(k, stage, terms, signatures = {}) {
  const lock = stage === 'lock', buy = stage === 'buy';
  require(lock || buy || stage === 'refund', 'Unknown D-Stablecoin swap action.');
  exact(terms, ['sale', 'feeRate', ...(lock ? ['holder', 'funding'] :
    ['locked', 'authority', ...(buy ? ['buyerAddress', 'funding'] : [])])]);
  const { sale, feeRate } = terms;
  exact(sale, ['familyId', 'commitment', 'amountRaw', 'makerAddress', 'kasPriceSompi', 'authorityCarrierSompi']);
  const { commitment } = sale;
  const family = expectHash(sale.familyId), parameters = familyParameters(commitment);
  const amount = number(sale.amountRaw), price = number(sale.kasPriceSompi);
  const authorityCarrier = number(sale.authorityCarrierSompi);
  require([5, expansionFamilyVersion].includes(parameters.version) && amount > 0n && amount <= parameters.maxSupplyRaw && price > 0n &&
    authorityCarrier > minimumChange, 'Choose a valid Testnet-10 swap family, amount, price, and refund carrier.');
  const maker = recipientKey(k, sale.makerAddress), makerScript = nativeScript(maker);
  const returned = makeHolder(maker, amount, commitment);
  const refundHolderScriptPublicKey = lockingScript(k, program('KCC20', returned));
  const policy = await buildOpenSaleAuthority(k, {
    makerOwnerHex: maker, refundHolderScriptPublicKey,
    kasPriceSompi: sale.kasPriceSompi, authorityCarrierSompi: sale.authorityCarrierSompi,
  });
  const escrow = { ...makeHolder(policy.authorityOwnerHex, amount, commitment), owner_scheme: 3 };
  const rate = feeFraction(feeRate);
  const inputs = [], outputs = [], signSlots = [];
  let changeScript = makerScript, tokenChange = 0n;

  function signature(index, position = 0, prefix = '') {
    signSlots.push({ index, position, prefix });
    const sig = signatures[index] ?? zeroSignature;
    require(/^[a-f0-9]{128}01$/.test(sig), 'Invalid swap input signature.');
    return prefix + sig;
  }

  if (lock) {
    const held = controlledHolder(k, terms.holder, family, maker, parameters);
    require(amount <= held, 'The selected token output cannot cover this listing.');
    tokenChange = held - amount;
    const change = tokenChange > 0n ? makeHolder(maker, tokenChange, commitment) : null;
    const witness = covenantWitness(k, 'KCC20', terms.holder.state, 'transfer',
      [...(change ? holderColumns(escrow, change) : holderColumns(escrow)), signature(0, 6, '00')]);
    inputs.push(inputWithScript(terms.holder.point, change ? 105 : 85, witness));
    outputs.push(output(k, 'KCC20', escrow, number(terms.holder.point.utxo.amount), family),
      payment(policy.authorityScriptPublicKey, authorityCarrier));
    if (change) outputs.push(output(k, 'KCC20', change, carrier, family));
  } else {
    const { locked, authority } = terms;
    validatePoint(locked);
    validatePoint(authority);
    require(locked.transactionId === authority.transactionId && locked.index === 0 && authority.index === 1 &&
      locked.utxo.covenantId === family && locked.utxo.scriptPublicKey === lockingScript(k, program('KCC20', escrow)) &&
      authority.utxo.covenantId === null && authority.utxo.scriptPublicKey === policy.authorityScriptPublicKey &&
      number(authority.utxo.amount) === authorityCarrier, 'The exact Open Swap lock outputs do not match the sale.');
    const recipient = buy ? recipientKey(k, terms.buyerAddress) : maker;
    const next = buy ? makeHolder(recipient, amount, commitment) : returned;
    const tokenOutput = output(k, 'KCC20', next, number(locked.utxo.amount), family);
    const witness = covenantWitness(k, 'KCC20', escrow, 'transfer', [...holderColumns(next), '0001']);
    const redeemScriptHex = policy.redeemScriptHex;
    const authorityWitness = buildKcc20OpenPolicyWitness(k, buy ?
      { redeemScriptHex, branch: 'claim', recipientHolderScriptPublicKey: tokenOutput.scriptPublicKey } :
      { redeemScriptHex, branch: 'refund', signatureScript: '41' + signature(1) });
    inputs.push(inputWithScript(locked, 85, witness), inputWithScript(authority, 10, authorityWitness));
    if (buy) {
      outputs.push(payment(makerScript, price), tokenOutput, payment(makerScript, authorityCarrier));
      changeScript = nativeScript(recipient);
    } else {
      outputs.push(tokenOutput);
    }
  }

  if (lock || buy) {
    const { funding } = terms;
    validatePoint(funding);
    require(funding.utxo.covenantId === null && funding.utxo.scriptPublicKey === changeScript,
      'Select ordinary KAS funding from the wallet approving the swap.');
    inputs.push(inputWithScript(funding, 10, '41' + signature(inputs.length)));
  }
  const built = buildOpenSwapTransaction(k, inputs, outputs, changeScript, rate, parameters.version === expansionFamilyVersion);
  if (lock) {
    const lockedPoint = index => {
      const out = built.transaction.outputs[index];
      return { transactionId: built.transaction.id, index, utxo: { address: null, amount: out.value,
        scriptPublicKey: out.scriptPublicKey, blockDaaScore: '0', isCoinbase: false,
        covenantId: out.covenant?.covenantId ?? null } };
    };
    const refund = await composeDStablecoinOpenSwap(k, 'refund',
      { sale, feeRate, locked: lockedPoint(0), authority: lockedPoint(1) });
    built.refundFeeSompi = refund.feeSompi;
  }
  return { ...built, signSlots, family, decimals: parameters.decimals, artifactSha256: parameters.artifactSha256,
    policySha256: policy.policySha256, tokenChangeRaw: String(tokenChange) };
}

function composeRequest(k, request, signatures) {
  const { stage, source, publicKey, terms, quote } = request;
  if (!isDStablecoinSwapStage(stage)) {
    const localTransfer = stage === 'transfer' && request.origin === D_STABLECOINS_WALLET_ORIGIN &&
      request.submitOnApproval === true;
    require(!Object.hasOwn(terms, 'priorityFeeRate') || localTransfer || isLocalDStablecoinRedeemPilot(request),
      'Select the fee in OMA for this local transaction.');
    return composeDStablecoin(k, stage, source, publicKey, terms, quote, signatures);
  }
  exact(terms, stage === 'swap-refund' ? ['plan'] : ['plan', 'listingExpiresAt']);
  const address = stage === 'swap-buy' ? terms.plan?.buyerAddress : terms.plan?.sale?.makerAddress;
  const descriptor = dStablecoinSwapFamily(terms.plan?.sale?.familyId, { allowLegacyRefund: true });
  require(quote === null && source === address && sourceKey(k, source, publicKey) && descriptor &&
    terms.plan.sale.commitment === precisionCommitment(descriptor.decimals, descriptor.familyVersion, descriptor.feed),
    'Select the active Testnet-10 wallet and a verified swap family.');
  if (stage !== 'swap-refund') {
    require(Number.isSafeInteger(terms.listingExpiresAt) && (terms.listingExpiresAt === 0 ||
      terms.listingExpiresAt >= request.expiresAt), 'The offer expires before the wallet review.');
  }
  return composeDStablecoinOpenSwap(k, swapStages[stage], terms.plan, signatures);
}

/** Prepare an app request for native review using the current wallet identity. */
export async function buildDStablecoinSwapRequest(k, identity, stage, terms, now = Date.now()) {
  require(isDStablecoinSwapStage(stage) && identity.network === 'testnet');
  const expiresAt = Math.min(now + 120_000, terms.listingExpiresAt || Infinity);
  require(expiresAt > now, 'This D-Stablecoin listing has expired.');
  const request = { kind: 'oma-app-request', version: 1, profile: D_STABLECOINS_PROFILE, stage,
    origin: D_STABLECOINS_WALLET_ORIGIN, network: identity.network, source: identity.address,
    publicKey: identity.publicKey, createdAt: now, expiresAt, requestId: globalThis.crypto.randomUUID(),
    operationId: globalThis.crypto.randomUUID(), terms, quote: null, submitOnApproval: true };
  const review = await composeRequest(k, request);
  return { review, request: { ...request, artifactSha256: review.artifactSha256,
    transactions: [JSON.stringify(review.transaction)] } };
}

export async function buildDStablecoinRedeemPilotRequest(k, identity, stage, terms, quote, now = Date.now()) {
  require(identity.network === 'testnet' && redeemPilotStages.has(stage), 'Use the Testnet-10 Redeem pilot.');
  const { address: source, publicKey, network } = identity;
  const expiresAt = quote
    ? Math.min(now + 120_000, quote.source === krakenDemoSource ? quote.checkedAt + krakenDemoQuoteMs :
      quote.checkedAt + Number(number(quote.expiresAtBlueScore) - number(quote.observedScore)) * 100)
    : now + 120_000;
  require(expiresAt > now, 'The quote expired. Request a fresh quote.');
  const request = { kind: 'oma-app-request', version: 1, profile: D_STABLECOINS_PROFILE,
    stage, origin: D_STABLECOINS_WALLET_ORIGIN, network, source, publicKey, createdAt: now, expiresAt,
    requestId: globalThis.crypto.randomUUID(), operationId: globalThis.crypto.randomUUID(), terms, quote,
    submitOnApproval: true };
  require(isLocalDStablecoinRedeemPilot(request), 'Choose the standalone Redeem covenant family.');
  const review = await composeRequest(k, request);
  return { review, request: { ...request, artifactSha256: review.artifactSha256,
    transactions: [JSON.stringify(review.transaction)] } };
}

export async function inspectDStablecoinRequest(k, request, { now = Date.now(), allowExpired = false } = {}) {
  const hasSubmission = request && Object.hasOwn(request, 'submitOnApproval');
  exact(request, ['kind', 'version', 'profile', 'stage', 'origin', 'network', 'source', 'publicKey', 'createdAt', 'expiresAt',
    'requestId', 'operationId', 'terms', 'quote', 'artifactSha256', 'transactions', ...(hasSubmission ? ['submitOnApproval'] : [])]);
  require(!hasSubmission || request.submitOnApproval === true, 'The submission preference is invalid.');
  const swap = isDStablecoinSwapStage(request.stage);
  const localTransfer = request.origin === D_STABLECOINS_WALLET_ORIGIN &&
    (request.stage === 'transfer' || swap) && request.submitOnApproval === true;
  const localRedeemPilot = isLocalDStablecoinRedeemPilot(request);
  require(request.kind === 'oma-app-request' && request.version === 1 && request.profile === D_STABLECOINS_PROFILE &&
    (request.origin === origin && !swap || localTransfer || localRedeemPilot) &&
    request.network === 'testnet' && hashPattern.test(request.artifactSha256) &&
    uuid.test(request.requestId) && uuid.test(request.operationId) &&
    Number.isSafeInteger(request.createdAt) && Number.isSafeInteger(request.expiresAt) && request.createdAt <= now + 5000 &&
    request.expiresAt > request.createdAt && request.expiresAt <= request.createdAt + 120_000 &&
    (allowExpired || request.expiresAt > now), 'The D-Stablecoin request is expired or not a Token Depot Testnet-10 request.');
  require(Array.isArray(request.transactions) && request.transactions.length === 1 &&
    typeof request.transactions[0] === 'string' && request.transactions[0].length <= 480_000);
  const built = await composeRequest(k, request);
  require(request.artifactSha256 === built.artifactSha256, 'The request artifact does not match the committed family precision.');
  require(localTransfer || built.holderChangeRaw === '0', 'Use OMA Send to transfer part of a D-Stablecoin output.');
  if (built.prices) {
    const q = request.quote;
    const clockBound = q.source === krakenDemoSource ? q.checkedAt + krakenDemoQuoteMs :
      q.checkedAt + Number(built.prices.deadline - number(q.observedScore)) * 100;
    require(request.createdAt >= q.checkedAt - 1000 && request.expiresAt <= clockBound);
  }
  require(canonical(built.transaction) === canonical(JSON.parse(request.transactions[0])),
    'The transaction does not match the displayed D-Stablecoin terms.');
  return { ...built, requestHash: await digest(request), requestId: request.requestId, origin: request.origin, source: request.source,
    network: request.network, stage: request.stage, op: request.stage, operationId: request.operationId,
    payload: { op: request.stage, to: request.stage === 'swap-buy' ? request.terms.plan.sale.makerAddress : request.terms.recipient } };
}

export async function signDStablecoin(k, request, review, key) {
  const tx = k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
  try {
    const signatures = {};
    for (const { index } of review.signSlots) {
      const script = k.createInputSignature(tx, index, key, k.SighashType.All);
      require(/^41[a-f0-9]{128}01$/.test(script));
      signatures[index] = script.slice(2);
    }
    const signed = await composeRequest(k, request, signatures);
    require(signed.transaction.id === review.transaction.id);
    return JSON.stringify(signed.transaction);
  } finally {
    tx.free();
  }
}

export async function verifyDStablecoinResult(k, request, result, { now = Date.now() } = {}) {
  const review = await inspectDStablecoinRequest(k, request, { allowExpired: true, now });
  exact(result, ['kind', 'version', 'requestId', 'requestHash', 'transactions', 'attestation']);
  require(result.kind === 'oma-app-result' && result.version === 1 && result.requestId === request.requestId &&
    result.requestHash === review.requestHash && Array.isArray(result.transactions) && result.transactions.length === 1 &&
    typeof result.transactions[0] === 'string' && result.transactions[0].length <= 480_000 &&
    /^[a-f0-9]{128}$/.test(result.attestation));
  const signed = JSON.parse(result.transactions[0]);
  const signatures = {};
  for (const { index, position, prefix } of review.signSlots) {
    const value = hex(decodePushes(signed.inputs[index].signatureScript)[position] ?? []);
    require(value.startsWith(prefix));
    const signature = value.slice(prefix.length);
    require(signature !== zeroSignature && /^[a-f0-9]{128}01$/.test(signature));
    signatures[index] = signature;
  }
  const expected = await composeRequest(k, request, signatures);
  require(canonical(signed) === canonical(expected.transaction), 'The signed result changes a reviewed transaction field.');
  const message = 'OMA desktop app result v1\n' + result.requestHash + '\n' + await digest(result.transactions);
  require(k.verifyMessage({ message, signature: result.attestation, publicKey: request.publicKey }),
    'The signed result belongs to a different wallet.');
  return result;
}
