import { canonical, digest } from './transaction-review.mjs';
import { kcc20BurnRelayFeeFloor } from './kcc20-burn-request.mjs';

export const PROGRAMMABLE_KAS_PROFILE = 'oma-programmable-kas-v1';
export const PROGRAMMABLE_KAS_NETWORK = 'testnet-10';
export const PROGRAMMABLE_KAS_MAINNET_ACTIVATION_DAA = 474165565n;
export const PROGRAMMABLE_KAS_MAX_FEE_SOMPI = 10000000n;
export const PROGRAMMABLE_KAS_WITNESS_PLACEHOLDER = '41' + '00'.repeat(64) + '01';
export const PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK = 'absolute-time-lock';
export const PROGRAMMABLE_KAS_DAA_MAX = 499999999999n;
export const PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK = 'relative-sequence-lock';
export const PROGRAMMABLE_KAS_SEQUENCE_MAX = 4294967295n;
export const PROGRAMMABLE_KAS_RELATIVE_DAA_MAX = (1n << 63n) - 1n;
export const PROGRAMMABLE_KAS_ALLOWED_DESTINATION = 'allowed-destination';
export const PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION = 'absolute-time-lock-allowed-destination';
export const PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY = 'immediate-recovery';
export const PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY_RELEASE_COMPUTE_BUDGET = 20;
export const PROGRAMMABLE_KAS_ESCROW_REFUND = 'escrow-refund';
export const PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY = 'owner-release-delayed-recovery';
const constrainedReleaseFee = 10000000n;
const origin = 'https://token-depot.com';
const maxUint64 = (1n << 64n) - 1n;
const policyNames = new Set(['protect-kas', 'p2sh-owner-release', PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK,
  PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK, PROGRAMMABLE_KAS_ALLOWED_DESTINATION,
  PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION, PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY,
  PROGRAMMABLE_KAS_ESCROW_REFUND, PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY]);
const requestFields = ['kind','version','profile','requestId','operationId','stage','policy','origin','network',
  'createdAt','expiresAt','source','publicKey','bindingId','ownerAddress','amountSompi','maxFeeSompi','sourceCovenantId','lockProof','transactions'];
const absoluteTimeFields = ['startDaa', 'delayDaa', 'targetDaa'];
const transactionFields = ['id','version','inputs','outputs','subnetworkId','lockTime','gas','storageMass','payload'];

function invalid() {
  throw Error('Invalid Programmable KAS request or result.');
}

export function programmableKasNetworkId(network) {
  if (network === 'mainnet') return 'mainnet';
  if (network === 'testnet') return PROGRAMMABLE_KAS_NETWORK;
  invalid();
}

function addressNetwork(address) {
  if (typeof address !== 'string' || address.length > 100) invalid();
  if (address.startsWith('kaspa:')) return 'mainnet';
  if (address.startsWith('kaspatest:')) return 'testnet';
  invalid();
}

function exact(value, fields) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== fields.length || fields.some(field => !Object.hasOwn(value, field))) invalid();
}

const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const allSignature = value => typeof value === 'string' && /^41[0-9a-f]{128}01$/.test(value);

export function programmableKasHasAbsoluteTimeLock(policy) {
  return policy === PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK || policy === PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION;
}

export function programmableKasHasAllowedDestination(policy) {
  return policy === PROGRAMMABLE_KAS_ALLOWED_DESTINATION || policy === PROGRAMMABLE_KAS_ABSOLUTE_TIME_LOCK_ALLOWED_DESTINATION;
}

export function programmableKasHasRoleTimedRelease(policy) {
  return policy === PROGRAMMABLE_KAS_ESCROW_REFUND || policy === PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY;
}

export function programmableKasRoleTimedReleaseRole(policy, ownerAddress, participantAddress, source) {
  if (policy === PROGRAMMABLE_KAS_ESCROW_REFUND && ownerAddress !== participantAddress) {
    if (source === ownerAddress) return 'buyer';
    if (source === participantAddress) return 'seller';
  }
  if (policy === PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY) {
    if (source === ownerAddress) return 'owner';
    if (source === participantAddress) return 'recovery';
  }
  return null;
}

export function programmableKasRoleRequiresDaa(role) {
  return role === 'buyer' || role === 'recovery';
}

export function programmableKasReleaseComputeBudget(policy) {
  if (programmableKasHasRoleTimedRelease(policy)) return 20;
  if (policy === PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY) return PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY_RELEASE_COMPUTE_BUDGET;
  return 10;
}

function numberText(value, { zero = false, max = maxUint64 } = {}) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) invalid();
  const n = BigInt(value);
  if ((!zero && n === 0n) || n > max) invalid();
  return n;
}

export function programmableKasRelativeTargetDaa(sourceDaa, delayDaa) {
  const source = numberText(sourceDaa, { zero: true, max: PROGRAMMABLE_KAS_RELATIVE_DAA_MAX });
  const delay = numberText(delayDaa, { max: PROGRAMMABLE_KAS_SEQUENCE_MAX });
  const target = source + delay;
  if (target > PROGRAMMABLE_KAS_RELATIVE_DAA_MAX) invalid();
  return target.toString();
}

function parse(text) {
  if (typeof text !== 'string' || text.length > 65536) invalid();
  try { return JSON.parse(text); } catch { invalid(); }
}

function scriptHex(script) {
  const { version, script: hex } = script.toJSON();
  if (version !== 0 || !/^(?:[0-9a-f]{2})+$/.test(hex)) invalid();
  return '0000' + hex;
}

const destinationScriptShape = /^0000(?:20[0-9a-f]{64}ac|21[0-9a-f]{66}ab|aa20[0-9a-f]{64}87)$/;

export function programmableKasDestinationScript(k, destinationAddress, network = 'testnet') {
  if (addressNetwork(destinationAddress) !== network || !k.Address.validate(destinationAddress)) invalid();
  const address = new k.Address(destinationAddress);
  let script;
  try {
    if (address.toString() !== destinationAddress || !['PubKey', 'PubKeyECDSA', 'ScriptHash'].includes(address.version)) invalid();
    script = k.payToAddressScript(address);
    const hex = scriptHex(script);
    if (!destinationScriptShape.test(hex)) invalid();
    return hex;
  } finally { script?.free(); address.free(); }
}

function recoveryPublicKey(k, recoveryAddress, network) {
  if (addressNetwork(recoveryAddress) !== network || !k.Address.validate(recoveryAddress)) invalid();
  const address = new k.Address(recoveryAddress);
  let publicKey, roundTrip;
  try {
    if (address.toString() !== recoveryAddress || address.version !== 'PubKey') invalid();
    publicKey = k.XOnlyPublicKey.fromAddress(address);
    roundTrip = publicKey.toAddress(programmableKasNetworkId(network));
    const key = publicKey.toString();
    if (roundTrip.toString() !== recoveryAddress || !hash(key)) invalid();
    return key;
  } finally { roundTrip?.free(); publicKey?.free(); address.free(); }
}

export function programmableKasRecoveryAddress(k, recoveryAddress, network = 'testnet') {
  recoveryPublicKey(k, recoveryAddress, network);
  return recoveryAddress;
}

function allowedDestinationPrefix(scriptPublicKey) {
  return 'b4518800c3' + (scriptPublicKey.length / 2).toString(16) + scriptPublicKey + '88';
}

function appendAllowedDestination(k, builder, scriptPublicKey) {
  const steps = [
    next => next.addOp(k.Opcodes.OpTxOutputCount),
    next => next.addI64(1n),
    next => next.addOp(k.Opcodes.OpEqualVerify),
    next => next.addI64(0n),
    next => next.addOp(k.Opcodes.OpTxOutputSpk),
    next => next.addData(scriptPublicKey),
    next => next.addOp(k.Opcodes.OpEqualVerify),
  ];
  let constrained = builder;
  try {
    for (const step of steps) {
      const next = step(constrained);
      if (constrained !== builder) constrained.free();
      constrained = next;
    }
    return constrained;
  } catch (error) {
    if (constrained !== builder) constrained.free();
    throw error;
  }
}

function timeLockPrefix(value, opcode) {
  if (value <= 16n) return (0x50 + Number(value)).toString(16) + opcode;
  let bytes = '';
  for (let remaining = value; remaining > 0n; remaining >>= 8n)
    bytes += (remaining & 255n).toString(16).padStart(2, '0');
  return (bytes.length / 2).toString(16).padStart(2, '0') + bytes + opcode;
}

function isTimeLockPrefix(prefix) {
  if (/^(5[1-9a-f]|60)b[01]$/.test(prefix)) return true;
  if (!/^0[1-5](?:[0-9a-f]{2}){1,5}b[01]$/.test(prefix)) return false;
  const opcode = prefix.slice(-2);
  const max = opcode === 'b0' ? PROGRAMMABLE_KAS_DAA_MAX : PROGRAMMABLE_KAS_SEQUENCE_MAX;
  const bytes = prefix.slice(2, -2).match(/../g);
  const value = BigInt('0x' + bytes.reverse().join(''));
  return value > 16n && value <= max && prefix === timeLockPrefix(value, opcode);
}

function roleTimedRedeem(policy, ownerCheck, participantCheck, timing) {
  if (policy === PROGRAMMABLE_KAS_ESCROW_REFUND) {
    const sellerPayout = allowedDestinationPrefix('0000' + participantCheck);
    const buyerPayout = allowedDestinationPrefix('0000' + ownerCheck);
    // The seller branch is immediate. The buyer branch fixes both refund time and payout script.
    return '76' + participantCheck + '63' + sellerPayout + participantCheck + '67' + timing + buyerPayout + ownerCheck + '68';
  }
  // An owner signature drops the duplicated signature and succeeds without waiting.
  return '76' + ownerCheck + '63755167' + timing + participantCheck + '68';
}

function redeemPush(redeem) {
  const size = redeem.length / 2;
  const byte = size.toString(16).padStart(2, '0');
  return size <= 75 ? byte : '4c' + byte;
}

function p2shWitnessShape(witness) {
  if (typeof witness !== 'string' || !allSignature(witness.slice(0, 132))) return false;
  const offset = witness.startsWith('4c', 132) ? 136 : 134;
  const redeem = witness.slice(offset);
  if (witness.slice(132, offset) !== redeemPush(redeem)) return false;
  if (/^7620[0-9a-f]{64}ac7c20[0-9a-f]{64}ac9b$/.test(redeem)) return true;
  const firstCheck = redeem.slice(2, 70);
  const lastCheck = redeem.slice(-70, -2);
  if (redeem.startsWith('76') && redeem.endsWith('68') &&
      [firstCheck, lastCheck].every(check => /^20[0-9a-f]{64}ac$/.test(check))) {
    const delayedTiming = redeem.slice(78, -70);
    if (delayedTiming.endsWith('b0') && isTimeLockPrefix(delayedTiming) &&
        redeem === roleTimedRedeem(PROGRAMMABLE_KAS_OWNER_RELEASE_DELAYED_RECOVERY, firstCheck, lastCheck, delayedTiming)) return true;
    const escrowPrefix = '76' + firstCheck + '63' + allowedDestinationPrefix('0000' + firstCheck) + firstCheck + '67';
    const escrowSuffix = allowedDestinationPrefix('0000' + lastCheck) + lastCheck + '68';
    if (!redeem.startsWith(escrowPrefix) || !redeem.endsWith(escrowSuffix)) return false;
    const escrowTiming = redeem.slice(escrowPrefix.length, -escrowSuffix.length);
    return firstCheck !== lastCheck && escrowTiming.endsWith('b0') && isTimeLockPrefix(escrowTiming);
  }
  if (!/^20[0-9a-f]{64}ac$/.test(redeem.slice(-68))) return false;
  const prefix = redeem.slice(0, -68);
  if (prefix === '' || isTimeLockPrefix(prefix)) return true;
  const constraint = prefix.match(/b4518800c3(?:24|25)([0-9a-f]{72}(?:[0-9a-f]{2})?)88$/);
  if (!constraint || !destinationScriptShape.test(constraint[1]) || constraint[0] !== allowedDestinationPrefix(constraint[1])) return false;
  const time = prefix.slice(0, constraint.index);
  return time === '' || (time.endsWith('b0') && isTimeLockPrefix(time));
}

export function programmableKasScript(k, policy, ownerAddress, term, destinationAddress) {
  const network = addressNetwork(ownerAddress);
  const networkId = programmableKasNetworkId(network);
  if (!policyNames.has(policy) || !k.Address.validate(ownerAddress)) invalid();
  const absolute = programmableKasHasAbsoluteTimeLock(policy);
  const roleTimed = programmableKasHasRoleTimedRelease(policy);
  const relative = policy === PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK;
  const time = absolute || roleTimed || relative ? numberText(term, {
    max: relative ? PROGRAMMABLE_KAS_SEQUENCE_MAX : PROGRAMMABLE_KAS_DAA_MAX,
  }) : null;
  const destinationScriptPublicKey = programmableKasHasAllowedDestination(policy)
    ? programmableKasDestinationScript(k, absolute ? destinationAddress : term, network) : null;
  const recoveryKey = policy === PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY ? recoveryPublicKey(k, term, network) : null;
  const participantKey = roleTimed ? recoveryPublicKey(k, destinationAddress, network) : null;
  if (policy === PROGRAMMABLE_KAS_ESCROW_REFUND && ownerAddress === destinationAddress) invalid();
  const owner = new k.Address(ownerAddress);
  let script, ownerKey, ownerRoundTrip, builder, withTarget, withTimeLock, withDestination, withKey, withCheckSig, address;
  try {
    if (owner.toString() !== ownerAddress) invalid();
    if (policy === 'protect-kas') {
      script = k.payToAddressScript(owner);
      return Object.freeze({ address: ownerAddress, scriptPublicKey: scriptHex(script), redeemScript: null });
    }
    if (owner.version !== 'PubKey') invalid();
    ownerKey = k.XOnlyPublicKey.fromAddress(owner);
    ownerRoundTrip = ownerKey.toAddress(networkId);
    if (ownerRoundTrip.toString() !== ownerAddress || !hash(ownerKey.toString())) invalid();
    const ownerCheck = '20' + ownerKey.toString() + 'ac';
    const timing = time === null ? '' : timeLockPrefix(time, relative ? 'b1' : 'b0');
    const recipient = destinationScriptPublicKey ? allowedDestinationPrefix(destinationScriptPublicKey) : '';
    // Legacy stack: duplicate the signature, check the owner, then check the recovery key and OR the results.
    const expectedRedeem = participantKey ? roleTimedRedeem(policy, ownerCheck, '20' + participantKey + 'ac', timing)
      : recoveryKey ? '76' + ownerCheck + '7c20' + recoveryKey + 'ac9b' : timing + recipient + ownerCheck;
    const options = { flags: { covenantsEnabled: true } };
    if (recoveryKey || participantKey) {
      builder = k.ScriptBuilder.fromScript(expectedRedeem, options);
    } else {
      builder = new k.ScriptBuilder(options);
      if (time !== null) {
        withTarget = relative ? builder.addSequence(time) : builder.addLockTime(time);
        withTimeLock = withTarget.addOp(relative ? k.Opcodes.OpCheckSequenceVerify : k.Opcodes.OpCheckLockTimeVerify);
      }
      if (destinationScriptPublicKey) withDestination = appendAllowedDestination(k, withTimeLock ?? builder, destinationScriptPublicKey);
      withKey = (withDestination ?? withTimeLock ?? builder).addData(ownerKey.toString());
      withCheckSig = withKey.addOp(k.Opcodes.OpCheckSig);
    }
    const redeem = withCheckSig ?? builder;
    script = redeem.createPayToScriptHashScript();
    address = k.addressFromScriptPublicKey(script, networkId);
    const redeemScript = redeem.toString();
    if (!address || redeemScript !== expectedRedeem) invalid();
    return Object.freeze({ address: address.toString(), scriptPublicKey: scriptHex(script), redeemScript,
      ...(destinationScriptPublicKey ? { destinationScriptPublicKey } : {}) });
  } finally {
    address?.free(); script?.free(); withCheckSig?.free(); withKey?.free();
    withDestination?.free(); withTimeLock?.free(); withTarget?.free(); builder?.free();
    ownerRoundTrip?.free(); ownerKey?.free(); owner.free();
  }
}

export function programmableKasWitness(k, review, signatureScript) {
  if (!allSignature(signatureScript)) invalid();
  const absolute = programmableKasHasAbsoluteTimeLock(review.policy);
  const relative = review.policy === PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK;
  const allowedDestination = programmableKasHasAllowedDestination(review.policy);
  const recovery = review.policy === PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY;
  const roleTimed = programmableKasHasRoleTimedRelease(review.policy);
  if (review.stage !== 'release' || (!absolute && !relative && !allowedDestination && !recovery && !roleTimed &&
      review.policy !== 'p2sh-owner-release')) return signatureScript;
  const redeemScript = review.redeemScript;
  if (recovery) {
    if (redeemScript !== programmableKasScript(k, review.policy, review.ownerAddress, review.recoveryAddress).redeemScript) invalid();
  } else if (roleTimed) {
    const participantAddress = review.policy === PROGRAMMABLE_KAS_ESCROW_REFUND ? review.sellerAddress : review.recoveryAddress;
    if (redeemScript !== programmableKasScript(k, review.policy, review.ownerAddress, review.targetDaa, participantAddress).redeemScript) invalid();
  } else if (allowedDestination) {
    const expected = programmableKasScript(k, review.policy, review.ownerAddress,
      absolute ? review.targetDaa : review.destinationAddress, review.destinationAddress);
    if (redeemScript !== expected.redeemScript) invalid();
  } else {
    let prefix = '';
    if (absolute) prefix = timeLockPrefix(numberText(review.targetDaa, { max: PROGRAMMABLE_KAS_DAA_MAX }), 'b0');
    if (relative) prefix = timeLockPrefix(numberText(review.delayDaa, { max: PROGRAMMABLE_KAS_SEQUENCE_MAX }), 'b1');
    if (typeof redeemScript !== 'string' || redeemScript.length !== prefix.length + 68 ||
        !redeemScript.startsWith(prefix) || !/^20[0-9a-f]{64}ac$/.test(redeemScript.slice(prefix.length))) invalid();
  }
  const builder = k.ScriptBuilder.fromScript(redeemScript, { flags: { covenantsEnabled: true } });
  try {
    const witness = builder.encodePayToScriptHashSignatureScript(signatureScript);
    const push = redeemPush(redeemScript);
    if (witness !== signatureScript + push + redeemScript || !p2shWitnessShape(witness)) invalid();
    return witness;
  } finally { builder.free(); }
}

function calculateMass(k, tx, network) {
  const networkId = programmableKasNetworkId(network);
  if (!k.updateTransactionMass(networkId, tx, 1)) invalid();
  const mass = k.calculateTransactionMass(networkId, tx, 1);
  const sdkFee = k.calculateTransactionFee(networkId, tx, 1);
  if (mass <= 0n || mass > k.maximumStandardTransactionMass() || sdkFee === undefined || sdkFee <= 0n) invalid();
  // Both activated networks use the Toccata v1 relay floor in addition to the SDK estimate.
  const { feeSompi: relayFee } = kcc20BurnRelayFeeFloor(tx);
  const fee = sdkFee > relayFee ? sdkFee : relayFee;
  return Object.freeze({ mass: mass.toString(), minimumFeeSompi: fee.toString(), storageMass: tx.storageMass.toString() });
}

/** Measure a copy so dummy signatures never reach the transaction the wallet reviews. */
export function measureProgrammableKasFee(k, tx, witnesses, network = 'testnet') {
  const measured = k.Transaction.deserializeFromSafeJSON(tx.serializeToSafeJSON());
  const inputs = measured.inputs;
  try {
    if (!Array.isArray(witnesses) || inputs.length !== witnesses.length) invalid();
    for (const [i, input] of inputs.entries()) {
      if (!allSignature(witnesses[i]) && !p2shWitnessShape(witnesses[i])) invalid();
      input.signatureScript = witnesses[i];
    }
    measured.inputs = inputs;
    return calculateMass(k, measured, network);
  } finally { inputs.forEach(input => input.free()); measured.free(); }
}

function fundingSource(k, source, publicKey, networkId) {
  if (typeof publicKey !== 'string' || !/^(02|03)[0-9a-f]{64}$/.test(publicKey)) invalid();
  const key = new k.PublicKey(publicKey);
  let address;
  try {
    address = key.toAddress(networkId);
    if (address.toString() !== source) invalid();
    return programmableKasScript(k, 'protect-kas', source);
  } finally { address?.free(); key.free(); }
}

function inputDetails(input, expected, sequence, computeBudget) {
  exact(input, ['transactionId','index','sequence','sigOpCount','computeBudget','signatureScript','utxo']);
  if (!hash(input.transactionId) || !Number.isInteger(input.index) || input.index < 0 || input.index > 0xffffffff ||
      input.sequence !== sequence || input.sigOpCount !== 0 || input.computeBudget !== computeBudget || input.signatureScript !== '') invalid();
  const utxo = input.utxo;
  exact(utxo, ['address','amount','scriptPublicKey','blockDaaScore','isCoinbase','covenantId']);
  if ((utxo.address !== null && utxo.address !== expected.address) || utxo.isCoinbase !== false ||
      utxo.scriptPublicKey !== expected.scriptPublicKey || utxo.covenantId !== expected.covenantId) invalid();
  numberText(utxo.blockDaaScore, { zero: true });
  return { outpoint: input.transactionId + ':' + input.index, value: numberText(utxo.amount) };
}

function genesisId(k, tx, fundingInput) {
  const outputs = tx.outputs;
  let id;
  try {
    id = k.covenantId({ transactionId: fundingInput.transactionId, index: fundingInput.index }, [{ index: 0, output: outputs[0] }]);
    return id.toString();
  } finally { id?.free(); outputs.forEach(output => output.free()); }
}

function requireReleaseViability(k, lock, releaseScriptPublicKey, amount, { lockTime, sequence, witness, label, computeBudget, network }) {
  const released = amount - constrainedReleaseFee;
  if (released <= 0n) throw Error(`The ${label} amount must cover its 0.1 KAS release fee.`);
  const output = lock.outputs[0];
  const preview = k.Transaction.deserializeFromSafeJSON(JSON.stringify({
    ...lock,
    inputs: [{
      transactionId: lock.id, index: 0, sequence, sigOpCount: 0, computeBudget,
      signatureScript: '', utxo: {
        address: null, amount: output.value, scriptPublicKey: output.scriptPublicKey,
        blockDaaScore: '0', isCoinbase: false, covenantId: output.covenant.covenantId,
      },
    }],
    outputs: [{ value: released.toString(), scriptPublicKey: releaseScriptPublicKey, covenant: null }],
    lockTime,
    storageMass: '0',
  }));
  try {
    const mass = measureProgrammableKasFee(k, preview, [witness], network);
    if (BigInt(mass.minimumFeeSompi) > constrainedReleaseFee)
      throw Error(`The ${label} amount does not support a standard release at its 0.1 KAS fee.`);
  } finally { preview.free(); }
}

/** Verify the transaction and signed receipt shapes. Separate node proof establishes chain state. */
export async function inspectProgrammableKasRequest(k, request, { now = Date.now(), allowExpired = false } = {}) {
  const absolute = programmableKasHasAbsoluteTimeLock(request?.policy);
  const roleTimed = programmableKasHasRoleTimedRelease(request?.policy);
  const escrow = request?.policy === PROGRAMMABLE_KAS_ESCROW_REFUND;
  const relative = request?.policy === PROGRAMMABLE_KAS_RELATIVE_SEQUENCE_LOCK;
  const allowedDestination = programmableKasHasAllowedDestination(request?.policy);
  const recovery = request?.policy === PROGRAMMABLE_KAS_IMMEDIATE_RECOVERY;
  const timed = absolute || relative || roleTimed;
  const constrained = timed || allowedDestination || recovery;
  const timingFields = absolute || roleTimed ? absoluteTimeFields : relative ? ['delayDaa'] : [];
  const participantField = escrow ? 'sellerAddress' : 'recoveryAddress';
  const addressFields = allowedDestination ? ['destinationAddress'] : recovery || roleTimed ? [participantField] : [];
  exact(request, [...requestFields, ...timingFields, ...addressFields]);
  const network = request.network;
  const networkId = programmableKasNetworkId(network);
  const isLock = request.stage === 'lock';
  if (!Number.isSafeInteger(now) || now < 0 || request.kind !== 'oma-app-request' || request.version !== 1 ||
      request.profile !== PROGRAMMABLE_KAS_PROFILE || request.origin !== origin ||
      (!isLock && request.stage !== 'release') || !policyNames.has(request.policy) ||
      !uuid(request.requestId) || !uuid(request.operationId) || !hash(request.bindingId) || !Number.isSafeInteger(request.createdAt) ||
      !Number.isSafeInteger(request.expiresAt) || request.createdAt < 0 || request.createdAt > now + 60000 ||
      request.expiresAt <= request.createdAt || request.expiresAt - request.createdAt > 600000 ||
      (!allowExpired && request.expiresAt <= now) || !Array.isArray(request.transactions) || request.transactions.length !== 1) invalid();
  if (constrained && isLock && request.ownerAddress !== request.source) invalid();
  if (addressNetwork(request.ownerAddress) !== network) invalid();
  if (absolute || roleTimed) {
    const start = numberText(request.startDaa, { zero: true, max: PROGRAMMABLE_KAS_DAA_MAX });
    const delay = numberText(request.delayDaa, { max: PROGRAMMABLE_KAS_DAA_MAX });
    const target = numberText(request.targetDaa, { max: PROGRAMMABLE_KAS_DAA_MAX });
    if (start + delay !== target) invalid();
  }
  if (relative) numberText(request.delayDaa, { max: PROGRAMMABLE_KAS_SEQUENCE_MAX });
  const lockedAmount = numberText(request.amountSompi);
  const maxFee = numberText(request.maxFeeSompi, { max: PROGRAMMABLE_KAS_MAX_FEE_SOMPI });
  const ordinary = fundingSource(k, request.source, request.publicKey, networkId);
  const term = relative ? request.delayDaa : absolute || roleTimed ? request.targetDaa :
    recovery ? request.recoveryAddress : request.destinationAddress;
  const participantAddress = roleTimed ? request[participantField] : request.destinationAddress;
  const locked = programmableKasScript(k, request.policy, request.ownerAddress, term, participantAddress);
  const releaseScriptPublicKey = locked.destinationScriptPublicKey ?? ordinary.scriptPublicKey;
  const releaseBudget = programmableKasReleaseComputeBudget(request.policy);
  let releaseRole = null;
  if (isLock) {
    if (request.sourceCovenantId !== null || request.lockProof !== null) invalid();
  } else {
    const ownerSigns = request.ownerAddress === request.source;
    if (roleTimed) {
      releaseRole = programmableKasRoleTimedReleaseRole(request.policy, request.ownerAddress, participantAddress, request.source);
      if (!releaseRole) invalid();
    } else {
      if (!ownerSigns && !(recovery && request.recoveryAddress === request.source)) invalid();
      if (recovery) releaseRole = ownerSigns ? 'owner' : 'recovery';
    }
    if (!hash(request.sourceCovenantId)) invalid();
    exact(request.lockProof, ['request', 'result']);
    // A release may only contain one prior lock, preventing recursive receipt chains.
    const prior = request.lockProof.request;
    if (prior?.stage !== 'lock' || prior.lockProof !== null || prior.requestId === request.requestId ||
        prior.operationId === request.operationId || prior.policy !== request.policy || prior.network !== network ||
        prior.ownerAddress !== request.ownerAddress ||
        prior.amountSompi !== request.amountSompi || prior.createdAt > request.createdAt) invalid();
    if ((absolute || roleTimed) && absoluteTimeFields.some(field => prior[field] !== request[field])) invalid();
    if (relative && prior.delayDaa !== request.delayDaa) invalid();
    if (allowedDestination && prior.destinationAddress !== request.destinationAddress) invalid();
    if ((recovery || roleTimed) && prior[participantField] !== request[participantField]) invalid();
  }

  const safe = parse(request.transactions[0]);
  exact(safe, transactionFields);
  const releaseRequiresDaa = roleTimed && programmableKasRoleRequiresDaa(releaseRole);
  const expectedLockTime = !isLock && (absolute || releaseRequiresDaa) ? request.targetDaa : '0';
  const expectedSequence = relative && !isLock ? request.delayDaa : '0';
  if (!hash(safe.id) || safe.version !== 1 || safe.subnetworkId !== '0'.repeat(40) || safe.lockTime !== expectedLockTime ||
      safe.gas !== '0' || safe.payload !== '' || !Array.isArray(safe.inputs) || safe.inputs.length < 1 ||
      safe.inputs.length > (isLock ? 8 : 1) || !Array.isArray(safe.outputs) || safe.outputs.length !== (isLock ? 2 : 1)) invalid();
  numberText(safe.storageMass, { zero: true });

  const expected = isLock ? { ...ordinary, covenantId: null } : { ...locked, covenantId: request.sourceCovenantId };
  const points = new Set();
  let totalIn = 0n;
  for (const input of safe.inputs) {
    const { outpoint, value } = inputDetails(input, expected, expectedSequence, isLock ? 10 : releaseBudget);
    if (points.has(outpoint)) invalid();
    points.add(outpoint);
    totalIn += value;
  }
  if (totalIn > maxUint64 || (!isLock && totalIn !== lockedAmount)) invalid();
  const sourceDaa = relative && !isLock ? safe.inputs[0].utxo.blockDaaScore : null;
  const relativeTargetDaa = sourceDaa === null ? null : programmableKasRelativeTargetDaa(sourceDaa, request.delayDaa);

  let totalOut = 0n;
  for (const [index, output] of safe.outputs.entries()) {
    exact(output, ['value','scriptPublicKey','covenant']);
    if (isLock && index === 0) {
      exact(output.covenant, ['authorizingInput','covenantId']);
      if (output.scriptPublicKey !== locked.scriptPublicKey || output.value !== request.amountSompi ||
          !hash(output.covenant.covenantId) || output.covenant.authorizingInput !== 0) invalid();
    } else if (output.covenant !== null || output.scriptPublicKey !== (isLock ? ordinary.scriptPublicKey : releaseScriptPublicKey)) invalid();
    totalOut += numberText(output.value);
  }
  const fee = totalIn - totalOut;
  if (fee <= 0n || fee > maxFee || (constrained && !isLock && fee !== constrainedReleaseFee)) invalid();

  const tx = k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
  let relevantId, mass;
  try {
    tx.finalize();
    if (tx.id !== safe.id || canonical(parse(tx.serializeToSafeJSON())) !== canonical(safe)) invalid();
    relevantId = isLock ? genesisId(k, tx, safe.inputs[0]) : request.sourceCovenantId;
    if (isLock && relevantId !== safe.outputs[0].covenant.covenantId) invalid();
    const witnessReview = { stage: request.stage, policy: request.policy, redeemScript: locked.redeemScript,
      ownerAddress: request.ownerAddress, destinationAddress: request.destinationAddress, recoveryAddress: request.recoveryAddress,
      sellerAddress: request.sellerAddress, targetDaa: request.targetDaa, delayDaa: request.delayDaa };
    const dummy = programmableKasWitness(k, witnessReview,
      PROGRAMMABLE_KAS_WITNESS_PLACEHOLDER);
    mass = measureProgrammableKasFee(k, tx, safe.inputs.map(() => dummy), network);
    if (mass.storageMass !== safe.storageMass || fee < BigInt(mass.minimumFeeSompi)) invalid();
    if (constrained && isLock) {
      const releaseWitness = programmableKasWitness(k, { ...witnessReview, stage: 'release' }, PROGRAMMABLE_KAS_WITNESS_PLACEHOLDER);
      const preview = { witness: releaseWitness, computeBudget: releaseBudget, network };
      if (roleTimed) {
        const participantScript = programmableKasDestinationScript(k, participantAddress, network);
        const label = escrow ? 'Escrow / Refund lock' : 'Owner Release + Delayed Recovery lock';
        requireReleaseViability(k, safe, releaseScriptPublicKey, lockedAmount, {
          ...preview, lockTime: escrow ? request.targetDaa : '0', sequence: '0', label,
        });
        if (participantAddress !== request.ownerAddress) {
          requireReleaseViability(k, safe, participantScript, lockedAmount, {
            ...preview, lockTime: escrow ? '0' : request.targetDaa, sequence: '0', label,
          });
        }
      } else {
        requireReleaseViability(k, safe, releaseScriptPublicKey, lockedAmount, {
          ...preview, lockTime: absolute ? request.targetDaa : '0', sequence: relative ? request.delayDaa : '0',
          label: timed ? 'timed lock' : recovery ? 'Immediate Recovery lock' : 'Allowed Destination lock',
        });
      }
    }
  } finally { tx.free(); }

  let lockTransactionId = null;
  if (!isLock) {
    const { request: prior, result } = request.lockProof;
    const priorSigned = parse(result?.transactions?.[0]);
    lockTransactionId = priorSigned?.id;
    const previous = priorSigned?.outputs?.[0];
    if (safe.inputs[0].transactionId !== lockTransactionId || safe.inputs[0].index !== 0 ||
        previous?.scriptPublicKey !== locked.scriptPublicKey || previous?.value !== request.amountSompi ||
        previous?.covenant?.covenantId !== relevantId || previous?.covenant?.authorizingInput !== 0) invalid();
    await verifyProgrammableKasResult(k, prior, result, { now });
  }

  return Object.freeze({
    requestHash: await digest(request), profile: request.profile, network: request.network,
    requestId: request.requestId, operationId: request.operationId, bindingId: request.bindingId, stage: request.stage, policy: request.policy,
    source: request.source, ownerAddress: request.ownerAddress, amountSompi: request.amountSompi,
    feeSompi: fee.toString(), changeSompi: isLock ? safe.outputs[1].value : '0',
    releaseSompi: isLock ? null : safe.outputs[0].value, transactionId: safe.id, covenantId: relevantId,
    sourceOutpoint: isLock ? null : points.values().next().value, lockTransactionId,
    lockedAddress: locked.address, lockedScriptPublicKey: locked.scriptPublicKey,
    redeemScript: locked.redeemScript, inputCount: safe.inputs.length, outputCount: safe.outputs.length,
    signIndexes: Object.freeze(safe.inputs.map((_, i) => i)), ...mass,
    ...(absolute || roleTimed ? { startDaa: request.startDaa, delayDaa: request.delayDaa, targetDaa: request.targetDaa } : {}),
    ...(relative ? { delayDaa: request.delayDaa, sourceDaa, targetDaa: relativeTargetDaa } : {}),
    ...(allowedDestination ? { destinationAddress: request.destinationAddress,
      destinationScriptPublicKey: locked.destinationScriptPublicKey } : {}),
    ...(recovery ? { recoveryAddress: request.recoveryAddress, releaseRole } : {}),
    ...(roleTimed ? { [participantField]: participantAddress, releaseRole, releaseRequiresDaa } : {}),
  });
}

export async function programmableKasResultMessage(requestHash, transactions) {
  return 'OMA desktop app result v1\n' + requestHash + '\n' + await digest(transactions);
}

export async function verifyProgrammableKasResult(k, request, result, { now = Date.now() } = {}) {
  const review = await inspectProgrammableKasRequest(k, request, { now, allowExpired: true });
  exact(result, ['kind','version','requestId','requestHash','transactions','attestation']);
  if (result.kind !== 'oma-app-result' || result.version !== 1 || result.requestId !== request.requestId ||
      result.requestHash !== review.requestHash || !Array.isArray(result.transactions) || result.transactions.length !== 1 ||
      typeof result.attestation !== 'string' || !/^[0-9a-f]{128}$/.test(result.attestation)) invalid();
  const unsigned = parse(request.transactions[0]);
  const signed = parse(result.transactions[0]);
  exact(signed, transactionFields);
  if (!Array.isArray(signed.inputs) || signed.inputs.length !== unsigned.inputs.length) invalid();
  for (const input of signed.inputs) {
    const witness = input?.signatureScript;
    if (typeof witness !== 'string' || programmableKasWitness(k, review, witness.slice(0, 132)) !== witness) invalid();
    input.signatureScript = '';
  }
  if (canonical(signed) !== canonical(unsigned)) invalid();
  const tx = k.Transaction.deserializeFromSafeJSON(result.transactions[0]);
  try {
    tx.finalize();
    const mass = calculateMass(k, tx, request.network);
    if (tx.id !== review.transactionId || mass.storageMass !== unsigned.storageMass ||
        BigInt(review.feeSompi) < BigInt(mass.minimumFeeSompi)) invalid();
  } finally { tx.free(); }
  const message = await programmableKasResultMessage(result.requestHash, result.transactions);
  if (!k.verifyMessage({ message, signature: result.attestation, publicKey: request.publicKey })) invalid();
  return result;
}
