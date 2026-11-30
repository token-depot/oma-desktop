// Compliance_Wallet/server/src/routes/open_swap_buyer.ts
import {
  Transaction,
  calculateTransactionMass,
  addressFromScriptPublicKey,
  maximumStandardTransactionMass,
  payToAddressScript
} from "./engine/sdk/kaspa.js";

// Compliance_Wallet/server/src/networks.ts
var KRC20_TOCCATA_FEE_RATE_FLOOR = 100;
function krc20ToccataFeeRateFloorFromAppNetworkKey(networkKey) {
  switch (networkKey) {
    case "mainnet":
    case "tn10":
      return KRC20_TOCCATA_FEE_RATE_FLOOR;
    default:
      return 0;
  }
}

// Compliance_Wallet/shared/desktop-signing/engine/funding-candidates.mjs
var NORMAL_SEND_SELECTION_FEE_BUFFER_SOMPI = 5000000n;
var NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS = 8;
var NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS = 40;
function normalSendPrintable(value) {
  if (value === null || value === void 0)
    return null;
  if (typeof value === "bigint")
    return value.toString();
  if (typeof value === "string")
    return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (typeof value.toString === "function" && value.toString !== Object.prototype.toString)
    return value.toString();
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
function normalSendReferenceEntry(reference) {
  return reference && typeof reference === "object" && reference.entry ? reference.entry : null;
}
function normalSendOutpointKeyFromValue(outpoint) {
  if (!outpoint)
    return "";
  if (typeof outpoint === "string")
    return outpoint;
  if (outpoint && typeof outpoint.toJSON === "function")
    return normalSendOutpointKeyFromValue(outpoint.toJSON());
  const transactionId = normalSendPrintable(outpoint.transactionId ?? outpoint.transaction_id ?? outpoint.txid);
  const rawIndex = outpoint.index ?? outpoint.outputIndex ?? outpoint.output_index;
  const index = rawIndex === null || rawIndex === void 0 ? null : Number(rawIndex);
  return transactionId && Number.isFinite(index) ? `${transactionId}:${index}` : "";
}
function normalSendOutpointKeyFromReference(reference) {
  const entry = normalSendReferenceEntry(reference);
  const candidates = [
    reference && reference.outpoint,
    entry && entry.outpoint,
    reference && reference.utxo && reference.utxo.outpoint,
    reference && reference.utxoEntry && reference.utxoEntry.outpoint
  ];
  for (const candidate of candidates) {
    const key = normalSendOutpointKeyFromValue(candidate);
    if (key)
      return key;
  }
  return "";
}
function normalSendEntryAmount(entry) {
  try {
    if (!entry || entry.amount === null || entry.amount === void 0)
      return 0n;
    if (typeof entry.amount === "bigint")
      return entry.amount;
    return BigInt(String(entry.amount));
  } catch {
    return 0n;
  }
}
function normalSendCandidateKey(items, outpointKey = normalSendOutpointKeyFromReference) {
  return items.map((item) => outpointKey(item.entry)).sort().join("|");
}
function normalSendBuildCandidateSets(entries, amountSompi, useMax, feeBufferSompi = NORMAL_SEND_SELECTION_FEE_BUFFER_SOMPI) {
  const outpointKeys = /* @__PURE__ */ new Map();
  const outpointKey = (entry) => {
    let key = outpointKeys.get(entry);
    if (key === void 0) {
      key = normalSendOutpointKeyFromReference(entry);
      outpointKeys.set(entry, key);
    }
    return key;
  };
  const candidateKey = (items) => normalSendCandidateKey(items, outpointKey);
  const rows = (Array.isArray(entries) ? entries : []).map((entry) => ({ entry, amount: normalSendEntryAmount(entry) })).filter((row) => row.amount > 0n).sort((a, b) => {
    if (a.amount !== b.amount)
      return a.amount < b.amount ? -1 : 1;
    const ak = outpointKey(a.entry);
    const bk = outpointKey(b.entry);
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
  if (!rows.length)
    return [];
  if (useMax)
    return [rows];
  const targetSompi = amountSompi + feeBufferSompi;
  const candidateSets = [];
  const seen = /* @__PURE__ */ new Set();
  const pushCandidate = (items) => {
    if (!items.length || items.length > NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS)
      return;
    const total = items.reduce((acc, item) => acc + item.amount, 0n);
    if (total < targetSompi)
      return;
    const key = candidateKey(items);
    if (!key || seen.has(key))
      return;
    seen.add(key);
    candidateSets.push(items.slice());
  };
  for (const row of rows) {
    if (row.amount >= targetSompi)
      pushCandidate([row]);
  }
  const belowTarget = rows.filter((row) => row.amount < targetSompi);
  const descendingBelowTarget = belowTarget.slice().reverse();
  let descendingTotal = 0n;
  const descendingAccum = [];
  for (const row of descendingBelowTarget) {
    if (descendingAccum.length >= NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS)
      break;
    descendingAccum.push(row);
    descendingTotal += row.amount;
    if (descendingTotal >= targetSompi)
      pushCandidate(descendingAccum);
  }
  let ascendingTotal = 0n;
  const ascendingAccum = [];
  for (const row of belowTarget) {
    if (ascendingAccum.length >= NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS)
      break;
    ascendingAccum.push(row);
    ascendingTotal += row.amount;
    if (ascendingTotal >= targetSompi)
      pushCandidate(ascendingAccum);
  }
  let boostedTotal = 0n;
  const boostedAccum = [];
  for (const row of rows) {
    if (boostedAccum.length >= NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS)
      break;
    boostedAccum.push(row);
    boostedTotal += row.amount;
    if (boostedTotal >= targetSompi)
      pushCandidate(boostedAccum);
  }
  const comboWindow = rows.slice(0, Math.min(rows.length, 24));
  for (let i = 0; i < comboWindow.length; i++) {
    for (let j = i + 1; j < comboWindow.length; j++) {
      pushCandidate([comboWindow[i], comboWindow[j]]);
    }
  }
  if (!candidateSets.length)
    pushCandidate(rows.slice(0, NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS));
  candidateSets.sort((a, b) => {
    const at = a.reduce((acc, item) => acc + item.amount, 0n);
    const bt = b.reduce((acc, item) => acc + item.amount, 0n);
    if (a.length !== b.length)
      return a.length - b.length;
    if (at !== bt)
      return at < bt ? -1 : 1;
    const ak = candidateKey(a);
    const bk = candidateKey(b);
    return ak < bk ? -1 : ak > bk ? 1 : 0;
  });
  const preferred = candidateSets[0];
  const largestAccum = [];
  for (const row of rows.slice().reverse()) {
    if (largestAccum.length >= NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS)
      break;
    largestAccum.push(row);
    pushCandidate(largestAccum);
  }
  const coverage = /* @__PURE__ */ new Map();
  for (const items of candidateSets) {
    const total = items.reduce((sum, item) => sum + item.amount, 0n);
    const key = candidateKey(items), previous = coverage.get(items.length);
    if (!previous || total > previous.total || total === previous.total && key < previous.key)
      coverage.set(items.length, { items, total, key });
  }
  const prioritized = [
    ...preferred ? [preferred] : [],
    ...Array.from(coverage.entries()).sort(([a], [b]) => a - b).map(([, value]) => value.items),
    ...candidateSets
  ];
  const emitted = /* @__PURE__ */ new Set();
  return prioritized.filter((items) => {
    const key = candidateKey(items);
    if (emitted.has(key))
      return false;
    emitted.add(key);
    return true;
  });
}

// Compliance_Wallet/server/src/routes/open_swap_buyer.ts
var PSKB_PREFIX = "PSKB";
var OPEN_SWAP_FINALIZE_FEE_CONVERGENCE_MAX_PASSES = 8;
function isHexString(s) {
  return /^[0-9a-fA-F]+$/.test(String(s || ""));
}
function isEvenHexString(s) {
  const raw = String(s || "").trim();
  return !!raw && raw.length % 2 === 0 && isHexString(raw);
}
function decodePskbPayloadArray(pskb) {
  const raw = String(pskb || "").trim();
  if (!raw.startsWith(PSKB_PREFIX)) throw new Error("pskb_prefix_missing");
  const hex = raw.slice(PSKB_PREFIX.length);
  if (!isEvenHexString(hex)) throw new Error("pskb_hex_invalid");
  const jsonText = Buffer.from(hex, "hex").toString("utf8");
  const parsed = JSON.parse(jsonText);
  if (!Array.isArray(parsed)) throw new Error("pskb_json_must_be_array");
  return parsed;
}
function toPskbJsonValue(v) {
  if (typeof v === "bigint") {
    if (v < 0n) throw new Error("pskb_bigint_negative");
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    if (v > max) throw new Error("pskb_bigint_unsafe_integer");
    return Number(v);
  }
  if (Array.isArray(v)) {
    return v.map((item) => toPskbJsonValue(item));
  }
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = toPskbJsonValue(val);
    }
    return out;
  }
  return v;
}
function encodePskbPayloadArray(payloadArr) {
  const normalized = toPskbJsonValue(payloadArr);
  const jsonText = JSON.stringify(normalized);
  return PSKB_PREFIX + Buffer.from(jsonText, "utf8").toString("hex");
}
function readSompi(v) {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v) && Number.isInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === "string") {
    const s = v.trim();
    if (/^\d+$/.test(s)) return BigInt(s);
  }
  return null;
}
function appNetworkKeyFromOpenSwapFinalizeRpcNetworkId(networkId) {
  if (networkId === "mainnet") return "mainnet";
  if (networkId === "testnet-10") return "tn10";
  throw new Error("open_swap_finalize_network_unsupported");
}
function openSwapFinalizeToccataFeeRateFloor(networkId) {
  return krc20ToccataFeeRateFloorFromAppNetworkKey(appNetworkKeyFromOpenSwapFinalizeRpcNetworkId(networkId));
}
function openSwapFinalizeToccataRequiredFee(networkId, mass) {
  return mass * BigInt(openSwapFinalizeToccataFeeRateFloor(networkId));
}
function openSwapFinalizePresignMass(networkId, txObj, minimumSignatures) {
  try {
    return calculateTransactionMass(networkId, new Transaction(txObj), minimumSignatures);
  } catch {
    return null;
  }
}
function normalizeSpkHex(spkAny) {
  const toHex = (v) => {
    if (!v) return "";
    if (typeof v === "string") {
      const s = v.trim();
      return isEvenHexString(s) ? s.toLowerCase() : "";
    }
    if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
    if (Array.isArray(v) && v.every((n) => typeof n === "number")) return Buffer.from(v).toString("hex");
    return "";
  };
  const hx0 = toHex(spkAny);
  if (hx0) {
    if (hx0.startsWith("0000")) return hx0;
    return ("0000" + hx0).toLowerCase();
  }
  if (spkAny && typeof spkAny === "object") {
    const v = spkAny.version;
    const scriptAny = spkAny.script ?? spkAny.scriptPublicKey ?? spkAny.data;
    const sHex = toHex(scriptAny);
    if (typeof v === "number" && sHex) {
      return ((v >>> 0).toString(16).padStart(4, "0") + sHex).toLowerCase();
    }
  }
  return "";
}
function openSwapSendPrintable(value) {
  if (value === null || value === void 0) return null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value.toString === "function" && value.toString !== Object.prototype.toString) return value.toString();
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
function openSwapSendReferenceEntry(reference) {
  return reference && typeof reference === "object" && reference.entry ? reference.entry : null;
}
function openSwapSendCovenantIdFromReference(reference) {
  const entry = openSwapSendReferenceEntry(reference);
  const canonical = entry ? entry.covenantId : void 0;
  return canonical === null || canonical === void 0 ? null : openSwapSendPrintable(canonical);
}
function openSwapSendOutpointKeyFromValue(outpoint) {
  if (!outpoint) return "";
  if (typeof outpoint === "string") return outpoint;
  if (outpoint && typeof outpoint.toJSON === "function") return openSwapSendOutpointKeyFromValue(outpoint.toJSON());
  const transactionId = openSwapSendPrintable(outpoint.transactionId ?? outpoint.transaction_id ?? outpoint.txid);
  const rawIndex = outpoint.index ?? outpoint.outputIndex ?? outpoint.output_index;
  const index = rawIndex === null || rawIndex === void 0 ? null : Number(rawIndex);
  return transactionId && Number.isFinite(index) ? `${transactionId}:${index}` : "";
}
function openSwapSendOutpointKeyFromReference(reference) {
  const entry = openSwapSendReferenceEntry(reference);
  const candidates = [
    reference && reference.outpoint,
    entry && entry.outpoint,
    reference && reference.utxo && reference.utxo.outpoint,
    reference && reference.utxoEntry && reference.utxoEntry.outpoint
  ];
  for (const candidate of candidates) {
    const key = openSwapSendOutpointKeyFromValue(candidate);
    if (key) return key;
  }
  return "";
}
function applyOpenSwapSendCovenantExclusion(args) {
  const rawEntries = Array.isArray(args.entries) ? args.entries : [];
  const covenantOutpoints = /* @__PURE__ */ new Set();
  for (const entry of rawEntries) {
    const covenantId = openSwapSendCovenantIdFromReference(entry);
    const key = covenantId ? openSwapSendOutpointKeyFromReference(entry) : "";
    if (key) covenantOutpoints.add(key);
  }
  const spendableEntries = rawEntries.filter((entry) => {
    const key = openSwapSendOutpointKeyFromReference(entry);
    return !key || !covenantOutpoints.has(key);
  });
  return {
    entries: spendableEntries,
    exclusion: {
      inspection_kind: args.inspectionKind,
      networkId: args.networkId,
      address: args.address,
      total_entries: rawEntries.length,
      spendable_entries: spendableEntries.length,
      excluded_entries: rawEntries.length - spendableEntries.length,
      excluded_outpoints: Array.from(covenantOutpoints).sort(),
      inspection_path: "reference.entry.covenantId",
      signing_enabled: false,
      broadcasting_enabled: false,
      minting_enabled: false
    }
  };
}
function analyzeOpenBuyerFunding(networkId, address, entries, askSompi) {
  if (!Array.isArray(entries)) throw Error("taker_response_invalid");
  const { entries: spendable } = applyOpenSwapSendCovenantExclusion({
    networkId,
    address,
    entries,
    inspectionKind: "open_swap_analyzer_taker_covenant_exclusion_v1"
  });
  let total = 0n;
  for (const entry of spendable) {
    const amount = readSompi(entry?.amount);
    if (amount === null || amount < 0 || !entry?.outpoint || typeof entry.outpoint.transactionId !== "string" || typeof entry.outpoint.index !== "number")
      throw Error("taker_entry_invalid");
    total += amount;
  }
  return { taker_available_sompi: total.toString(), taker_payment_ok: total >= BigInt(askSompi) };
}
async function buildOpenBuyerTransaction({
  rpc,
  rpcNetworkId,
  offer,
  offerId,
  takerKasSendAddress,
  takerTokenReceiveAddress,
  makerWalletType,
  makerCustodyModel,
  takerWalletType,
  custodyModel
}) {
  const stage = "finalize_prepare";
  const failure = (status, body) => ({ ok: false, status, body });
  let makerArr;
  try {
    makerArr = decodePskbPayloadArray(String(offer.makerSendPskb));
  } catch (e) {
    return failure(400, {
      ok: false,
      reason: "maker_send_pskb_decode_failed",
      stage,
      error: String(e instanceof Error ? e.message : e)
    });
  }
  if (makerArr.length !== 1) {
    return failure(400, { ok: false, reason: "maker_send_pskb_array_len_invalid", stage });
  }
  const makerPskt0 = makerArr[0] ?? null;
  const makerInputs = Array.isArray(makerPskt0?.inputs) ? makerPskt0.inputs : [];
  const makerOutputs = Array.isArray(makerPskt0?.outputs) ? makerPskt0.outputs : [];
  const makerInput0 = makerInputs[0] ?? null;
  const makerOutput0 = makerOutputs[0] ?? null;
  if (!makerInput0 || !makerOutput0) {
    return failure(400, { ok: false, reason: "maker_send_pskb_shape_invalid", stage });
  }
  const sigScript0 = typeof makerInput0.signatureScript === "string" ? makerInput0.signatureScript.trim() : "";
  if (!isEvenHexString(sigScript0)) {
    return failure(400, { ok: false, reason: "maker_send_input0_signatureScript_invalid", stage });
  }
  const makerPrevTxid = typeof makerInput0?.previousOutpoint?.transactionId === "string" ? makerInput0.previousOutpoint.transactionId.trim() : "";
  const makerPrevIndex = typeof makerInput0?.previousOutpoint?.index === "number" ? makerInput0.previousOutpoint.index : -1;
  const offerTxid = typeof offer?.p2shSendOutpoint?.txid === "string" ? offer.p2shSendOutpoint.txid.trim() : "";
  const offerVout = typeof offer?.p2shSendOutpoint?.index === "number" ? offer.p2shSendOutpoint.index : -1;
  if (!makerPrevTxid || makerPrevIndex < 0 || makerPrevTxid !== offerTxid || makerPrevIndex !== offerVout) {
    return failure(400, { ok: false, reason: "maker_send_outpoint_mismatch", stage });
  }
  const p2shSompi = readSompi(offer.p2shSendSompi);
  if (p2shSompi === null || p2shSompi <= 0n) {
    return failure(400, { ok: false, reason: "offer_p2sh_send_sompi_invalid", stage });
  }
  const offerU = await rpc.getUtxosByAddresses({ addresses: [String(offer.sendP2shAddress)] });
  const offerEntries = offerU && Array.isArray(offerU.entries) ? offerU.entries : [];
  const offerMatch = offerEntries.find(
    (e) => e && e.outpoint && e.outpoint.transactionId === offerTxid && e.outpoint.index === offerVout
  );
  if (!offerMatch) {
    return failure(409, { ok: false, reason: "offer_send_outpoint_consumed", stage });
  }
  const makerUtxoEntry = makerInput0.utxoEntry && typeof makerInput0.utxoEntry === "object" ? makerInput0.utxoEntry : makerInput0.utxo && typeof makerInput0.utxo === "object" ? makerInput0.utxo : null;
  const in0SpkHex = normalizeSpkHex(offerMatch?.scriptPublicKey) || normalizeSpkHex(makerUtxoEntry?.scriptPublicKey);
  if (!in0SpkHex) {
    return failure(500, { ok: false, reason: "offer_send_input0_spk_missing", stage });
  }
  const out0Value = readSompi(makerOutput0.amount ?? makerOutput0.value);
  if (out0Value === null || out0Value <= 0n) {
    return failure(500, { ok: false, reason: "maker_output0_amount_invalid", stage });
  }
  const out0SpkHex = normalizeSpkHex(makerOutput0.scriptPublicKey);
  if (!out0SpkHex) {
    return failure(500, { ok: false, reason: "maker_output0_spk_invalid", stage });
  }
  const takerU = await rpc.getUtxosByAddresses({ addresses: [takerKasSendAddress] });
  const takerRawEntries = takerU && Array.isArray(takerU.entries) ? takerU.entries : [];
  if (!takerRawEntries.length) {
    return failure(409, { ok: false, reason: "no_utxos", stage });
  }
  const takerCovenantExclusion = applyOpenSwapSendCovenantExclusion({
    networkId: rpcNetworkId,
    address: takerKasSendAddress,
    entries: takerRawEntries,
    inspectionKind: "open_swap_send_finalize_taker_covenant_exclusion_v1"
  });
  let takerEntries = takerCovenantExclusion.entries;
  if (!takerEntries.length) {
    return failure(409, {
      ok: false,
      reason: "open_swap_send_finalize_taker_only_covenant_utxos",
      stage,
      covenant_exclusion: takerCovenantExclusion.exclusion
    });
  }
  takerEntries = takerEntries.filter((e) => e && e.outpoint && typeof e.outpoint.transactionId === "string" && typeof e.outpoint.index === "number");
  const tokenReceiverValue = 33000000n;
  const makerRefundValue = p2shSompi;
  const takerMinChangeValue = 33000000n;
  const tokenReceiverSpkHex = normalizeSpkHex(payToAddressScript(takerTokenReceiveAddress));
  const changeSpkHex = normalizeSpkHex(payToAddressScript(takerKasSendAddress));
  if (!tokenReceiverSpkHex || !changeSpkHex) {
    return failure(500, { ok: false, reason: "taker_receive_spk_failed", stage });
  }
  const utxo0ForSign = {
    outpoint: { transactionId: offerTxid, index: offerVout },
    amount: p2shSompi,
    scriptPublicKey: in0SpkHex,
    blockDaaScore: offerMatch?.blockDaaScore ?? makerUtxoEntry?.blockDaaScore ?? 0,
    isCoinbase: offerMatch?.isCoinbase ?? makerUtxoEntry?.isCoinbase ?? false
  };
  const requiredMinSompi = out0Value + tokenReceiverValue + takerMinChangeValue;
  const takerAvailableSompi = takerEntries.reduce((acc, e) => acc + (readSompi(e?.amount) ?? 0n), 0n);
  const maxMass = maximumStandardTransactionMass();
  const amountOfTakerEntry = (e) => readSompi(e?.amount) ?? 0n;
  const largestTakerEntrySompi = takerEntries.reduce((largest, e) => {
    const amt = amountOfTakerEntry(e);
    return amt > largest ? amt : largest;
  }, 0n);
  const candidateSets = normalSendBuildCandidateSets(takerEntries, requiredMinSompi, false, 0n).slice(0, NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS).map((items) => items.map((item) => item.entry));
  const candidateSetTotal = (items) => items.reduce((acc, e) => acc + amountOfTakerEntry(e), 0n);
  let txToSignObj = null;
  let lastSelectionFailure = "no_candidate_attempted";
  let lastSelectedCount = 0;
  let lastSelectedTotalSompi = 0n;
  let lastChangeInitSompi = null;
  let lastMassVal = null;
  let lastFeeSompi = null;
  let lastChangeFinalSompi = null;
  for (const selected of candidateSets) {
    const selectedTotal = candidateSetTotal(selected);
    lastSelectedCount = selected.length;
    lastSelectedTotalSompi = selectedTotal;
    if (selectedTotal < requiredMinSompi) {
      lastSelectionFailure = "selected_total_below_required_min";
      continue;
    }
    const inputsUnsigned = [];
    const inputsForMass = [];
    const makerInputForTx = {
      previousOutpoint: { transactionId: offerTxid, index: offerVout },
      signatureScript: sigScript0,
      sequence: makerInput0?.sequence ?? 0n,
      sigOpCount: makerInput0?.sigOpCount ?? 1,
      utxo: utxo0ForSign
    };
    inputsUnsigned.push(makerInputForTx);
    inputsForMass.push(makerInputForTx);
    for (let j = 0; j < selected.length; j++) {
      const uj = selected[j];
      const takerInputBase = {
        previousOutpoint: { transactionId: String(uj.outpoint.transactionId), index: Number(uj.outpoint.index) },
        sequence: 0n,
        sigOpCount: 1,
        utxo: uj
      };
      inputsUnsigned.push({ ...takerInputBase, signatureScript: "" });
    }
    const totalInSompi = makerRefundValue + selectedTotal;
    const fixedOutputsSompi = out0Value + tokenReceiverValue + makerRefundValue;
    const changeInit = totalInSompi - fixedOutputsSompi;
    lastChangeInitSompi = changeInit;
    if (changeInit < takerMinChangeValue) {
      lastSelectionFailure = "change_init_below_min";
      continue;
    }
    let changeCandidate = changeInit;
    let convergedTxToSignObj = null;
    let convergenceFailure = null;
    for (let pass = 0; pass < OPEN_SWAP_FINALIZE_FEE_CONVERGENCE_MAX_PASSES; pass++) {
      if (changeCandidate < takerMinChangeValue) {
        convergenceFailure = "change_final_below_min";
        break;
      }
      const candidateTxToSignObj = {
        version: 0,
        lockTime: 0n,
        gas: 0n,
        payload: "",
        subnetworkId: "0000000000000000000000000000000000000000",
        inputs: inputsUnsigned,
        outputs: [
          { value: out0Value, scriptPublicKey: out0SpkHex },
          { value: tokenReceiverValue, scriptPublicKey: tokenReceiverSpkHex },
          { value: makerRefundValue, scriptPublicKey: out0SpkHex },
          { value: changeCandidate, scriptPublicKey: changeSpkHex }
        ]
      };
      const massVal = openSwapFinalizePresignMass(rpcNetworkId, candidateTxToSignObj, selected.length);
      lastMassVal = massVal;
      if (massVal === null) {
        convergenceFailure = "mass_calc_failed";
        break;
      }
      if (massVal > maxMass) {
        convergenceFailure = "mass_exceeded";
        break;
      }
      const feeVal = openSwapFinalizeToccataRequiredFee(rpcNetworkId, massVal);
      lastFeeSompi = feeVal;
      const nextChange = totalInSompi - (fixedOutputsSompi + feeVal);
      lastChangeFinalSompi = nextChange;
      if (nextChange < takerMinChangeValue) {
        convergenceFailure = "change_final_below_min";
        break;
      }
      if (nextChange === changeCandidate) {
        convergedTxToSignObj = candidateTxToSignObj;
        break;
      }
      changeCandidate = nextChange;
    }
    if (!convergedTxToSignObj) {
      lastSelectionFailure = convergenceFailure || "fee_convergence_failed";
      continue;
    }
    txToSignObj = convergedTxToSignObj;
    break;
  }
  if (!txToSignObj) {
    const candidateAttempts = candidateSets.slice(0, 40).map((selected, idx) => {
      const selectedTotal = candidateSetTotal(selected);
      const base = {
        candidateIndex: idx,
        selectedCount: selected.length,
        selectedTotalSompi: selectedTotal.toString(),
        selectedEntryAmountsSompi: selected.map((entry) => amountOfTakerEntry(entry).toString())
      };
      if (selectedTotal < requiredMinSompi) {
        return { ...base, failureReason: "selected_total_below_required_min" };
      }
      const totalInSompi = makerRefundValue + selectedTotal;
      const changeInit = totalInSompi - (out0Value + tokenReceiverValue + makerRefundValue);
      if (changeInit < takerMinChangeValue) {
        return {
          ...base,
          changeInitSompi: changeInit.toString(),
          failureReason: "change_init_below_min"
        };
      }
      const makerInputForTx = {
        previousOutpoint: { transactionId: offerTxid, index: offerVout },
        signatureScript: sigScript0,
        sequence: makerInput0?.sequence ?? 0n,
        sigOpCount: makerInput0?.sigOpCount ?? 1,
        utxo: utxo0ForSign
      };
      const inputsUnsigned = [makerInputForTx];
      for (const uj of selected) {
        const takerInputBase = {
          previousOutpoint: { transactionId: String(uj.outpoint.transactionId), index: Number(uj.outpoint.index) },
          sequence: 0n,
          sigOpCount: 1,
          utxo: uj
        };
        inputsUnsigned.push({ ...takerInputBase, signatureScript: "" });
      }
      const fixedOutputsSompi = out0Value + tokenReceiverValue + makerRefundValue;
      let changeCandidate = changeInit;
      let massVal = null;
      let feeVal = null;
      let changeFinal = null;
      let failureReason = null;
      let converged = false;
      for (let pass = 0; pass < OPEN_SWAP_FINALIZE_FEE_CONVERGENCE_MAX_PASSES; pass++) {
        if (changeCandidate < takerMinChangeValue) {
          failureReason = "change_final_below_min";
          break;
        }
        const candidateTxToSignObj = {
          version: 0,
          lockTime: 0n,
          gas: 0n,
          payload: "",
          subnetworkId: "0000000000000000000000000000000000000000",
          inputs: inputsUnsigned,
          outputs: [
            { value: out0Value, scriptPublicKey: out0SpkHex },
            { value: tokenReceiverValue, scriptPublicKey: tokenReceiverSpkHex },
            { value: makerRefundValue, scriptPublicKey: out0SpkHex },
            { value: changeCandidate, scriptPublicKey: changeSpkHex }
          ]
        };
        massVal = openSwapFinalizePresignMass(rpcNetworkId, candidateTxToSignObj, selected.length);
        if (massVal === null) {
          failureReason = "mass_calc_failed";
          break;
        }
        if (massVal > maxMass) {
          failureReason = "mass_exceeded";
          break;
        }
        feeVal = openSwapFinalizeToccataRequiredFee(rpcNetworkId, massVal);
        const nextChange = totalInSompi - (fixedOutputsSompi + feeVal);
        changeFinal = nextChange;
        if (nextChange < takerMinChangeValue) {
          failureReason = "change_final_below_min";
          break;
        }
        if (nextChange === changeCandidate) {
          converged = true;
          break;
        }
        changeCandidate = nextChange;
      }
      if (!converged || massVal === null || feeVal === null || changeFinal === null) {
        return {
          ...base,
          changeInitSompi: changeInit.toString(),
          mass: massVal === null ? null : massVal.toString(),
          feeSompi: feeVal === null ? null : feeVal.toString(),
          changeFinalSompi: changeFinal === null ? null : changeFinal.toString(),
          failureReason: failureReason || "fee_convergence_failed"
        };
      }
      return {
        ...base,
        changeInitSompi: changeInit.toString(),
        mass: massVal.toString(),
        feeSompi: feeVal.toString(),
        changeFinalSompi: changeFinal.toString(),
        failureReason: "candidate_would_pass"
      };
    });
    return failure(409, {
      ok: false,
      reason: "insufficient_funds_for_offer",
      stage,
      requiredMinSompi: requiredMinSompi.toString(),
      availableSompi: takerAvailableSompi.toString(),
      p2shInSompi: p2shSompi.toString(),
      takerAvailableSompi: takerAvailableSompi.toString(),
      selectionFailure: lastSelectionFailure,
      largestTakerEntrySompi: largestTakerEntrySompi.toString(),
      lastSelectedCount,
      lastSelectedTotalSompi: lastSelectedTotalSompi.toString(),
      lastChangeInitSompi: lastChangeInitSompi === null ? null : lastChangeInitSompi.toString(),
      lastMass: lastMassVal === null ? null : lastMassVal.toString(),
      maxMass: String(maxMass),
      lastFeeSompi: lastFeeSompi === null ? null : lastFeeSompi.toString(),
      lastChangeFinalSompi: lastChangeFinalSompi === null ? null : lastChangeFinalSompi.toString(),
      covenant_exclusion: takerCovenantExclusion.exclusion,
      diagnostics: {
        offerId,
        makerWalletType,
        makerCustodyModel,
        takerWalletType,
        takerCustodyModel: custodyModel || null,
        buyAmount: String(offer.buy.amount),
        sellAmount: String(offer.sell?.amount ?? ""),
        tokenReceiverValueSompi: tokenReceiverValue.toString(),
        makerRefundValueSompi: makerRefundValue.toString(),
        takerMinChangeValueSompi: takerMinChangeValue.toString(),
        candidateSetCount: candidateSets.length,
        candidateAttemptsTruncated: candidateSets.length > candidateAttempts.length,
        candidateAttempts
      }
    });
  }
  const signInputIndexes = Array.from({ length: txToSignObj.inputs.length - 1 }, (_v, idx) => idx + 1);
  const txToSignSafeJson = new Transaction(txToSignObj).serializeToSafeJSON();
  const output0MakerKasReceiverSpkHex = normalizeSpkHex(txToSignObj?.outputs?.[0]?.scriptPublicKey);
  const output1TakerTokenReceiverSpkHex = normalizeSpkHex(txToSignObj?.outputs?.[1]?.scriptPublicKey);
  const output2MakerRefundSpkHex = normalizeSpkHex(txToSignObj?.outputs?.[2]?.scriptPublicKey);
  const output3TakerKasChangeSpkHex = normalizeSpkHex(txToSignObj?.outputs?.[3]?.scriptPublicKey);
  if (!output0MakerKasReceiverSpkHex || !output1TakerTokenReceiverSpkHex || !output2MakerRefundSpkHex || !output3TakerKasChangeSpkHex) {
    return failure(500, { ok: false, reason: "open_swap_bcw_role_spk_missing", stage });
  }
  return {
    ok: true,
    makerPskt0,
    txToSignObj,
    txToSignSafeJson,
    signInputIndexes,
    output0MakerKasReceiverSpkHex,
    output1TakerTokenReceiverSpkHex,
    output2MakerRefundSpkHex,
    output3TakerKasChangeSpkHex
  };
}
function normalizeDesktopOfferTransaction(text, network) {
  const tx = JSON.parse(text);
  for (const input of tx.inputs || []) {
    if (input.utxo?.address == null) continue;
    const address = addressFromScriptPublicKey(input.utxo.scriptPublicKey, network === "mainnet" ? "mainnet" : "testnet-10");
    try {
      if (address?.toString() !== input.utxo.address) throw Error("Offer UTXO address annotation differs from its spending script.");
    } finally {
      address?.free();
    }
    input.utxo.address = null;
  }
  return JSON.stringify(tx);
}
export {
  analyzeOpenBuyerFunding,
  applyOpenSwapSendCovenantExclusion,
  buildOpenBuyerTransaction,
  decodePskbPayloadArray,
  encodePskbPayloadArray,
  isEvenHexString,
  normalizeDesktopOfferTransaction,
  normalizeSpkHex,
  openSwapFinalizeToccataRequiredFee,
  readSompi
};
