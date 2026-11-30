// Public-only qualification of the existing personal issuer-minter Issue.
// No keys, signing, input selection, RPC, journal mutation or submission.
import {canonical,digest} from './transaction-review.mjs';
import {compiledProgram,loadPinnedKcc20Artifact,buildKcc20MintWitness,
  KCC20_ARTIFACT_SHA256,KCC20_TOKEN_TEMPLATE_HASH} from './kcc20-program.mjs';
import {KCC20_PROFILE_SHA256} from './kcc20-deploy-request.mjs';

export const KCC20_ISSUE_PROFILE = 'oma-kcc20-issue-v1';
const MAX_INT = (1n << 63n) - 1n, MAX_SOMPI = (1n << 64n) - 1n;
const fail = () => { throw Error('Invalid KCC20 Issue request.'); };
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = value => Uint8Array.from(value.match(/../g) || [], pair => parseInt(pair, 16));
function exact(value, fields) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).sort().join(',') !== [...fields].sort().join(',')) fail();
}
function amount(value, {zero = false, max = MAX_SOMPI} = {}) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value)) fail();
  const n = BigInt(value);
  if (!zero && n === 0n || n > max) fail();
  return n;
}
const scriptHex = script => {
  const json = script.toJSON();
  if (json.version !== 0 || !/^[0-9a-f]+$/.test(json.script)) fail();
  return '0000' + json.script;
};
function recipientOwner(k, value, network) {
  if (typeof value !== 'string' || value.length > 100 || !k.Address.validate(value)) fail();
  const address = new k.Address(value);
  let owner;
  try {
    if (address.version !== 'PubKey' || address.prefix !== (network === 'mainnet' ? 'kaspa' : 'kaspatest')) fail();
    owner = k.XOnlyPublicKey.fromAddress(address);
    return owner.toString().toLowerCase();
  } finally { owner?.free(); address.free(); }
}
async function extensionFor(policyHash) {
  if (policyHash === null) return '00'.repeat(32);
  const bytes = new TextEncoder().encode('OMA-KCC20-POLICY-V1\0' + policyHash);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}
const parse = text => {
  if (typeof text !== 'string' || text.length > 262144) fail();
  try { return JSON.parse(text); } catch { fail(); }
};
function fill(tx, signatures) {
  const inputs = tx.inputs;
  try {
    if (inputs.length !== signatures.length) fail();
    for (const [index, input] of inputs.entries()) input.signatureScript = signatures[index];
    tx.inputs = inputs;
  } finally { inputs.forEach(input => input.free()); }
}
function checkMass(k, tx, networkId, paid, expectedStorageMass) {
  if (!k.updateTransactionMass(networkId, tx, 1) || String(tx.storageMass) !== expectedStorageMass) fail();
  const mass = k.calculateTransactionMass(networkId, tx, 1);
  const fee = k.calculateTransactionFee(networkId, tx, 1);
  if (mass <= 0n || mass > k.maximumStandardTransactionMass() || fee === undefined || paid < fee) fail();
  return {mass: mass.toString(), minimumFeeSompi: fee.toString()};
}

/** Establish request consistency, not live UTXO ownership or permission to sign.
 * Canonical requests must retain the source covenant ID; missing metadata is
 * rejected, never silently reconstructed from the claimed asset/profile. */
export async function inspectKcc20IssueRequest(k, request, artifactBytes, {now = Date.now(), allowExpired = false} = {}) {
  if (!k || !Number.isSafeInteger(now) || now < 0) fail();
  let artifact;
  try { artifact = await loadPinnedKcc20Artifact(artifactBytes); } catch { fail(); }
  exact(request, ['kind','version','profile','requestId','operationId','stage','origin','network',
    'createdAt','expiresAt','source','publicKey','assetCovenantId','recipientAddress','token','program','transactions']);
  if (request.kind !== 'oma-app-request' || request.version !== 1 || request.profile !== KCC20_ISSUE_PROFILE ||
      request.stage !== 'issue' || !uuid(request.requestId) || !uuid(request.operationId) ||
      !['mainnet','testnet'].includes(request.network) || !hash(request.assetCovenantId) ||
      !Number.isSafeInteger(request.createdAt) || !Number.isSafeInteger(request.expiresAt) || request.createdAt < 0 ||
      request.createdAt > now + 60000 || !allowExpired && request.expiresAt <= now ||
      request.expiresAt <= request.createdAt || request.expiresAt - request.createdAt > 600000) fail();
  if (typeof request.origin !== 'string' || request.origin.length > 160) fail();
  let origin;
  try { origin = new URL(request.origin); } catch { fail(); }
  if (origin.origin !== request.origin || origin.username || origin.password ||
      !(origin.protocol === 'https:' || origin.protocol === 'http:' &&
        ['127.0.0.1','127.0.0.2','localhost'].includes(origin.hostname))) fail();
  if (typeof request.publicKey !== 'string' || !/^(02|03)[0-9a-f]{64}$/.test(request.publicKey) ||
      typeof request.source !== 'string' || request.source.length > 100 || !k.Address.validate(request.source)) fail();
  const networkId = request.network === 'mainnet' ? 'mainnet' : 'testnet-10';
  const pub = new k.PublicKey(request.publicKey);
  let address, owner, issuerOwnerHex;
  try {
    address = pub.toAddress(networkId);
    if (address.toString() !== request.source) fail();
    owner = pub.toXOnlyPublicKey(); issuerOwnerHex = owner.toString().toLowerCase();
  } finally { owner?.free(); address?.free(); pub.free(); }
  const recipientOwnerHex = recipientOwner(k, request.recipientAddress, request.network);
  exact(request.token, ['name','symbol','decimals','maxSupplyRaw','issuedSupplyBeforeRaw','issueAmountRaw',
    'issuedSupplyAfterRaw','transferRule','policyHash']);
  const token = request.token;
  if (typeof token.name !== 'string' || !token.name.trim() || token.name !== token.name.trim() || token.name.length > 64 ||
      typeof token.symbol !== 'string' || !/^[A-Z0-9]{2,16}$/.test(token.symbol) ||
      !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 18 ||
      token.transferRule !== 'owner_signature_required' || token.policyHash !== null &&
      (typeof token.policyHash !== 'string' || !token.policyHash.trim() || token.policyHash !== token.policyHash.trim() || token.policyHash.length > 128)) fail();
  const maxSupply = amount(token.maxSupplyRaw, {max: MAX_INT});
  const issuedBefore = amount(token.issuedSupplyBeforeRaw, {zero: true, max: MAX_INT});
  const issue = amount(token.issueAmountRaw, {max: MAX_INT});
  const issuedAfter = amount(token.issuedSupplyAfterRaw, {max: MAX_INT});
  if (issuedAfter !== issuedBefore + issue || issuedAfter > maxSupply) fail();
  const extension = await extensionFor(token.policyHash);
  exact(request.program, ['artifactSha256','profileSha256','tokenTemplateHash','extensionCommitmentHex']);
  if (request.program.artifactSha256 !== KCC20_ARTIFACT_SHA256 || request.program.profileSha256 !== KCC20_PROFILE_SHA256 ||
      request.program.tokenTemplateHash !== KCC20_TOKEN_TEMPLATE_HASH || request.program.extensionCommitmentHex !== extension) fail();
  if (!Array.isArray(request.transactions) || request.transactions.length !== 1) fail();
  const safe = parse(request.transactions[0]);
  exact(safe, ['id','version','inputs','outputs','subnetworkId','lockTime','gas','storageMass','payload']);
  if (!hash(safe.id) || safe.version !== 1 || safe.subnetworkId !== '0'.repeat(40) || safe.lockTime !== '0' ||
      safe.gas !== '0' || safe.payload !== '' || !Array.isArray(safe.inputs) || safe.inputs.length < 2 ||
      safe.inputs.length > 9 || !Array.isArray(safe.outputs) || safe.outputs.length !== 3) fail();
  amount(safe.storageMass, {zero: true});
  const scripts = [];
  let tx, dummy, sourceAddress;
  try {
    const compile = (role, ownerHex, issued) => {
      const program = compiledProgram(k, artifact, role, ownerHex, maxSupply, issued, unhex(extension));
      scripts.push(program.scriptPublicKey); return program;
    };
    const source = compile('minter', issuerOwnerHex, issuedBefore);
    const next = compile('minter', issuerOwnerHex, issuedAfter);
    const holder = compile('holder', recipientOwnerHex, issue);
    const native = k.payToAddressScript(request.source); scripts.push(native);
    sourceAddress = k.addressFromScriptPublicKey(source.scriptPublicKey, networkId);
    if (!sourceAddress) fail();
    const controllerAddress = sourceAddress.toString(), nativeHex = scriptHex(native), seen = new Set();
    let totalIn = 0n, totalOut = 0n;
    for (const [index, input] of safe.inputs.entries()) {
      exact(input, ['transactionId','index','sequence','sigOpCount','computeBudget','signatureScript','utxo']);
      if (!hash(input.transactionId) || !Number.isInteger(input.index) || input.index < 0 || input.index > 0xffffffff ||
          input.sequence !== '0' || input.sigOpCount !== 0 || input.computeBudget !== (index === 0 ? 28 : 10) || input.signatureScript !== '') fail();
      const point = input.transactionId + ':' + input.index;
      if (seen.has(point)) fail(); seen.add(point);
      exact(input.utxo, ['address','amount','scriptPublicKey','blockDaaScore','isCoinbase','covenantId']);
      if (input.utxo.address !== null && input.utxo.address !== (index === 0 ? controllerAddress : request.source) ||
          input.utxo.covenantId !== (index === 0 ? request.assetCovenantId : null) || input.utxo.isCoinbase !== false ||
          input.utxo.scriptPublicKey !== (index === 0 ? scriptHex(source.scriptPublicKey) : nativeHex)) fail();
      totalIn += amount(input.utxo.amount);
      amount(input.utxo.blockDaaScore, {zero: true});
    }
    const outputScripts = [scriptHex(next.scriptPublicKey),scriptHex(holder.scriptPublicKey),nativeHex];
    for (const [index, output] of safe.outputs.entries()) {
      exact(output, ['value','scriptPublicKey','covenant']);
      if (output.scriptPublicKey !== outputScripts[index]) fail();
      totalOut += amount(output.value);
      if (index === 2) { if (output.covenant !== null) fail(); }
      else {
        exact(output.covenant, ['authorizingInput','covenantId']);
        if (output.covenant.authorizingInput !== 0 || output.covenant.covenantId !== request.assetCovenantId) fail();
      }
    }
    if (safe.outputs[0].value !== safe.inputs[0].utxo.amount) fail();
    const feeSompi = totalIn - totalOut;
    if (feeSompi <= 0n) fail();
    tx = k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
    tx.finalize();
    if (tx.id !== safe.id || canonical(JSON.parse(tx.serializeToSafeJSON())) !== canonical(safe)) fail();
    const mintPlan = Object.freeze({maxSupplyRaw: token.maxSupplyRaw, issuedSupplyBeforeRaw: token.issuedSupplyBeforeRaw,
      issueAmountRaw: token.issueAmountRaw, issuerOwnerHex, recipientOwnerHex, extensionCommitmentHex: extension});
    const dummySignature = '41' + '00'.repeat(64) + '01';
    const witness = await buildKcc20MintWitness(k, artifactBytes, {...mintPlan, signatureScript: dummySignature});
    dummy = k.Transaction.deserializeFromSafeJSON(request.transactions[0]);
    fill(dummy, [witness.signatureScript, ...safe.inputs.slice(1).map(() => dummySignature)]);
    const mass = checkMass(k, dummy, networkId, feeSompi, safe.storageMass);
    return Object.freeze({profile: KCC20_ISSUE_PROFILE, network: request.network, source: request.source,
      recipientAddress: request.recipientAddress, assetCovenantId: request.assetCovenantId,
      name: token.name, symbol: token.symbol, decimals: token.decimals, maxSupplyRaw: token.maxSupplyRaw,
      issuedSupplyBeforeRaw: token.issuedSupplyBeforeRaw, issueAmountRaw: token.issueAmountRaw,
      issuedSupplyAfterRaw: token.issuedSupplyAfterRaw, remainingSupplyRaw: (maxSupply - issuedAfter).toString(),
      policyHash: token.policyHash, extensionCommitmentHex: extension, issuerOwnerHex, recipientOwnerHex,
      sourceControllerAddress: controllerAddress, sourceControllerOutpoint: safe.inputs[0].transactionId + ':' + safe.inputs[0].index,
      controllerCarrierSompi: safe.inputs[0].utxo.amount, holderCarrierSompi: safe.outputs[1].value,
      fundingSompi: (totalIn - BigInt(safe.inputs[0].utxo.amount)).toString(),
      feeSompi: feeSompi.toString(), changeSompi: safe.outputs[2].value, ...mass,
      inputCount: safe.inputs.length, outputCount: 3, transactionId: safe.id, mintPlan});
  } finally { dummy?.free(); tx?.free(); sourceAddress?.free(); scripts.forEach(script => script.free()); }
}

/** Verify a public attested result against the exact saved Issue request.
 * Expiry does not erase saved evidence; no result implies chain acceptance. */
export async function verifyKcc20IssueResult(k, request, result, artifactBytes, {now = Date.now()} = {}) {
  const review = await inspectKcc20IssueRequest(k, request, artifactBytes, {now, allowExpired: true});
  exact(result, ['kind','version','requestId','requestHash','transactions','attestation']);
  if (result.kind !== 'oma-app-result' || result.version !== 1 || result.requestId !== request.requestId ||
      result.requestHash !== await digest(request) || !Array.isArray(result.transactions) || result.transactions.length !== 1 ||
      typeof result.attestation !== 'string' || !/^[0-9a-f]{128}$/.test(result.attestation)) fail();
  const unsigned = parse(request.transactions[0]), signed = parse(result.transactions[0]);
  if (!signed || !Array.isArray(signed.inputs) || signed.inputs.length !== unsigned.inputs.length) fail();
  const signature = signed.inputs[0]?.signatureScript;
  if (typeof signature !== 'string' || !/^41[0-9a-f]{128}01/.test(signature)) fail();
  const witness = await buildKcc20MintWitness(k, artifactBytes, {...review.mintPlan, signatureScript: signature.slice(0, 132)});
  if (signature !== witness.signatureScript) fail();
  for (const [index, input] of signed.inputs.entries()) {
    if (!input || index > 0 && (typeof input.signatureScript !== 'string' || !/^41[0-9a-f]{128}01$/.test(input.signatureScript))) fail();
    input.signatureScript = '';
  }
  // No metadata/mass normalization: every reviewed field must remain identical.
  if (canonical(signed) !== canonical(unsigned)) fail();
  const tx = k.Transaction.deserializeFromSafeJSON(result.transactions[0]);
  try {
    tx.finalize();
    if (tx.id !== unsigned.id) fail();
    checkMass(k, tx, request.network === 'mainnet' ? 'mainnet' : 'testnet-10', BigInt(review.feeSompi), unsigned.storageMass);
  } finally { tx.free(); }
  const message = 'OMA desktop app result v1\n' + result.requestHash + '\n' + await digest(result.transactions);
  if (!k.verifyMessage({message, signature: result.attestation, publicKey: request.publicKey})) fail();
  return result;
}
