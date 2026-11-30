// Public-only review of the qualified personal KCC20 genesis shape.
// This module cannot sign, submit, query an account, or read a wallet file.
import {canonical,digest} from './transaction-review.mjs';
import {compiledProgram,loadPinnedKcc20Artifact,KCC20_ARTIFACT_SHA256} from './kcc20-program.mjs';
export {KCC20_ARTIFACT_SHA256} from './kcc20-program.mjs';

export const KCC20_DEPLOY_PROFILE = 'oma-kcc20-deploy-v1';
export const KCC20_PROFILE_SHA256 = '03963c38bb9ea528a519f73dee82e76010688ec3113a36e64dc0ba838910f91e';
const MAX_INT = (1n << 63n) - 1n;
const POLICY_PREFIX = new TextEncoder().encode('OMA-KCC20-POLICY-V1\0');
const fail = () => { throw Error('Invalid KCC20 Deploy request.'); };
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
const sha = async bytes => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
function exact(value, fields) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).sort().join(',') !== [...fields].sort().join(',')) fail();
}
function amount(value, {zero = false, max = null} = {}) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,38})$/.test(value)) fail();
  const n = BigInt(value);
  if ((!zero && n === 0n) || max !== null && n > max) fail();
  return n;
}
function networkId(network) { return network === 'mainnet' ? 'mainnet' : 'testnet-10'; }
function scriptHex(scriptPublicKey) {
  const json = scriptPublicKey.toJSON();
  if (json.version !== 0 || !/^[0-9a-f]+$/.test(json.script)) fail();
  return '0000' + json.script;
}
async function extensionCommitment(policyHash) {
  return policyHash === null ? new Uint8Array(32) : unhex(await sha(concat(POLICY_PREFIX, new TextEncoder().encode(policyHash))));
}

/**
 * Validate an immutable public request against the exact compiled program.
 * `artifactBytes` are supplied by the caller; their hash is pinned here.
 * No returned value is a signature or authorization to submit.
 */
export async function inspectKcc20DeployRequest(k, request, artifactBytes, {now = Date.now(), allowExpired = false} = {}) {
  if (!k || !Number.isSafeInteger(now) || !(artifactBytes instanceof Uint8Array) || await sha(artifactBytes) !== KCC20_ARTIFACT_SHA256) fail();
  let artifact;
  try { artifact = await loadPinnedKcc20Artifact(artifactBytes); } catch { fail(); }
  exact(request, ['kind','version','profile','requestId','operationId','stage','origin','network','createdAt','expiresAt','source','publicKey','token','program','transactions']);
  if (request.kind !== 'oma-app-request' || request.version !== 1 || request.profile !== KCC20_DEPLOY_PROFILE || request.stage !== 'deploy' ||
      !uuid(request.requestId) || !uuid(request.operationId) || !['mainnet','testnet'].includes(request.network) ||
      !Number.isSafeInteger(request.createdAt) || !Number.isSafeInteger(request.expiresAt) || request.createdAt < 0 ||
      request.createdAt > now + 60000 || !allowExpired && request.expiresAt <= now || request.expiresAt <= request.createdAt ||
      request.expiresAt - request.createdAt > 10 * 60 * 1000) fail();
  if (typeof request.origin !== 'string' || request.origin.length > 160) fail();
  let origin;
  try { origin = new URL(request.origin); } catch { fail(); }
  if (origin.origin !== request.origin || origin.username || origin.password ||
      !(origin.protocol === 'https:' || origin.protocol === 'http:' && ['127.0.0.1','127.0.0.2','localhost'].includes(origin.hostname))) fail();
  if (typeof request.publicKey !== 'string' || !/^(02|03)[0-9a-f]{64}$/.test(request.publicKey) ||
      typeof request.source !== 'string' || !request.source.startsWith(request.network === 'mainnet' ? 'kaspa:' : 'kaspatest:') ||
      !k.Address.validate(request.source)) fail();
  const publicKey = new k.PublicKey(request.publicKey);
  let ownerHex;
  try {
    const address = publicKey.toAddress(networkId(request.network));
    try { if (address.toString() !== request.source) fail(); } finally { address.free(); }
    const owner = publicKey.toXOnlyPublicKey();
    try { ownerHex = owner.toString().toLowerCase(); } finally { owner.free(); }
  } finally { publicKey.free(); }

  exact(request.token, ['name','symbol','decimals','maxSupplyRaw','initialIssueRaw','transferRule','policyHash']);
  const token = request.token;
  if (typeof token.name !== 'string' || !token.name.trim() || token.name !== token.name.trim() || token.name.length > 64 ||
      typeof token.symbol !== 'string' || !/^[A-Z0-9]{2,16}$/.test(token.symbol) ||
      !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 18 || token.transferRule !== 'owner_signature_required' ||
      token.policyHash !== null && (typeof token.policyHash !== 'string' || !token.policyHash.trim() || token.policyHash !== token.policyHash.trim() || token.policyHash.length > 128)) fail();
  const maxSupply = amount(token.maxSupplyRaw, {max: MAX_INT});
  const initialIssue = amount(token.initialIssueRaw, {zero: true, max: MAX_INT});
  if (initialIssue > maxSupply) fail();
  const extension = await extensionCommitment(token.policyHash);
  exact(request.program, ['artifactSha256','profileSha256','tokenTemplateHash','extensionCommitmentHex']);
  if (request.program.artifactSha256 !== KCC20_ARTIFACT_SHA256 || request.program.profileSha256 !== KCC20_PROFILE_SHA256 ||
      !hash(request.program.tokenTemplateHash) || request.program.extensionCommitmentHex !== hex(extension)) fail();
  if (!Array.isArray(request.transactions) || request.transactions.length !== 1 || typeof request.transactions[0] !== 'string' || request.transactions[0].length > 262144) fail();
  let safe;
  try { safe = JSON.parse(request.transactions[0]); } catch { fail(); }
  exact(safe, ['id','version','inputs','outputs','subnetworkId','lockTime','gas','storageMass','payload']);
  const programCount = initialIssue > 0n ? 2 : 1;
  if (!hash(safe.id) || safe.version !== 1 || safe.subnetworkId !== '0'.repeat(40) || safe.lockTime !== '0' || safe.gas !== '0' || safe.payload !== '' ||
      !Array.isArray(safe.inputs) || safe.inputs.length < 1 || safe.inputs.length > 8 ||
      !Array.isArray(safe.outputs) || safe.outputs.length !== programCount + 1) fail();
  amount(safe.storageMass, {zero: true});
  const nativeScript = k.payToAddressScript(request.source);
  const minter = compiledProgram(k, artifact, 'minter', ownerHex, maxSupply, initialIssue, extension);
  const holder = programCount === 2 ? compiledProgram(k, artifact, 'holder', ownerHex, maxSupply, initialIssue, extension) : null;
  const programScripts = [minter.scriptPublicKey, ...(holder ? [holder.scriptPublicKey] : [])];
  let tx, dummy;
  try {
    if (minter.tokenTemplateHash !== request.program.tokenTemplateHash || holder && holder.tokenTemplateHash !== minter.tokenTemplateHash) fail();
    const seen = new Set(), nativeHex = scriptHex(nativeScript);
    let totalIn = 0n, totalOut = 0n;
    for (const input of safe.inputs) {
      exact(input, ['transactionId','index','sequence','sigOpCount','computeBudget','signatureScript','utxo']);
      if (!hash(input.transactionId) || !Number.isSafeInteger(input.index) || input.index < 0 || input.index > 65535 ||
          input.sequence !== '0' || input.sigOpCount !== 0 || input.computeBudget !== 10 || input.signatureScript !== '') fail();
      const outpoint = input.transactionId + ':' + input.index;
      if (seen.has(outpoint)) fail();
      seen.add(outpoint);
      exact(input.utxo, ['address','amount','scriptPublicKey','blockDaaScore','isCoinbase','covenantId']);
      // RPC references can retain a redundant address annotation. The script
      // must still independently derive from this exact selected source.
      if (input.utxo.address !== null && input.utxo.address !== request.source ||
          input.utxo.covenantId !== null || input.utxo.isCoinbase !== false || input.utxo.scriptPublicKey !== nativeHex) fail();
      totalIn += amount(input.utxo.amount);
      amount(input.utxo.blockDaaScore, {zero: true});
    }
    const outputScripts = [...programScripts.map(scriptHex), nativeHex];
    for (const [index, output] of safe.outputs.entries()) {
      exact(output, ['value','scriptPublicKey','covenant']);
      if (output.scriptPublicKey !== outputScripts[index]) fail();
      totalOut += amount(output.value);
      if (index === programCount) { if (output.covenant !== null) fail(); }
      else {
        exact(output.covenant, ['authorizingInput','covenantId']);
        if (output.covenant.authorizingInput !== 0 || !hash(output.covenant.covenantId)) fail();
      }
    }
    const genesisOutputs = programScripts.map((scriptPublicKey, index) => new k.TransactionOutput(BigInt(safe.outputs[index].value), scriptPublicKey));
    let expectedId;
    try {
      const id = k.covenantId({transactionId: safe.inputs[0].transactionId, index: safe.inputs[0].index}, genesisOutputs.map((output, index) => ({index, output})));
      try { expectedId = id.toString(); } finally { id.free(); }
    } finally { genesisOutputs.forEach(output => output.free()); }
    for (let index = 0; index < programCount; index++) if (safe.outputs[index].covenant.covenantId !== expectedId) fail();
    const feeSompi = totalIn - totalOut;
    if (feeSompi <= 0n) fail();
    tx = k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
    tx.finalize();
    if (tx.id !== safe.id) fail();
    dummy = k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
    const builder = new k.ScriptBuilder({flags: {covenantsEnabled: true}});
    let dummySignature;
    try { dummySignature = builder.addData(new Uint8Array(65)).drain(); }
    finally { builder.free?.(); }
    const inputs = dummy.inputs;
    try {
      for (const input of inputs) input.signatureScript = dummySignature;
      dummy.inputs = inputs;
    } finally { inputs.forEach(input => input.free()); }
    if (!k.updateTransactionMass(networkId(request.network), dummy, 1) || String(dummy.storageMass) !== safe.storageMass) fail();
    const mass = k.calculateTransactionMass(networkId(request.network), dummy, 1);
    const minimumFee = k.calculateTransactionFee(networkId(request.network), dummy, 1);
    if (mass > k.maximumStandardTransactionMass() || minimumFee === undefined || feeSompi < minimumFee) fail();
    const genesisKasSompi = safe.outputs.slice(0, programCount).reduce((sum, output) => sum + BigInt(output.value), 0n);
    return Object.freeze({profile: KCC20_DEPLOY_PROFILE, network: request.network, source: request.source,
      name: token.name, symbol: token.symbol, decimals: token.decimals, maxSupplyRaw: token.maxSupplyRaw,
      initialIssueRaw: token.initialIssueRaw, policyHash: token.policyHash, extensionCommitmentHex: hex(extension),
      assetCovenantId: expectedId, feeSompi: feeSompi.toString(), changeSompi: safe.outputs[programCount].value,
      genesisKasSompi: genesisKasSompi.toString(), inputCount: safe.inputs.length, outputCount: safe.outputs.length, transactionId: safe.id});
  } finally {
    dummy?.free(); tx?.free();
    nativeScript.free();
    for (const script of programScripts) script.free();
  }
}

/** Verify the saved public result against the exact unsigned KCC20 genesis. */
export async function verifyKcc20DeployResult(k, request, result, artifactBytes, {now = Date.now()} = {}) {
  await inspectKcc20DeployRequest(k, request, artifactBytes, {now, allowExpired: true});
  exact(result, ['kind','version','requestId','requestHash','transactions','attestation']);
  if (result.kind !== 'oma-app-result' || result.version !== 1 || result.requestId !== request.requestId ||
      result.requestHash !== await digest(request) || !Array.isArray(result.transactions) || result.transactions.length !== 1 ||
      typeof result.attestation !== 'string' || !/^[0-9a-f]{128}$/.test(result.attestation)) fail();
  const text = result.transactions[0];
  if (typeof text !== 'string' || text.length > 262144) fail();
  let signed, unsigned;
  try { signed = JSON.parse(text); unsigned = JSON.parse(request.transactions[0]); } catch { fail(); }
  if (!Array.isArray(signed.inputs) || signed.inputs.length !== unsigned.inputs.length) fail();
  for (const input of signed.inputs) {
    if (typeof input.signatureScript !== 'string' || !/^41[0-9a-f]{128}01$/.test(input.signatureScript)) fail();
    input.signatureScript = '';
  }
  const signedMass = signed.storageMass;
  signed.storageMass = unsigned.storageMass;
  if (canonical(signed) !== canonical(unsigned)) throw Error('KCC20 signed transaction differs from its stored plan.');
  const tx = k.Transaction.deserializeFromSafeJSON(text);
  try {
    tx.finalize();
    if (tx.id !== unsigned.id || signedMass !== String(tx.storageMass)) fail();
    const network = networkId(request.network);
    const paid = unsigned.inputs.reduce((sum, input) => sum + BigInt(input.utxo.amount), 0n) -
      unsigned.outputs.reduce((sum, output) => sum + BigInt(output.value), 0n);
    const required = k.calculateTransactionFee(network, tx, 1);
    if (required === undefined || paid < required || k.calculateTransactionMass(network, tx, 1) > k.maximumStandardTransactionMass()) fail();
  } finally { tx.free(); }
  const message = 'OMA desktop app result v1\n' + result.requestHash + '\n' + await digest(result.transactions);
  if (!k.verifyMessage({message, signature: result.attestation, publicKey: request.publicKey})) throw Error('App result public-key attestation is invalid.');
  return result;
}
