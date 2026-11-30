// Public-only Final KCC20 program proof. No keys, signing, RPC, filesystem or submit.
// Deploy, native holdings and a future signer use the same compiled holder state.
import {kcc20RelayFeeFloor} from './engine/kcc20-relay-fee.mjs';

export const KCC20_ARTIFACT_SHA256 = 'cfc59381ae12eb1b87b0309cc3fa6946be5c312ddd2b80555559a8dd4b7d5db9';
export const KCC20_TOKEN_TEMPLATE_HASH = '8e95d5912b9525a0e3bc6a87724c3bf7660a0ba967f8f27770003b6b297449a4';
export const KCC20_TRANSFER_TAG = '79c71c23';
export const KCC20_TRANSFER_DELEGATOR_TAG = 'fd3ef14a';
export const KCC20_ROTATE_OWNER_TAG = 'aad5e451';
const MAX_INT = (1n << 63n) - 1n;
const verifiedArtifacts = new WeakSet();
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const fail = () => { throw Error('Invalid Final KCC20 program or transfer plan.'); };
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = value => {
  if (typeof value !== 'string' || value.length % 2 || !/^[0-9a-f]*$/.test(value)) fail();
  return Uint8Array.from(value.match(/../g) || [], pair => parseInt(pair, 16));
};
const concat = (...parts) => {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
};
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const raw = value => {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)) fail();
  const amount = BigInt(value);
  if (amount > MAX_INT) fail();
  return amount;
};
const stateInt = value => {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
};
const scriptHex = scriptPublicKey => {
  const json = scriptPublicKey.toJSON();
  if (json.version !== 0 || !/^[0-9a-f]+$/.test(json.script)) fail();
  return '0000' + json.script;
};
const exact = (value, fields) => {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== [...fields].sort().join(',')) fail();
};
function pinnedShape(artifact) {
  const contracts = artifact?.sil_abi?.contracts;
  if (hex(Uint8Array.from(contracts?.KCC20?.compiled?.template_hash || [])) !== KCC20_TOKEN_TEMPLATE_HASH ||
      contracts?.KCC20?.entries?.transfer?.dispatch_tag !== KCC20_TRANSFER_TAG ||
      contracts?.KCC20?.entries?.transfer_delegator?.dispatch_tag !== KCC20_TRANSFER_DELEGATOR_TAG) fail();
  return contracts;
}
/** Hash-check caller-supplied public artifact bytes before any transfer encoding. */
export async function loadPinnedKcc20Artifact(artifactBytes) {
  if (!(artifactBytes instanceof Uint8Array) ||
      hex(new Uint8Array(await crypto.subtle.digest('SHA-256', artifactBytes))) !== KCC20_ARTIFACT_SHA256) fail();
  let artifact;
  try { artifact = JSON.parse(new TextDecoder().decode(artifactBytes)); } catch { fail(); }
  pinnedShape(artifact);
  freeze(artifact);
  verifiedArtifacts.add(artifact);
  return artifact;
}
/** Existing Deploy compiler, with the redeem script exposed for Final transfers. */
export function compiledProgram(k, artifact, role, ownerHex, maxSupply, initialIssue, extension, ownerScheme = 0) {
  if (!k || !verifiedArtifacts.has(artifact) || !['minter', 'holder'].includes(role) || !/^[0-9a-f]{64}$/.test(ownerHex) ||
      typeof maxSupply !== 'bigint' || maxSupply < 0n || maxSupply > MAX_INT ||
      typeof initialIssue !== 'bigint' || initialIssue < 0n || initialIssue > maxSupply ||
      !(extension instanceof Uint8Array) || extension.length !== 32 ||
      !Number.isInteger(ownerScheme) || ![0, 3].includes(ownerScheme) || role === 'minter' && ownerScheme !== 0) fail();
  const contracts = pinnedShape(artifact);
  const compiled = contracts[role === 'minter' ? 'IssuerMinter' : 'KCC20']?.compiled;
  const tokenTemplate = Uint8Array.from(contracts.KCC20.compiled.template_hash);
  const template = Uint8Array.from(compiled?.bytecode || []);
  const offset = Number(compiled?.state_span?.offset), length = Number(compiled?.state_span?.len);
  if (offset !== 1 || template[0] !== 0x6b ||
      role === 'minter' && (template.length !== 711 || length !== 117) ||
      role === 'holder' && (template.length !== 17801 || length !== 145)) fail();
  const fields = role === 'minter'
    ? [tokenTemplate, stateInt(maxSupply), stateInt(maxSupply - initialIssue), unhex(ownerHex), extension]
    : [tokenTemplate, stateInt(initialIssue), unhex(ownerHex), Uint8Array.of(ownerScheme), Uint8Array.of(0), new Uint8Array(32), extension];
  const state = concat(...fields.map(bytes => concat(Uint8Array.of(bytes.length), bytes)));
  if (state.length !== length || offset + length > template.length) fail();
  const script = concat(template.subarray(0, offset), state, template.subarray(offset + length));
  const builder = k.ScriptBuilder.fromScript(hex(script), {flags: {covenantsEnabled: true}});
  try { return {scriptPublicKey: builder.createPayToScriptHashScript(), tokenTemplateHash: hex(tokenTemplate),
    redeemScriptHex: hex(script), stateFields: fields}; }
  finally { builder.free?.(); }
}
function checkedHolder(k, artifact, state, assetCovenantId, output = false) {
  exact(state, output
    ? ['amountRaw','ownerHex','extensionCommitmentHex','scriptPublicKey','covenantId','authorizingInput',
      ...(Object.hasOwn(state, 'ownerScheme') ? ['ownerScheme'] : [])]
    : ['amountRaw','ownerHex','extensionCommitmentHex','scriptPublicKey','covenantId']);
  const amount = raw(state.amountRaw);
  if (amount === 0n || !/^[0-9a-f]{64}$/.test(state.ownerHex) || !hash(state.extensionCommitmentHex) ||
      state.covenantId !== assetCovenantId || output && state.authorizingInput !== 0 ||
      output && state.ownerScheme !== undefined && state.ownerScheme !== 3) fail();
  const program = compiledProgram(k, artifact, 'holder', state.ownerHex, amount, amount,
    unhex(state.extensionCommitmentHex), output ? state.ownerScheme ?? 0 : 0);
  if (scriptHex(program.scriptPublicKey) !== state.scriptPublicKey) {
    program.scriptPublicKey.free(); fail();
  }
  return {amount, program};
}
function signatureBytes(signatureHex) {
  // The SDK's Schnorr SIGHASH_ALL push includes a 0x41 length prefix.
  if (typeof signatureHex !== 'string' || !/^41[0-9a-f]{128}01$/.test(signatureHex)) fail();
  return unhex(signatureHex.slice(2));
}
/** One-holder, one- or two-successor public witness. No transaction is signed here. */
export async function buildKcc20TransferWitness(k, artifactBytes, plan) {
  exact(plan, ['assetCovenantId','tokenInputs','tokenOutputs','signatureScript']);
  if (!hash(plan.assetCovenantId) || !Array.isArray(plan.tokenInputs) || plan.tokenInputs.length !== 1 ||
      !Array.isArray(plan.tokenOutputs) || ![1,2].includes(plan.tokenOutputs.length)) fail();
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const sig = signatureBytes(plan.signatureScript);
  const held = [];
  try {
    const source = checkedHolder(k, artifact, plan.tokenInputs[0], plan.assetCovenantId);
    held.push(source.program.scriptPublicKey);
    const outputs = plan.tokenOutputs.map(state => {
      const result = checkedHolder(k, artifact, state, plan.assetCovenantId, true);
      held.push(result.program.scriptPublicKey);
      return result;
    });
    if (outputs.some(next => next.program.stateFields[6].some((byte, i) => byte !== source.program.stateFields[6][i])) ||
        outputs.reduce((sum, next) => sum + next.amount, 0n) !== source.amount) fail();
    const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
    try {
      for (let field = 1; field <= 6; field++) builder.addData(concat(...outputs.map(next => next.program.stateFields[field])));
      const signatureScript = builder.addData(concat(Uint8Array.of(0), sig))
        .addData(KCC20_TRANSFER_TAG).addData(unhex(source.program.redeemScriptHex)).drain();
      return Object.freeze({signatureScript, computeBudget: outputs.length === 1 ? 20 : 28});
    } finally { builder.free?.(); }
  } finally { held.forEach(script => script.free()); }
}
/** Delegator witness parts only; multi-input transfer construction remains gated. */
export async function buildKcc20DelegatorWitness(k, artifactBytes, assetCovenantId, sourceState, signatureScript) {
  if (!hash(assetCovenantId)) fail();
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const sig = signatureBytes(signatureScript);
  const source = checkedHolder(k, artifact, sourceState, assetCovenantId);
  try {
    const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
    try { return builder.addData(sig).addData(KCC20_TRANSFER_DELEGATOR_TAG)
      .addData(unhex(source.program.redeemScriptHex)).drain(); }
    finally { builder.free?.(); }
  } finally { source.program.scriptPublicKey.free(); }
}

/** Encode the existing issuer mint ABI with supplied public signature bytes.
 * This does not sign or construct a transaction. The production server witness
 * and its pinned reference vector remain the byte-parity authority. */
export async function buildKcc20MintWitness(k, artifactBytes, plan) {
  exact(plan, ['maxSupplyRaw','issuedSupplyBeforeRaw','issueAmountRaw','issuerOwnerHex',
    'recipientOwnerHex','extensionCommitmentHex','signatureScript']);
  const maxSupply = raw(plan.maxSupplyRaw), issuedBefore = raw(plan.issuedSupplyBeforeRaw);
  const issueAmount = raw(plan.issueAmountRaw);
  if (!maxSupply || !issueAmount || issuedBefore + issueAmount > maxSupply ||
      !hash(plan.issuerOwnerHex) || !hash(plan.recipientOwnerHex) || !hash(plan.extensionCommitmentHex)) fail();
  const signature = signatureBytes(plan.signatureScript);
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const contracts = pinnedShape(artifact), compiled = contracts.KCC20.compiled;
  const mint = contracts.IssuerMinter?.entries?.mint;
  if (mint?.dispatch_tag !== '1802b7b3' ||
      JSON.stringify(mint.params?.map(field => field.name)) !==
        '["owner_signature","recipient_state","gen__kcc20_prefix","gen__kcc20_suffix"]' ||
      JSON.stringify(artifact.sil_abi.structs?.KCC20State?.fields?.map(field => field.name)) !==
        '["amount","owner","owner_scheme","borrow_scheme","borrow_guard","extension_commitment"]' ||
      compiled.state_span?.offset !== 1 || compiled.state_span?.len !== 145 || compiled.bytecode.length !== 17801) fail();
  const extension = unhex(plan.extensionCommitmentHex);
  const source = compiledProgram(k, artifact, 'minter', plan.issuerOwnerHex, maxSupply, issuedBefore, extension);
  try {
    const template = Uint8Array.from(compiled.bytecode);
    const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
    try {
      const signatureScript = builder.addData(signature).addI64(issueAmount)
        .addData(unhex(plan.recipientOwnerHex)).addData(Uint8Array.of(0)).addData(Uint8Array.of(0))
        .addData(new Uint8Array(32)).addData(extension)
        .addData(template.subarray(0, 1)).addData(template.subarray(146))
        .addData('1802b7b3').addData(unhex(source.redeemScriptHex)).drain();
      return Object.freeze({signatureScript, computeBudget: 28});
    } finally { builder.free?.(); }
  } finally { source.scriptPublicKey.free(); }
}

/** Encode the pinned issuer-minter rotation ABI with supplied public signature bytes. */
export async function buildKcc20RotateOwnerWitness(k, artifactBytes, plan) {
  exact(plan, ['maxSupplyRaw','issuedSupplyRaw','ownerHex','newOwnerHex',
    'extensionCommitmentHex','signatureScript']);
  const maxSupply = raw(plan.maxSupplyRaw), issued = raw(plan.issuedSupplyRaw);
  if (!maxSupply || issued > maxSupply || !hash(plan.ownerHex) || !hash(plan.newOwnerHex) ||
      plan.ownerHex === plan.newOwnerHex || !hash(plan.extensionCommitmentHex)) fail();
  const signature = signatureBytes(plan.signatureScript);
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const rotate = pinnedShape(artifact).IssuerMinter?.entries?.rotate_owner;
  if (rotate?.dispatch_tag !== KCC20_ROTATE_OWNER_TAG ||
      JSON.stringify(rotate.params?.map(field => field.name)) !== '["owner_signature","new_owner"]' ||
      JSON.stringify(rotate.params?.map(field => field.type?.kind)) !== '["sig","pubkey"]') fail();
  const source = compiledProgram(k, artifact, 'minter', plan.ownerHex, maxSupply, issued,
    unhex(plan.extensionCommitmentHex));
  try {
    const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
    try {
      const signatureScript = builder.addData(signature).addData(unhex(plan.newOwnerHex))
        .addData(KCC20_ROTATE_OWNER_TAG).addData(unhex(source.redeemScriptHex)).drain();
      return Object.freeze({signatureScript, computeBudget: 10});
    } finally { builder.free?.(); }
  } finally { source.scriptPublicKey.free(); }
}

const sompi = value => {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value)) fail();
  const amount = BigInt(value);
  if (amount > (1n << 64n) - 1n) fail();
  return amount;
};
const outpoint = value => {
  exact(value, ['transactionId', 'index']);
  if (!hash(value.transactionId) || !Number.isInteger(value.index) || value.index < 0 || value.index > 0xffffffff) fail();
  return value.transactionId + ':' + value.index;
};
export const feeFraction = value => {
  const match = /^(0|[1-9][0-9]{0,8})(?:\.([0-9]{1,8}))?$/.exec(String(value));
  if (!match) fail();
  const scale = 10n ** BigInt(match[2]?.length || 0);
  const numerator = BigInt(match[1]) * scale + BigInt(match[2] || '0');
  if (!numerator) fail();
  return {numerator, scale};
};
const ownerAddress = (k, value, networkId) => {
  if (typeof value !== 'string' || value.length > 100 || !k.Address.validate(value)) fail();
  const address = new k.Address(value);
  try {
    if (address.version !== 'PubKey' || address.prefix !== (networkId === 'mainnet' ? 'kaspa' : 'kaspatest')) fail();
    const owner = k.XOnlyPublicKey.fromAddress(address);
    try { return owner.toString().toLowerCase(); } finally { owner.free(); }
  } finally { address.free(); }
};

/** Shared sale authority. Each token program supplies its own seller refund script. */
export async function buildOpenSaleAuthority(k, plan) {
  exact(plan, ['makerOwnerHex','refundHolderScriptPublicKey','kasPriceSompi','authorityCarrierSompi']);
  if (!k || !hash(plan.makerOwnerHex) || !/^0000aa20[0-9a-f]{64}87$/.test(plan.refundHolderScriptPublicKey)) fail();
  const price = sompi(plan.kasPriceSompi);
  const authorityCarrier = sompi(plan.authorityCarrierSompi);
  if (price > MAX_INT || authorityCarrier > MAX_INT) fail();
  const makerKas = unhex('000020' + plan.makerOwnerHex + 'ac');
  let policySpk;
  const op = k.Opcodes;
  const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
  try {
    const redeemScriptHex = builder
      .addI64(0n).addOp(op.OpOutpointTxId).addI64(1n).addOp(op.OpOutpointTxId).addOp(op.OpEqualVerify)
      .addI64(0n).addOp(op.OpOutpointIndex).addI64(0n).addOp(op.OpEqualVerify)
      .addI64(1n).addOp(op.OpOutpointIndex).addI64(1n).addOp(op.OpEqualVerify)
      .addOp(op.OpIf)
      .addOp(op.OpTxOutputCount).addI64(4n).addOp(op.OpEqualVerify)
      .addI64(0n).addOp(op.OpTxOutputSpk).addData(makerKas).addOp(op.OpEqualVerify)
      .addI64(0n).addOp(op.OpTxOutputAmount).addI64(price).addOp(op.OpEqualVerify)
      .addI64(0n).addOp(op.OpOutputCovenantId).addData(new Uint8Array(32)).addOp(op.OpEqualVerify)
      .addI64(1n).addOp(op.OpTxOutputSpk).addOp(op.OpEqualVerify)
      .addI64(2n).addOp(op.OpTxOutputSpk).addData(makerKas).addOp(op.OpEqualVerify)
      .addI64(2n).addOp(op.OpTxOutputAmount).addI64(authorityCarrier).addOp(op.OpEqualVerify)
      .addI64(2n).addOp(op.OpOutputCovenantId).addData(new Uint8Array(32)).addOp(op.OpEqualVerify)
      .addOp(op.OpTrue)
      .addOp(op.OpElse)
      .addOp(op.OpTxOutputCount).addI64(2n).addOp(op.OpEqualVerify)
      .addI64(0n).addOp(op.OpTxOutputSpk).addData(unhex(plan.refundHolderScriptPublicKey)).addOp(op.OpEqualVerify)
      .addI64(1n).addOp(op.OpTxOutputSpk).addData(makerKas).addOp(op.OpEqualVerify)
      .addI64(1n).addOp(op.OpOutputCovenantId).addData(new Uint8Array(32)).addOp(op.OpEqualVerify)
      .addData(unhex(plan.makerOwnerHex)).addOp(op.OpCheckSig)
      .addOp(op.OpEndIf).drain();
    const scriptBuilder = k.ScriptBuilder.fromScript(redeemScriptHex, {flags: {covenantsEnabled: true}});
    try { policySpk = scriptBuilder.createPayToScriptHashScript(); }
    finally { scriptBuilder.free?.(); }
    const policyScript = policySpk.toJSON().script;
    const match = /^aa20([0-9a-f]{64})87$/.exec(policyScript);
    if (!match) fail();
    const policySha256 = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', unhex(redeemScriptHex))));
    return Object.freeze({authorityOwnerHex:match[1],redeemScriptHex,policySha256,
      authorityScriptPublicKey:scriptHex(policySpk)});
  } finally {
    builder.free?.(); policySpk?.free();
  }
}

/** Public, deterministic Final KCC20 Open sale using the pinned holder program. */
export async function buildKcc20OpenSalePolicy(k, artifactBytes, plan) {
  exact(plan, ['network','assetCovenantId','amountRaw','extensionCommitmentHex',
    'makerAddress','kasPriceSompi','authorityCarrierSompi']);
  if (!k || !['mainnet','testnet'].includes(plan.network) || !hash(plan.assetCovenantId) ||
      !hash(plan.extensionCommitmentHex)) fail();
  const networkId = plan.network === 'mainnet' ? 'mainnet' : 'testnet-10';
  const makerHex = ownerAddress(k, plan.makerAddress, networkId);
  const amount = raw(plan.amountRaw);
  if (!amount) fail();
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const commitment = unhex(plan.extensionCommitmentHex);
  const refund = compiledProgram(k, artifact, 'holder', makerHex, amount, amount, commitment);
  let locked;
  try {
    const refundHolderScriptPublicKey = scriptHex(refund.scriptPublicKey);
    const authority = await buildOpenSaleAuthority(k, {makerOwnerHex:makerHex,refundHolderScriptPublicKey,
      kasPriceSompi:plan.kasPriceSompi,authorityCarrierSompi:plan.authorityCarrierSompi});
    locked = compiledProgram(k, artifact, 'holder', authority.authorityOwnerHex, amount, amount, commitment, 3);
    return Object.freeze({networkId,assetCovenantId:plan.assetCovenantId,amountRaw:plan.amountRaw,
      makerOwnerHex:makerHex,...authority,authorityCarrierSompi:plan.authorityCarrierSompi,
      kasPriceSompi:plan.kasPriceSompi,lockedHolderScriptPublicKey:scriptHex(locked.scriptPublicKey),
      refundHolderScriptPublicKey});
  } finally {
    locked?.scriptPublicKey.free(); refund.scriptPublicKey.free();
  }
}

/** One live Final holder, one authority output, optional maker remainder, and KAS funding. */
export async function assembleKcc20OpenMakerLock(k, artifactBytes, plan) {
  exact(plan, ['network','assetCovenantId','holder','fundings','makerAddress',
    'kasPriceSompi','authorityCarrierSompi','feeRate',
    ...(Object.hasOwn(plan || {}, 'amountRaw') ? ['amountRaw'] : [])]);
  if (!k || !['mainnet','testnet'].includes(plan.network) || !hash(plan.assetCovenantId)) fail();
  exact(plan.holder, ['outpoint','carrierSompi','amountRaw','ownerHex','extensionCommitmentHex',
    'scriptPublicKey','covenantId','blockDaaScore','isCoinbase']);
  if (plan.holder.covenantId !== plan.assetCovenantId || plan.holder.isCoinbase !== false ||
      !hash(plan.holder.ownerHex) || !hash(plan.holder.extensionCommitmentHex) ||
      !/^(0|[1-9][0-9]*)$/.test(plan.holder.blockDaaScore)) fail();
  const networkId = plan.network === 'mainnet' ? 'mainnet' : 'testnet-10';
  const makerHex = ownerAddress(k, plan.makerAddress, networkId);
  if (makerHex !== plan.holder.ownerHex || !Array.isArray(plan.fundings) ||
      plan.fundings.length < 1 || plan.fundings.length > 8) fail();
  const seen = new Set([outpoint(plan.holder.outpoint)]);
  for (const funding of plan.fundings) {
    exact(funding, ['outpoint','amountSompi','scriptPublicKey','covenantId','blockDaaScore','isCoinbase']);
    const key = outpoint(funding.outpoint);
    if (seen.has(key) || funding.covenantId !== null || funding.isCoinbase !== false ||
        !/^(0|[1-9][0-9]*)$/.test(funding.blockDaaScore)) fail();
    seen.add(key);
  }
  const sourceAmount = raw(plan.holder.amountRaw), amount = raw(plan.amountRaw ?? plan.holder.amountRaw);
  if (!amount || amount > sourceAmount) fail();
  const remainderAmount = sourceAmount - amount, carrier = sompi(plan.holder.carrierSompi);
  const fundingAmount = plan.fundings.reduce((sum, funding) => sum + sompi(funding.amountSompi), 0n);
  const rate = feeFraction(plan.feeRate);
  const policy = await buildKcc20OpenSalePolicy(k, artifactBytes, {
    network:plan.network,assetCovenantId:plan.assetCovenantId,amountRaw:amount.toString(),
    extensionCommitmentHex:plan.holder.extensionCommitmentHex,makerAddress:plan.makerAddress,
    kasPriceSompi:plan.kasPriceSompi,authorityCarrierSompi:plan.authorityCarrierSompi});
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const source = compiledProgram(k, artifact, 'holder', makerHex, sourceAmount, sourceAmount,
    unhex(plan.holder.extensionCommitmentHex));
  const locked = compiledProgram(k, artifact, 'holder', policy.authorityOwnerHex, amount, amount,
    unhex(plan.holder.extensionCommitmentHex), 3);
  const remainder = remainderAmount ? compiledProgram(k, artifact, 'holder', makerHex,
    remainderAmount, remainderAmount, unhex(plan.holder.extensionCommitmentHex)) : null;
  const makerKas = k.payToAddressScript(plan.makerAddress);
  let authority;
  try {
    const authorityBuilder = k.ScriptBuilder.fromScript(policy.redeemScriptHex, {flags:{covenantsEnabled:true}});
    try {authority = authorityBuilder.createPayToScriptHashScript();}
    finally {authorityBuilder.free?.();}
    if (!amount || scriptHex(source.scriptPublicKey) !== plan.holder.scriptPublicKey ||
        scriptHex(locked.scriptPublicKey) !== policy.lockedHolderScriptPublicKey ||
        scriptHex(authority) !== policy.authorityScriptPublicKey ||
        plan.fundings.some(funding => funding.scriptPublicKey !== scriptHex(makerKas))) fail();
    const witnessBuilder = new k.ScriptBuilder({flags:{covenantsEnabled:true}});
    let dummyTokenWitness, dummyFundingWitness;
    try {
      const dummySignature=concat(new Uint8Array(64),Uint8Array.of(1));
      for (let field=1;field<=6;field++) witnessBuilder.addData(concat(
        locked.stateFields[field], ...(remainder ? [remainder.stateFields[field]] : [])));
      dummyTokenWitness = witnessBuilder.addData(concat(Uint8Array.of(0),dummySignature))
        .addData(KCC20_TRANSFER_TAG).addData(unhex(source.redeemScriptHex)).drain();
      const fundingBuilder = new k.ScriptBuilder();
      try {dummyFundingWitness = fundingBuilder.addData(dummySignature).drain();}
      finally {fundingBuilder.free?.();}
    } finally { witnessBuilder.free?.(); }
    const availableChange = fundingAmount - BigInt(policy.authorityCarrierSompi) -
      (remainder ? carrier : 0n);
    if (availableChange <= 1n) fail();
    let change = availableChange / 2n;
    for (let attempt=0;attempt<12;attempt++) {
      const outputs=[];
      let tx;
      try {
        outputs.push(new k.TransactionOutput(carrier, locked.scriptPublicKey,
          new k.CovenantBinding(0,new k.Hash(plan.assetCovenantId))));
        outputs.push(new k.TransactionOutput(BigInt(policy.authorityCarrierSompi), authority));
        if (remainder) outputs.push(new k.TransactionOutput(carrier, remainder.scriptPublicKey,
          new k.CovenantBinding(0,new k.Hash(plan.assetCovenantId))));
        outputs.push(new k.TransactionOutput(change, makerKas));
        tx = new k.Transaction({version:1,inputs:[
          {previousOutpoint:plan.holder.outpoint,signatureScript:dummyTokenWitness,sequence:0n,
            sigOpCount:0,computeBudget:remainder ? 28 : 20,utxo:{outpoint:plan.holder.outpoint,amount:carrier,
              scriptPublicKey:source.scriptPublicKey.toJSON(),blockDaaScore:BigInt(plan.holder.blockDaaScore),
              isCoinbase:false,covenantId:plan.assetCovenantId}},
          ...plan.fundings.map(funding=>({previousOutpoint:funding.outpoint,signatureScript:dummyFundingWitness,
            sequence:0n,sigOpCount:0,computeBudget:10,utxo:{outpoint:funding.outpoint,
              amount:sompi(funding.amountSompi),scriptPublicKey:makerKas.toJSON(),
              blockDaaScore:BigInt(funding.blockDaaScore),isCoinbase:false}}))
        ],outputs,lockTime:0n,subnetworkId:'0'.repeat(40),gas:0n,payload:''});
        if (!k.updateTransactionMass(networkId,tx,1)) fail();
        const mass=k.calculateTransactionMass(networkId,tx,1);
        const sdkMinimum=k.calculateTransactionFee(networkId,tx,1);
        if (sdkMinimum===undefined || mass<=0n) fail();
        const requested=(mass*rate.numerator+rate.scale-1n)/rate.scale;
        const priorOmaFloor=plan.fundings.length>1?mass*100n:0n;
        const fee=[requested,sdkMinimum,priorOmaFloor].reduce((max,value)=>value>max?value:max,0n);
        const nextChange=availableChange-fee;
        if (nextChange<=0n) fail();
        if (nextChange!==change){change=nextChange;continue;}
        const inputs=tx.inputs;
        try {for (const input of inputs) input.signatureScript='';tx.inputs=inputs;}
        finally {inputs.forEach(input=>input.free());}
        tx.finalize();
        const unsignedTransaction=tx.serializeToSafeJSON();
        const roundTrip=k.Transaction.deserializeFromSafeJSON(unsignedTransaction);roundTrip.free();
        return Object.freeze({unsignedTransaction,networkId,assetCovenantId:plan.assetCovenantId,
          amountRaw:amount.toString(),holderOutpoint:plan.holder.outpoint,
          ...(remainder ? {tokenChangeRaw:remainderAmount.toString(),
            tokenChangeScriptPublicKey:scriptHex(remainder.scriptPublicKey)} : {}),
          lockedHolderScriptPublicKey:policy.lockedHolderScriptPublicKey,
          authorityScriptPublicKey:policy.authorityScriptPublicKey,
          authorityOwnerHex:policy.authorityOwnerHex,authorityCarrierSompi:policy.authorityCarrierSompi,
          policyRedeemScriptHex:policy.redeemScriptHex,policySha256:policy.policySha256,
          kasPriceSompi:policy.kasPriceSompi,feeSompi:fee.toString(),changeSompi:change.toString(),
          mass:mass.toString(),computeBudget:remainder ? 28 : 20});
      } finally {tx?.free();outputs.forEach(output=>output.free());}
    }
    fail();
  } finally {source.scriptPublicKey.free();locked.scriptPublicKey.free();remainder?.scriptPublicKey.free();makerKas.free();authority?.free();}
}

// The locked holder delegates to the authority at input 1. The transfer
// witness carries [0, 1] in place of an owner signature, as in Q6a's VM.
export async function buildKcc20OpenAuthorityWitness(k, artifactBytes, plan) {
  exact(plan, ['assetCovenantId','amountRaw','extensionCommitmentHex','authorityOwnerHex',
    'lockedHolderScriptPublicKey','recipientOwnerHex','recipientHolderScriptPublicKey']);
  if (!hash(plan.assetCovenantId) || !hash(plan.extensionCommitmentHex) ||
      !hash(plan.authorityOwnerHex) || !hash(plan.recipientOwnerHex) || !raw(plan.amountRaw)) fail();
  const artifact=await loadPinnedKcc20Artifact(artifactBytes),amount=raw(plan.amountRaw);
  const extension=unhex(plan.extensionCommitmentHex);
  const locked=compiledProgram(k,artifact,'holder',plan.authorityOwnerHex,amount,amount,extension,3);
  const recipient=compiledProgram(k,artifact,'holder',plan.recipientOwnerHex,amount,amount,extension);
  try {
    if (scriptHex(locked.scriptPublicKey)!==plan.lockedHolderScriptPublicKey ||
        scriptHex(recipient.scriptPublicKey)!==plan.recipientHolderScriptPublicKey) fail();
    const builder=new k.ScriptBuilder({flags:{covenantsEnabled:true}});
    try {
      for(let field=1;field<=6;field++)builder.addData(recipient.stateFields[field]);
      return Object.freeze({signatureScript:builder.addData(Uint8Array.of(0,1))
        .addData(KCC20_TRANSFER_TAG).addData(unhex(locked.redeemScriptHex)).drain(),computeBudget:20});
    } finally {builder.free?.();}
  } finally {locked.scriptPublicKey.free();recipient.scriptPublicKey.free();}
}

const openSpendFields=['network','assetCovenantId','makerLockTransaction','lockBlockDaaScore',
  'amountRaw','extensionCommitmentHex','makerAddress','kasPriceSompi','authorityCarrierSompi','feeRate'];
async function checkedOpenLock(k,artifactBytes,plan){
  if(!k||!['mainnet','testnet'].includes(plan.network)||!hash(plan.assetCovenantId)||
    !hash(plan.extensionCommitmentHex)||!raw(plan.amountRaw)||
    !/^(0|[1-9][0-9]*)$/.test(plan.lockBlockDaaScore)||
    typeof plan.makerLockTransaction!=='string'||plan.makerLockTransaction.length>2*1024*1024)fail();
  const policy=await buildKcc20OpenSalePolicy(k,artifactBytes,{network:plan.network,
    assetCovenantId:plan.assetCovenantId,amountRaw:plan.amountRaw,
    extensionCommitmentHex:plan.extensionCommitmentHex,makerAddress:plan.makerAddress,
    kasPriceSompi:plan.kasPriceSompi,authorityCarrierSompi:plan.authorityCarrierSompi});
  let saved,tx;try{
    saved=JSON.parse(plan.makerLockTransaction);
    tx=k.Transaction.deserializeFromSafeJSON(plan.makerLockTransaction);tx.finalize();
    const partial=saved.outputs?.length===4,changeIndex=partial?3:2;
    if(!hash(saved.id)||tx.id!==saved.id||saved.version!==1||saved.inputs?.length<2||
      saved.inputs.length>9||saved.inputs[0].utxo?.covenantId!==plan.assetCovenantId||
      saved.inputs.slice(1).some(input=>input.utxo?.covenantId!==null)||
      saved.inputs.some(input=>typeof input.signatureScript!=='string'||!input.signatureScript)||
      ![3,4].includes(saved.outputs?.length)||saved.outputs[0].scriptPublicKey!==policy.lockedHolderScriptPublicKey||
      saved.outputs[0].covenant?.covenantId!==plan.assetCovenantId||
      saved.outputs[0].covenant.authorizingInput!==0||
      saved.outputs[1].scriptPublicKey!==policy.authorityScriptPublicKey||
      BigInt(saved.outputs[1].value)!==BigInt(policy.authorityCarrierSompi)||
      saved.outputs[1].covenant!==null||
      (partial ? saved.outputs[2].covenant?.covenantId!==plan.assetCovenantId||
        saved.outputs[2].covenant.authorizingInput!==0||
        saved.outputs[2].value!==saved.outputs[0].value : saved.outputs[2].covenant!==null)||
      saved.outputs[changeIndex].covenant!==null)fail();
    const makerKas=k.payToAddressScript(plan.makerAddress);
    try{if(saved.outputs[changeIndex].scriptPublicKey!==scriptHex(makerKas))fail();}
    finally{makerKas.free();}
    const carrier=sompi(saved.outputs[0].value);
    return {policy,transactionId:saved.id,carrier,networkId:policy.networkId};
  }catch{fail();}finally{tx?.free();}
}
export function buildKcc20OpenPolicyWitness(k,plan){
  exact(plan,plan?.branch==='claim'?['redeemScriptHex','branch','recipientHolderScriptPublicKey']:
    ['redeemScriptHex','branch','signatureScript']);
  if(!k||typeof plan.redeemScriptHex!=='string'||!/^[0-9a-f]+$/.test(plan.redeemScriptHex))fail();
  const args=new k.ScriptBuilder({flags:{covenantsEnabled:true}});
  let encoded;
  try{
    if(plan.branch==='claim'){
      if(!/^0000[0-9a-f]+$/.test(plan.recipientHolderScriptPublicKey))fail();
      args.addData(unhex(plan.recipientHolderScriptPublicKey)).addI64(1n);
    }else if(plan.branch==='refund'){
      args.addData(signatureBytes(plan.signatureScript)).addI64(0n);
    }
    else fail();
    encoded=args.drain();
  }finally{args.free?.();}
  const script=k.ScriptBuilder.fromScript(plan.redeemScriptHex,{flags:{covenantsEnabled:true}});
  try{return script.encodePayToScriptHashSignatureScript(encoded);}
  finally{script.free?.();}
}
/** Unsigned public claim/refund candidates. Acceptance and live UTXO checks
 * are required in the later signing runtime, before either can be used. */
async function assembleKcc20OpenSpend(k,artifactBytes,plan,branch){
  // Plans saved before the relay floor was introduced retain their original pricing for verification.
  const relayFee = branch === 'refund' && Object.hasOwn(plan ?? {}, 'relayFee');
  const wireV1 = branch === 'refund' && Object.hasOwn(plan ?? {}, 'refundWireVersion');
  if ((relayFee && plan.relayFee !== true) || (wireV1 && (!relayFee || plan.refundWireVersion !== 1))) fail();
  exact(plan, branch === 'claim' ? [...openSpendFields, 'buyerAddress', 'recipientAddress', 'fundings'] :
    [...openSpendFields, ...(relayFee ? ['relayFee'] : []), ...(wireV1 ? ['refundWireVersion'] : [])]);
  const {policy,transactionId,carrier,networkId}=await checkedOpenLock(k,artifactBytes,plan);
  const rate=feeFraction(plan.feeRate),amount=raw(plan.amountRaw),extension=unhex(plan.extensionCommitmentHex);
  const recipientAddress=branch==='claim'?plan.recipientAddress:plan.makerAddress;
  const recipientHex=ownerAddress(k,recipientAddress,networkId);
  const artifact=await loadPinnedKcc20Artifact(artifactBytes);
  const recipient=compiledProgram(k,artifact,'holder',recipientHex,amount,amount,extension);
  const locked=compiledProgram(k,artifact,'holder',policy.authorityOwnerHex,amount,amount,extension,3);
  const makerKas=k.payToAddressScript(plan.makerAddress);
  let buyerKas,authority;
  try{
    const script=k.ScriptBuilder.fromScript(policy.redeemScriptHex,{flags:{covenantsEnabled:true}});
    try{authority=script.createPayToScriptHashScript();}finally{script.free?.();}
    if(scriptHex(locked.scriptPublicKey)!==policy.lockedHolderScriptPublicKey||
      scriptHex(authority)!==policy.authorityScriptPublicKey||
      branch==='refund'&&scriptHex(recipient.scriptPublicKey)!==policy.refundHolderScriptPublicKey)fail();
    let fundings=[],fundingAmount=0n;
    if(branch==='claim'){
      ownerAddress(k,plan.buyerAddress,networkId);
      buyerKas=k.payToAddressScript(plan.buyerAddress);
      if(!Array.isArray(plan.fundings)||plan.fundings.length<1||plan.fundings.length>8)fail();
      const seen=new Set([transactionId+':0',transactionId+':1']);
      for(const funding of plan.fundings){
        exact(funding,['outpoint','amountSompi','scriptPublicKey','covenantId','blockDaaScore','isCoinbase']);
        const key=outpoint(funding.outpoint);
        if(seen.has(key)||funding.covenantId!==null||funding.isCoinbase!==false||
          !/^(0|[1-9][0-9]*)$/.test(funding.blockDaaScore)||
          funding.scriptPublicKey!==scriptHex(buyerKas))fail();
        seen.add(key);fundingAmount+=sompi(funding.amountSompi);
      }
      fundings=plan.fundings;
    }
    const witness=await buildKcc20OpenAuthorityWitness(k,artifactBytes,{
      assetCovenantId:plan.assetCovenantId,amountRaw:plan.amountRaw,
      extensionCommitmentHex:plan.extensionCommitmentHex,authorityOwnerHex:policy.authorityOwnerHex,
      lockedHolderScriptPublicKey:policy.lockedHolderScriptPublicKey,
      recipientOwnerHex:recipientHex,recipientHolderScriptPublicKey:scriptHex(recipient.scriptPublicKey)});
    const authorityWitness=buildKcc20OpenPolicyWitness(k,branch==='claim'?
      {redeemScriptHex:policy.redeemScriptHex,branch,recipientHolderScriptPublicKey:scriptHex(recipient.scriptPublicKey)}:
      {redeemScriptHex:policy.redeemScriptHex,branch,signatureScript:'41'+'00'.repeat(64)+'01'});
    const ordinaryWitness=branch==='claim'?new k.ScriptBuilder():null;
    let dummyFundingWitness;
    try{if(ordinaryWitness)dummyFundingWitness=ordinaryWitness.addData(new Uint8Array(65)).drain();}
    finally{ordinaryWitness?.free?.();}
    const price=BigInt(policy.kasPriceSompi),authorityCarrier=BigInt(policy.authorityCarrierSompi);
    const available=branch==='claim'?fundingAmount-price:authorityCarrier;
    if(available<=1n)fail();
    let change=available/2n;
    for(let attempt=0;attempt<12;attempt++){
      const outputs=[];let tx;
      try{
        if(branch==='claim')outputs.push(new k.TransactionOutput(price,makerKas));
        outputs.push(new k.TransactionOutput(carrier,recipient.scriptPublicKey,
          new k.CovenantBinding(0,new k.Hash(plan.assetCovenantId))));
        outputs.push(new k.TransactionOutput(branch==='claim'?authorityCarrier:change,makerKas));
        if(branch==='claim')outputs.push(new k.TransactionOutput(change,buyerKas));
        tx=new k.Transaction({version:1,inputs:[
          {previousOutpoint:{transactionId,index:0},signatureScript:witness.signatureScript,sequence:0n,
            sigOpCount:0,computeBudget:witness.computeBudget,utxo:{outpoint:{transactionId,index:0},
              amount:carrier,scriptPublicKey:locked.scriptPublicKey.toJSON(),
              blockDaaScore:BigInt(plan.lockBlockDaaScore),isCoinbase:false,covenantId:plan.assetCovenantId}},
          {previousOutpoint:{transactionId,index:1},signatureScript:authorityWitness,sequence:0n,
            sigOpCount:branch==='refund'&&!wireV1?1:0,computeBudget:10,utxo:{outpoint:{transactionId,index:1},
              amount:authorityCarrier,scriptPublicKey:authority.toJSON(),
              blockDaaScore:BigInt(plan.lockBlockDaaScore),isCoinbase:false}},
          ...fundings.map(funding=>({previousOutpoint:funding.outpoint,signatureScript:dummyFundingWitness,
            sequence:0n,sigOpCount:0,computeBudget:10,utxo:{outpoint:funding.outpoint,
              amount:sompi(funding.amountSompi),scriptPublicKey:buyerKas.toJSON(),
              blockDaaScore:BigInt(funding.blockDaaScore),isCoinbase:false}}))
        ],outputs,lockTime:0n,subnetworkId:'0'.repeat(40),gas:0n,payload:''});
        if(!k.updateTransactionMass(networkId,tx,1))fail();
        const mass=k.calculateTransactionMass(networkId,tx,1),minimum=k.calculateTransactionFee(networkId,tx,1);
        if(minimum===undefined||mass<=0n)fail();
        const requested=(mass*rate.numerator+rate.scale-1n)/rate.scale;
        const priorFloor=branch==='claim'&&fundings.length>1?mass*100n:0n;
        const relayFloor = wireV1 ? kcc20OpenRefundRelayFee(tx,plan.feeRate) :
          relayFee ? kcc20RelayFeeFloor(tx).feeSompi : 0n;
        // Legacy plans must reconstruct their exact reviewed fee and transaction ID.
        const fee=(wireV1 ? [minimum,relayFloor] : [requested,minimum,priorFloor,relayFloor])
          .reduce((max,value)=>value>max?value:max,0n);
        const next=available-fee;
        if(next<=0n)fail();
        if(next!==change){change=next;continue;}
        const inputs=tx.inputs;
        try{for(const input of inputs)input.signatureScript='';tx.inputs=inputs;}
        finally{inputs.forEach(input=>input.free());}
        tx.finalize();
        const unsignedTransaction=tx.serializeToSafeJSON();
        const roundTrip=k.Transaction.deserializeFromSafeJSON(unsignedTransaction);roundTrip.free();
        return Object.freeze({unsignedTransaction,networkId,assetCovenantId:plan.assetCovenantId,
          makerLockTransactionId:transactionId,amountRaw:plan.amountRaw,policyRedeemScriptHex:policy.redeemScriptHex,
          policySha256:policy.policySha256,authorityOwnerHex:policy.authorityOwnerHex,
          lockedHolderScriptPublicKey:policy.lockedHolderScriptPublicKey,
          authorityScriptPublicKey:policy.authorityScriptPublicKey,
          recipientHolderScriptPublicKey:scriptHex(recipient.scriptPublicKey),
          recipientOwnerHex:recipientHex,authorityCarrierSompi:policy.authorityCarrierSompi,
          kasPriceSompi:policy.kasPriceSompi,holderCarrierSompi:carrier.toString(),
          feeSompi:fee.toString(),changeSompi:change.toString(),mass:mass.toString(),
          tokenComputeBudget:witness.computeBudget,authorityComputeBudget:10});
      }finally{tx?.free();outputs.forEach(output=>output.free());}
    }
    fail();
  }finally{recipient.scriptPublicKey.free();locked.scriptPublicKey.free();makerKas.free();
    buyerKas?.free();authority?.free();}
}
export const assembleKcc20OpenBuyerClaim=(k,artifactBytes,plan)=>
  assembleKcc20OpenSpend(k,artifactBytes,plan,'claim');
export function kcc20OpenRefundRelayFee(tx,rate){
  const {feeSompi,computeMass,normalizedTransientMass}=kcc20RelayFeeFloor(tx);
  const mass=computeMass>normalizedTransientMass?computeMass:normalizedTransientMass;
  const {numerator,scale}=feeFraction(rate);
  const estimate=(mass*numerator+scale-1n)/scale;
  return estimate>feeSompi?estimate:feeSompi;
}
export const assembleKcc20OpenMakerRefund=(k,artifactBytes,plan)=>
  assembleKcc20OpenSpend(k,artifactBytes,plan,'refund');

/** Assemble one public Final holder transfer. The caller still must prove live
 * outpoints, reserve funding, review the signed bytes, and recover submission. */
export async function assembleKcc20OneInputTransfer(k, artifactBytes, plan) {
  const multiFunding = Object.hasOwn(plan || {}, 'fundings');
  exact(plan, ['network', 'assetCovenantId', 'holder', multiFunding ? 'fundings' : 'funding',
    'senderAddress', 'recipientAddress', 'sendRaw', 'feeRate']);
  if (!k || !['mainnet', 'testnet'].includes(plan.network) || !hash(plan.assetCovenantId)) fail();
  const networkId = plan.network === 'mainnet' ? 'mainnet' : 'testnet-10';
  exact(plan.holder, ['outpoint', 'carrierSompi', 'amountRaw', 'ownerHex', 'extensionCommitmentHex', 'scriptPublicKey', 'covenantId', 'blockDaaScore', 'isCoinbase']);
  const fundings = multiFunding ? plan.fundings : [plan.funding];
  if (!Array.isArray(fundings) || fundings.length < 1 || fundings.length > 8) fail();
  const seenOutpoints = new Set([outpoint(plan.holder.outpoint)]);
  for (const funding of fundings) {
    exact(funding, ['outpoint', 'amountSompi', 'scriptPublicKey', 'covenantId', 'blockDaaScore', 'isCoinbase']);
    const key = outpoint(funding.outpoint);
    if (seenOutpoints.has(key) || funding.covenantId !== null || funding.isCoinbase !== false ||
        !/^[0-9a-f]+$/.test(funding.scriptPublicKey) ||
        !/^(0|[1-9][0-9]*)$/.test(funding.blockDaaScore)) fail();
    seenOutpoints.add(key);
  }
  if (plan.holder.covenantId !== plan.assetCovenantId ||
      plan.holder.isCoinbase !== false ||
      !/^[0-9a-f]{64}$/.test(plan.holder.ownerHex) || !hash(plan.holder.extensionCommitmentHex) ||
      !/^[0-9a-f]+$/.test(plan.holder.scriptPublicKey) ||
      !/^(0|[1-9][0-9]*)$/.test(plan.holder.blockDaaScore)) fail();
  const sourceRaw = raw(plan.holder.amountRaw), sendRaw = raw(plan.sendRaw);
  if (!sourceRaw || !sendRaw || sendRaw > sourceRaw) fail();
  const carrier = sompi(plan.holder.carrierSompi);
  const fundingAmount = fundings.reduce((sum, funding) => sum + sompi(funding.amountSompi), 0n);
  const rate = feeFraction(plan.feeRate);
  const senderHex = ownerAddress(k, plan.senderAddress, networkId);
  const recipientHex = ownerAddress(k, plan.recipientAddress, networkId);
  if (senderHex !== plan.holder.ownerHex || plan.senderAddress === plan.recipientAddress) fail();
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const extension = unhex(plan.holder.extensionCommitmentHex);
  const source = compiledProgram(k, artifact, 'holder', senderHex, sourceRaw, sourceRaw, extension);
  const native = k.payToAddressScript(plan.senderAddress);
  const successors = [];
  try {
    if (scriptHex(source.scriptPublicKey) !== plan.holder.scriptPublicKey ||
        fundings.some(funding => scriptHex(native) !== funding.scriptPublicKey)) fail();
    const amounts = sendRaw === sourceRaw ? [sendRaw] : [sendRaw, sourceRaw - sendRaw];
    const owners = sendRaw === sourceRaw ? [recipientHex] : [recipientHex, senderHex];
    const tokenOutputs = amounts.map((amount, index) => {
      const program = compiledProgram(k, artifact, 'holder', owners[index], amount, amount, extension);
      successors.push(program.scriptPublicKey);
      return {amountRaw: amount.toString(), ownerHex: owners[index], extensionCommitmentHex: plan.holder.extensionCommitmentHex,
        scriptPublicKey: scriptHex(program.scriptPublicKey), covenantId: plan.assetCovenantId, authorizingInput: 0};
    });
    const tokenInput = {amountRaw: sourceRaw.toString(), ownerHex: senderHex,
      extensionCommitmentHex: plan.holder.extensionCommitmentHex, scriptPublicKey: plan.holder.scriptPublicKey,
      covenantId: plan.assetCovenantId};
    const dummyOwnerSignature = '41' + '00'.repeat(64) + '01';
    const witness = await buildKcc20TransferWitness(k, artifactBytes, {
      assetCovenantId: plan.assetCovenantId, tokenInputs: [tokenInput], tokenOutputs, signatureScript: dummyOwnerSignature
    });
    const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
    let dummyFundingSignature;
    try { dummyFundingSignature = builder.addData(new Uint8Array(65)).drain(); }
    finally { builder.free?.(); }
    const availableChange = carrier + fundingAmount - carrier * BigInt(tokenOutputs.length);
    if (availableChange <= 1n) fail();
    let change = availableChange / 2n;
    for (let attempt = 0; attempt < 12; attempt++) {
      const outputObjects = [];
      let tx;
      try {
        for (const script of successors) {
          const id = new k.Hash(plan.assetCovenantId), binding = new k.CovenantBinding(0, id);
          outputObjects.push(new k.TransactionOutput(carrier, script, binding));
        }
        outputObjects.push(new k.TransactionOutput(change, native));
        tx = new k.Transaction({version: 1, inputs: [
          {previousOutpoint: plan.holder.outpoint, signatureScript: witness.signatureScript, sequence: 0n,
            sigOpCount: 0, computeBudget: witness.computeBudget, utxo: {
              outpoint: plan.holder.outpoint, amount: carrier, scriptPublicKey: source.scriptPublicKey.toJSON(),
              blockDaaScore: BigInt(plan.holder.blockDaaScore), isCoinbase: false, covenantId: plan.assetCovenantId}},
          ...fundings.map(funding => ({previousOutpoint: funding.outpoint, signatureScript: dummyFundingSignature, sequence: 0n,
            sigOpCount: 0, computeBudget: 10, utxo: {
              outpoint: funding.outpoint, amount: sompi(funding.amountSompi), scriptPublicKey: native.toJSON(),
              blockDaaScore: BigInt(funding.blockDaaScore), isCoinbase: false}}))
        ], outputs: outputObjects, lockTime: 0n, subnetworkId: '0'.repeat(40), gas: 0n, payload: ''});
        if (!k.updateTransactionMass(networkId, tx, 1)) fail();
        const mass = k.calculateTransactionMass(networkId, tx, 1);
        const sdkMinimum = k.calculateTransactionFee(networkId, tx, 1);
        if (sdkMinimum === undefined || mass <= 0n) fail();
        const requested = (mass * rate.numerator + rate.scale - 1n) / rate.scale;
        const priorOmaFloor = multiFunding ? mass * 100n : 0n;
        const fee = [requested, sdkMinimum, priorOmaFloor].reduce((max, value) => value > max ? value : max, 0n);
        const nextChange = availableChange - fee;
        if (nextChange <= 0n) fail();
        if (nextChange !== change) { change = nextChange; continue; }
        const inputs = tx.inputs;
        try { for (const input of inputs) input.signatureScript = ''; tx.inputs = inputs; }
        finally { inputs.forEach(input => input.free()); }
        tx.finalize();
        const unsignedTransaction = tx.serializeToSafeJSON();
        const roundTrip = k.Transaction.deserializeFromSafeJSON(unsignedTransaction);
        roundTrip.free();
        return Object.freeze({unsignedTransaction, networkId, assetCovenantId: plan.assetCovenantId,
          tokenOutputs: tokenOutputs.map(output => Object.freeze({...output})), tokenInput, feeSompi: fee.toString(),
          changeSompi: change.toString(), mass: mass.toString(), computeBudget: witness.computeBudget});
      } finally {
        tx?.free(); outputObjects.forEach(output => output.free());
      }
    }
    fail();
  } finally { native.free(); source.scriptPublicKey.free(); successors.forEach(script => script.free()); }
}

/** Existing personal holder Burn ABI. No selection, keys or submission. */
export function kcc20BurnComputeBudget(holderCount, inputIndex, partial) {
  if (!Number.isInteger(holderCount) || holderCount < 1 || holderCount > 5 ||
      !Number.isInteger(inputIndex) || inputIndex < 0 || inputIndex >= holderCount || typeof partial !== 'boolean') fail();
  return inputIndex ? 26 : (partial ? [20,33,46,58,71] : [13,26,38,51,64])[holderCount - 1];
}
export async function buildKcc20BurnWitness(k, artifactBytes, plan) {
  exact(plan, ['assetCovenantId','tokenInputs','tokenOutputs','burnAmountRaw','inputIndex','signatureScript']);
  if (!hash(plan.assetCovenantId) || !Array.isArray(plan.tokenInputs) || !plan.tokenInputs.length ||
      plan.tokenInputs.length > 5 || !Array.isArray(plan.tokenOutputs) || plan.tokenOutputs.length > 1) fail();
  const budget = kcc20BurnComputeBudget(plan.tokenInputs.length, plan.inputIndex, plan.tokenOutputs.length === 1);
  const burn = raw(plan.burnAmountRaw), signature = signatureBytes(plan.signatureScript);
  if (!burn) fail();
  const artifact = await loadPinnedKcc20Artifact(artifactBytes);
  const entry = artifact.sil_abi.contracts.KCC20.entries.burn;
  if (entry?.dispatch_tag !== '47795166' ||
      JSON.stringify(entry.params?.map(p => p.name)) !== '["next_states","burn_amount","witness"]') fail();
  const held = [];
  try {
    const inputs = plan.tokenInputs.map(state => {
      const result = checkedHolder(k, artifact, state, plan.assetCovenantId);
      held.push(result.program.scriptPublicKey); return result;
    });
    const outputs = plan.tokenOutputs.map(state => {
      const result = checkedHolder(k, artifact, state, plan.assetCovenantId, true);
      held.push(result.program.scriptPublicKey); return result;
    });
    const owner = plan.tokenInputs[0].ownerHex, extension = plan.tokenInputs[0].extensionCommitmentHex;
    if ([...plan.tokenInputs,...plan.tokenOutputs].some(s => s.ownerHex !== owner || s.extensionCommitmentHex !== extension)) fail();
    const total = inputs.reduce((sum, input) => sum + input.amount, 0n), remainder = outputs[0]?.amount ?? 0n;
    if (total > MAX_INT || total !== burn + remainder) fail();
    if (plan.inputIndex > 0) return Object.freeze({computeBudget: budget,
      signatureScript: await buildKcc20DelegatorWitness(k, artifactBytes, plan.assetCovenantId,
        plan.tokenInputs[plan.inputIndex], plan.signatureScript)});
    const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
    try {
      for (let field = 1; field <= 6; field++) builder.addData(outputs[0]?.program.stateFields[field] ?? new Uint8Array(0));
      return Object.freeze({computeBudget: budget, signatureScript: builder.addI64(burn).addData(signature)
        .addData('47795166').addData(unhex(inputs[0].program.redeemScriptHex)).drain()});
    } finally { builder.free?.(); }
  } finally { held.forEach(script => script.free()); }
}
