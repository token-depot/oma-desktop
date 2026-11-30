var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};

// Compliance_Wallet/shared/desktop-signing/kcc20-program.mjs
var MAX_INT;
var init_kcc20_program = __esm({
  "Compliance_Wallet/shared/desktop-signing/kcc20-program.mjs"() {
    "use strict";
    MAX_INT = (1n << 63n) - 1n;
  }
});

// Compliance_Wallet/shared/desktop-signing/transaction-review.mjs
var init_transaction_review = __esm({
  "Compliance_Wallet/shared/desktop-signing/transaction-review.mjs"() {
    "use strict";
  }
});

// Compliance_Wallet/shared/desktop-signing/engine/krc-script.mjs
var init_krc_script = __esm({
  "Compliance_Wallet/shared/desktop-signing/engine/krc-script.mjs"() {
    "use strict";
  }
});

// Compliance_Wallet/shared/desktop-signing/offer-request.mjs
var init_offer_request = __esm({
  "Compliance_Wallet/shared/desktop-signing/offer-request.mjs"() {
    "use strict";
    init_transaction_review();
    init_app_request();
    init_krc_script();
  }
});

// Compliance_Wallet/shared/desktop-signing/kcc20-deploy-request.mjs
var MAX_INT2, POLICY_PREFIX;
var init_kcc20_deploy_request = __esm({
  "Compliance_Wallet/shared/desktop-signing/kcc20-deploy-request.mjs"() {
    "use strict";
    init_transaction_review();
    MAX_INT2 = (1n << 63n) - 1n;
    POLICY_PREFIX = new TextEncoder().encode("OMA-KCC20-POLICY-V1\0");
  }
});

// Compliance_Wallet/shared/desktop-signing/kcc20-issue-request.mjs
var MAX_INT3, MAX_SOMPI;
var init_kcc20_issue_request = __esm({
  "Compliance_Wallet/shared/desktop-signing/kcc20-issue-request.mjs"() {
    "use strict";
    init_transaction_review();
    init_kcc20_program();
    init_kcc20_deploy_request();
    MAX_INT3 = (1n << 63n) - 1n;
    MAX_SOMPI = (1n << 64n) - 1n;
  }
});

// Compliance_Wallet/shared/desktop-signing/kcc20-burn-request.mjs
var MAX_INT4, MAX_SOMPI2;
var init_kcc20_burn_request = __esm({
  "Compliance_Wallet/shared/desktop-signing/kcc20-burn-request.mjs"() {
    "use strict";
    init_transaction_review();
    init_kcc20_program();
    init_kcc20_deploy_request();
    MAX_INT4 = (1n << 63n) - 1n;
    MAX_SOMPI2 = (1n << 64n) - 1n;
  }
});

// Compliance_Wallet/shared/desktop-signing/kcc20-ownership-request.mjs
var MAX_INT5, MAX_SOMPI3;
var init_kcc20_ownership_request = __esm({
  "Compliance_Wallet/shared/desktop-signing/kcc20-ownership-request.mjs"() {
    "use strict";
    init_transaction_review();
    init_kcc20_program();
    init_kcc20_deploy_request();
    MAX_INT5 = (1n << 63n) - 1n;
    MAX_SOMPI3 = (1n << 64n) - 1n;
  }
});

// Compliance_Wallet/shared/desktop-signing/app-request.mjs
var init_app_request = __esm({
  "Compliance_Wallet/shared/desktop-signing/app-request.mjs"() {
    "use strict";
    init_transaction_review();
    init_offer_request();
    init_krc_script();
    init_kcc20_deploy_request();
    init_kcc20_issue_request();
    init_kcc20_burn_request();
    init_kcc20_ownership_request();
  }
});

// Compliance_Wallet/shared/desktop-signing/direct-offer-request.mjs
var init_direct_offer_request = __esm({
  "Compliance_Wallet/shared/desktop-signing/direct-offer-request.mjs"() {
    "use strict";
    init_app_request();
    init_transaction_review();
    init_krc_script();
    init_offer_request();
  }
});

// Compliance_Wallet/server/src/routes/desktop_only.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
var exec = promisify(execFile);
var issuePhases = new Set(["build-commit", "submit-commit", "wait-reveal", "submit-reveal"].map((p) => "/v1/krc20/issue/" + p));

// Compliance_Wallet/server/src/storage/openSwapOffersStore.ts
import path from "node:path";
var OPEN_SWAP_OFFERS_STORE_REL = path.join("data", "open_swap_offers.json");

// Compliance_Wallet/server/src/storage/finalOpenMySwaps.ts
init_kcc20_program();
import * as k from "./engine/sdk/kaspa.js";

// Compliance_Wallet/server/src/networks.ts
var NETWORK_REGISTRY = {
  mainnet: {
    key: "mainnet",
    display_name: "Mainnet",
    wallet_network: "mainnet",
    rpc_network_id: "mainnet",
    kasplex_network_id: "mainnet",
    address_prefix: "kaspa",
    explorer_network_id: "mainnet",
    default_rpc_connect_timeout_ms: 4e3,
    default_balance_lookup_timeout_ms: 4e3,
    enabled: true
  },
  tn10: {
    key: "tn10",
    display_name: "Testnet-10",
    wallet_network: "testnet",
    rpc_network_id: "testnet-10",
    kasplex_network_id: "testnet",
    address_prefix: "kaspatest",
    explorer_network_id: "tn10",
    default_rpc_connect_timeout_ms: 8e3,
    default_balance_lookup_timeout_ms: 8e3,
    enabled: true
  }
};
function rpcNetworkIdFromAppNetworkKey(networkKey) {
  return NETWORK_REGISTRY[networkKey].rpc_network_id;
}
function addressPrefixFromAppNetworkKey(networkKey) {
  return NETWORK_REGISTRY[networkKey].address_prefix;
}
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
function normalizeAppNetworkKey(input) {
  const raw = typeof input === "string" ? input.trim().toLowerCase() : "";
  if (!raw) return null;
  if (raw === "mainnet") return "mainnet";
  if (raw === "tn10") return "tn10";
  if (raw === "testnet") return "tn10";
  if (raw === "testnet-10") return "tn10";
  return null;
}

// Compliance_Wallet/server/src/routes/desktop_signing.ts
import * as k2 from "./engine/sdk/kaspa.js";

// Compliance_Wallet/shared/desktop-signing/app-server.mjs
init_direct_offer_request();
init_offer_request();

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
function normalSendCandidateKey(items) {
  return items.map((item) => normalSendOutpointKeyFromReference(item.entry)).sort().join("|");
}
function normalSendBuildCandidateSets(entries, amountSompi, useMax, feeBufferSompi = NORMAL_SEND_SELECTION_FEE_BUFFER_SOMPI) {
  const rows = (Array.isArray(entries) ? entries : []).map((entry) => ({ entry, amount: normalSendEntryAmount(entry) })).filter((row) => row.amount > 0n).sort((a, b) => {
    if (a.amount !== b.amount)
      return a.amount < b.amount ? -1 : 1;
    const ak = normalSendOutpointKeyFromReference(a.entry);
    const bk = normalSendOutpointKeyFromReference(b.entry);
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
    const key = normalSendCandidateKey(items);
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
    const ak = normalSendCandidateKey(a);
    const bk = normalSendCandidateKey(b);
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
    const key = normalSendCandidateKey(items), previous = coverage.get(items.length);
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
    const key = normalSendCandidateKey(items);
    if (emitted.has(key))
      return false;
    emitted.add(key);
    return true;
  });
}

// Compliance_Wallet/shared/desktop-signing/app-builder.mjs
init_krc_script();
init_app_request();

// Compliance_Wallet/shared/desktop-signing/app-server.mjs
init_app_request();
init_kcc20_deploy_request();
init_kcc20_issue_request();
init_kcc20_burn_request();
init_kcc20_ownership_request();
init_transaction_review();

// Compliance_Wallet/shared/desktop-signing/transaction-recovery.mjs
init_kcc20_program();

// Compliance_Wallet/shared/desktop-signing/app-journal.mjs
init_app_request();

// Compliance_Wallet/shared/desktop-signing/issue-handoff-server.mjs
init_direct_offer_request();
init_offer_request();

// Compliance_Wallet/shared/desktop-signing/offer-confirmation.mjs
init_offer_request();

// Compliance_Wallet/shared/desktop-signing/issue-handoff-server.mjs
init_transaction_review();
init_app_request();
init_kcc20_deploy_request();
init_kcc20_issue_request();
init_kcc20_burn_request();
init_kcc20_ownership_request();

// Compliance_Wallet/shared/desktop-signing/direct-settlement.mjs
init_direct_offer_request();
init_app_request();
init_transaction_review();

// Compliance_Wallet/shared/desktop-signing/offer-server.mjs
init_direct_offer_request();
init_app_request();
init_offer_request();
init_kcc20_deploy_request();
init_kcc20_issue_request();
init_kcc20_burn_request();
init_kcc20_ownership_request();
init_transaction_review();

// Compliance_Wallet/server/src/routes/desktop_signing.ts
init_kcc20_deploy_request();
init_kcc20_issue_request();
init_kcc20_burn_request();
init_kcc20_ownership_request();

// Compliance_Wallet/shared/desktop-signing/open-maker-analyzer.ts
function normalizeOpenOfferBatchNotification(body) {
  const id = typeof body?.openOfferBatchId === "string" ? body.openOfferBatchId.trim() : "";
  const index = Number(body?.openOfferBatchIndex);
  const total = Number(body?.openOfferBatchTotal);
  if (!id || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null;
  if (!Number.isSafeInteger(index) || index < 1) return null;
  if (!Number.isSafeInteger(total) || total <= 1 || total > 1e3) return null;
  if (index > total) return null;
  return { id, index, total };
}
function parseOpenSwapSellSymbol(raw) {
  const sym = typeof raw === "string" ? raw.trim() : "";
  if (!sym) return { kind: "", symbol: "", ticker: "", caHex: "" };
  if (/^CA:/i.test(sym)) {
    const caHex = sym.slice(3).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(caHex)) return { kind: "", symbol: "", ticker: "", caHex: "" };
    return { kind: "CA", symbol: `CA:${caHex}`, ticker: "", caHex };
  }
  const ticker = sym.toUpperCase();
  if (!/^[A-Za-z0-9]{1,16}$/.test(ticker)) return { kind: "", symbol: "", ticker: "", caHex: "" };
  return { kind: "TICK", symbol: ticker, ticker, caHex: "" };
}
function sanitizeOpenOfferDescription(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return "";
  return value.slice(0, 2e3);
}
function sanitizeOpenOfferInfoUrl(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.toString().slice(0, 500);
  } catch {
    return "";
  }
}
function analyzeOpenSwapRequest(body, active) {
  const blockers = [];
  const notes = [];
  const walletType = typeof active?.wallet_type === "string" ? active.wallet_type.trim() : "";
  const custodyModel = typeof active?.custody_model === "string" ? active.custody_model.trim() : "";
  const appNetworkKey = normalizeAppNetworkKey(active?.network);
  const networkId = appNetworkKey ? rpcNetworkIdFromAppNetworkKey(appNetworkKey) : "";
  const makerAddress = typeof active?.address0 === "string" ? active.address0.trim() : "";
  const userPubkey = typeof active?.user_pubkey === "string" ? active.user_pubkey.trim() : "";
  const brokerCustodyKeyRef = typeof active?.broker_custody_key_ref === "string" ? active.broker_custody_key_ref.trim() : "";
  const userAuthPubkey = typeof active?.user_auth_pubkey === "string" ? active.user_auth_pubkey.trim() : "";
  const isStandardWallet = walletType === "standard";
  const isBcwBrokerCustody = walletType === "compliance" && custodyModel === "broker_1of1";
  if (!walletType) blockers.push("active_wallet_type_missing");
  if (!isStandardWallet && !isBcwBrokerCustody) blockers.push("wallet_unsupported_for_open_maker");
  if (!networkId) blockers.push("active_wallet_network_missing");
  if (!makerAddress) blockers.push("active_wallet_address_missing");
  if (appNetworkKey && makerAddress && !makerAddress.startsWith(`${addressPrefixFromAppNetworkKey(appNetworkKey)}:`)) {
    blockers.push("active_wallet_address_missing");
  }
  if (isStandardWallet && (!userPubkey || !/^(02|03)[0-9a-fA-F]{64}$/.test(userPubkey))) {
    blockers.push("wallet_missing_user_pubkey");
  }
  if (isBcwBrokerCustody) {
    if (!brokerCustodyKeyRef) blockers.push("bcw_broker_custody_key_ref_missing");
    if (!userAuthPubkey || !/^(02|03)[0-9a-fA-F]{64}$/.test(userAuthPubkey)) {
      blockers.push("bcw_user_auth_pubkey_missing");
    }
  }
  const sell = body && typeof body.sell === "object" ? body.sell : {};
  const buy = body && typeof body.buy === "object" ? body.buy : {};
  const sellType = typeof sell.type === "string" ? sell.type.trim().toUpperCase() : "";
  const buyType = typeof buy.type === "string" ? buy.type.trim().toUpperCase() : "";
  const buySymbol = typeof buy.symbol === "string" ? buy.symbol.trim().toUpperCase() : "";
  if (sellType !== "KRC20") blockers.push("sell_type_invalid");
  if (buyType !== "KAS") blockers.push("buy_asset_invalid");
  if (buyType === "KAS" && buySymbol && buySymbol !== "KAS") blockers.push("buy_asset_invalid");
  const parsedSell = parseOpenSwapSellSymbol(sell.symbol);
  if (!parsedSell.kind) blockers.push("sell_asset_invalid");
  const sellAmountStr = typeof body?.sell_amount === "string" || typeof body?.sell_amount === "number" ? String(body.sell_amount).trim() : typeof body?.amount === "string" || typeof body?.amount === "number" ? String(body.amount).trim() : "";
  if (!sellAmountStr) {
    blockers.push("invalid_amount");
  } else if (!/^[0-9]+(\.[0-9]+)?$/.test(sellAmountStr)) {
    blockers.push("invalid_amount");
  } else if (!(Number(sellAmountStr) > 0)) {
    blockers.push("amount_must_be_positive");
  }
  const buyAmountStr = typeof body?.buy_amount === "string" || typeof body?.buy_amount === "number" ? String(body.buy_amount).trim() : "";
  if (!buyAmountStr) {
    blockers.push("invalid_amount");
  } else if (!/^[0-9]+(\.[0-9]+)?$/.test(buyAmountStr)) {
    blockers.push("invalid_amount");
  } else if (!(Number(buyAmountStr) > 0)) {
    blockers.push("amount_must_be_positive");
  }
  const offerDescription = sanitizeOpenOfferDescription(
    body?.offerDescription ?? body?.offer_description ?? body?.description
  );
  const offerInfoUrl = sanitizeOpenOfferInfoUrl(
    body?.offerInfoUrl ?? body?.offer_info_url ?? body?.info_url
  );
  const openOfferBatch = normalizeOpenOfferBatchNotification(body);
  const ttlRaw = typeof body?.ttl === "number" || typeof body?.ttl === "string" ? Number(body.ttl) : NaN;
  if (!Number.isFinite(ttlRaw)) {
    blockers.push("ttl_invalid");
  } else {
    const ttl = Math.round(ttlRaw);
    if (ttl !== 0 && (ttl < 60 || ttl > 168 * 60 * 60)) blockers.push("ttl_out_of_range");
  }
  const partialEnabled = !!(body?.partial && typeof body.partial === "object" && body.partial.enabled);
  if (partialEnabled) blockers.push("partial_fields_invalid");
  notes.push("maker_list_taker_send");
  notes.push("open_v2_phase1_manual_import_only");
  notes.push("full_fill_only");
  return {
    blockers,
    notes,
    normalized: {
      kind: parsedSell.kind === "CA" ? "ca_to_kas" : "tick_to_kas",
      maker: {
        walletId: typeof active?.id === "string" ? active.id : "",
        walletType,
        custodyModel,
        networkId,
        kasReceiveAddress: makerAddress,
        userPubkey,
        brokerCustodyKeyRef,
        userAuthPubkey
      },
      sell: {
        type: "KRC20",
        kind: parsedSell.kind,
        symbol: parsedSell.symbol,
        ticker: parsedSell.ticker || null,
        ca: parsedSell.caHex || null,
        name: typeof sell.name === "string" ? sell.name.trim().slice(0, 128) : "",
        amount: sellAmountStr
      },
      buy: {
        type: "KAS",
        symbol: "KAS",
        amount: buyAmountStr
      },
      offerDescription,
      offerInfoUrl,
      openOfferBatch,
      ttl: Number.isFinite(ttlRaw) ? Math.round(ttlRaw) : null,
      partial: { enabled: false }
    }
  };
}

// Compliance_Wallet/server/src/routes/swap_mode_open_v2.ts
import * as publicKaspa from "./engine/sdk/kaspa.js";
import crypto2 from "node:crypto";
import {
  createTransactions,
  calculateTransactionFee,
  kaspaToSompi as kaspaToSompi2,
  ScriptBuilder,
  Opcodes,
  addressFromScriptPublicKey as addressFromScriptPublicKey3,
  FeeSource,
  Transaction as Transaction2,
  PSKB,
  PSKT,
  SighashType,
  PublicKey as PublicKey2,
  createAddress,
  payToAddressScript
} from "./engine/sdk/kaspa.js";
function appNetworkKeyFromOpenSwapRpcNetworkId(networkId) {
  return networkId === "testnet-10" ? "tn10" : "mainnet";
}
function openSwapToccataFeeRateFloor(networkId) {
  return krc20ToccataFeeRateFloorFromAppNetworkKey(appNetworkKeyFromOpenSwapRpcNetworkId(networkId));
}
function openSwapHexByteLength(hex, errorReason) {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error(errorReason);
  }
  return BigInt(hex.length / 2);
}
function openSwapTransactionMassWithSignatureScripts(tx, errorReason) {
  const rawMass = tx && typeof tx === "object" ? tx.mass : null;
  let baseMass;
  if (typeof rawMass === "bigint") {
    baseMass = rawMass;
  } else if (typeof rawMass === "number" && Number.isSafeInteger(rawMass) && rawMass >= 0) {
    baseMass = BigInt(rawMass);
  } else if (typeof rawMass === "string" && /^\d+$/.test(rawMass)) {
    baseMass = BigInt(rawMass);
  } else {
    throw new Error(errorReason);
  }
  const inputs = tx && Array.isArray(tx.inputs) ? tx.inputs : [];
  const signatureScriptBytes = inputs.reduce((sum, input) => {
    const script = input && typeof input === "object" ? input.signatureScript : "";
    if (script === void 0 || script === null || script === "") return sum;
    return sum + openSwapHexByteLength(script, errorReason);
  }, 0n);
  return baseMass + signatureScriptBytes;
}
function openSwapToccataRequiredFee(networkId, tx, errorReason) {
  return openSwapTransactionMassWithSignatureScripts(tx, errorReason) * BigInt(openSwapToccataFeeRateFloor(networkId));
}
function openSwapPrintable(value) {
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
function openSwapReferenceEntry(reference) {
  return reference && typeof reference === "object" && reference.entry ? reference.entry : null;
}
function openSwapCovenantIdFromReference(reference) {
  const entry = openSwapReferenceEntry(reference);
  const canonical2 = entry ? entry.covenantId : void 0;
  return canonical2 === null || canonical2 === void 0 ? null : openSwapPrintable(canonical2);
}
function openSwapOutpointKeyFromValue(outpoint) {
  if (!outpoint) return "";
  if (typeof outpoint === "string") return outpoint;
  if (outpoint && typeof outpoint.toJSON === "function") return openSwapOutpointKeyFromValue(outpoint.toJSON());
  const transactionId = openSwapPrintable(outpoint.transactionId ?? outpoint.transaction_id ?? outpoint.txid);
  const rawIndex = outpoint.index ?? outpoint.outputIndex ?? outpoint.output_index;
  const index = rawIndex === null || rawIndex === void 0 ? null : Number(rawIndex);
  return transactionId && Number.isFinite(index) ? `${transactionId}:${index}` : "";
}
function openSwapOutpointKeyFromReference(reference) {
  const entry = openSwapReferenceEntry(reference);
  const candidates = [
    reference && reference.outpoint,
    entry && entry.outpoint,
    reference && reference.utxo && reference.utxo.outpoint,
    reference && reference.utxoEntry && reference.utxoEntry.outpoint
  ];
  for (const candidate of candidates) {
    const key = openSwapOutpointKeyFromValue(candidate);
    if (key) return key;
  }
  return "";
}
function applyOpenSwapCovenantExclusion(args) {
  const rawEntries = Array.isArray(args.entries) ? args.entries : [];
  const covenantOutpoints = /* @__PURE__ */ new Set();
  for (const entry of rawEntries) {
    const covenantId = openSwapCovenantIdFromReference(entry);
    const key = covenantId ? openSwapOutpointKeyFromReference(entry) : "";
    if (key) covenantOutpoints.add(key);
  }
  const spendableEntries = rawEntries.filter((entry) => {
    const key = openSwapOutpointKeyFromReference(entry);
    return !key || !covenantOutpoints.has(key);
  });
  const excludedOutpoints = Array.from(covenantOutpoints).sort();
  return {
    entries: spendableEntries,
    exclusion: {
      inspection_kind: args.inspectionKind,
      networkId: args.networkId,
      address: args.address,
      total_entries: rawEntries.length,
      spendable_entries: spendableEntries.length,
      excluded_entries: rawEntries.length - spendableEntries.length,
      excluded_outpoints: excludedOutpoints,
      inspection_path: "reference.entry.covenantId",
      signing_enabled: false,
      broadcasting_enabled: false,
      minting_enabled: false
    }
  };
}
var OPEN_SWAP_COMMIT_RECOMMENDED_RESERVE_SOMPI = 5000000n;
function readOpenSwapCommitSompi(value) {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    return BigInt(value);
  }
  if (typeof value === "string") {
    const s = value.trim();
    if (!/^\d+$/.test(s)) return null;
    return BigInt(s);
  }
  if (value && typeof value === "object") {
    for (const key of ["sompi", "amount", "value", "valueSompi", "value_sompi"]) {
      const inner = readOpenSwapCommitSompi(value[key]);
      if (inner !== null) return inner;
    }
  }
  return null;
}
function readOpenSwapCommitEntrySompi(entry) {
  return readOpenSwapCommitSompi(entry?.utxoEntry?.amount ?? entry?.amount ?? entry?.utxo?.amount);
}
function formatOpenSwapCommitKasFromSompi(value) {
  const whole = value / 100000000n;
  const frac = value % 100000000n;
  if (frac === 0n) return whole.toString();
  return `${whole.toString()}.${frac.toString().padStart(8, "0").replace(/0+$/, "")}`;
}
function openSwapCommitRecommendedReserveSompi(feeRate) {
  const rate = Number.isFinite(feeRate) && feeRate > 0 ? Math.ceil(feeRate) : 1;
  const feeBasedReserve = BigInt(rate) * 10000n;
  return feeBasedReserve > OPEN_SWAP_COMMIT_RECOMMENDED_RESERVE_SOMPI ? feeBasedReserve : OPEN_SWAP_COMMIT_RECOMMENDED_RESERVE_SOMPI;
}
async function selectOpenSwapCommitFundingEntries(args) {
  const validEntries = args.ownerEntries.map((entry) => ({ entry, amount: readOpenSwapCommitEntrySompi(entry) })).filter((item) => item.amount !== null && item.amount > 0n);
  const totalAvailableSompi = validEntries.reduce((acc, item) => acc + item.amount, 0n);
  const largestUtxoSompi = validEntries.reduce((largest, item) => item.amount > largest ? item.amount : largest, 0n);
  const reserveSompi = openSwapCommitRecommendedReserveSompi(args.effectiveFeeRate);
  const recommendedSelfSendSompi = args.commitAmountSompi + reserveSompi;
  const neededKas = formatOpenSwapCommitKasFromSompi(args.commitAmountSompi);
  const recommendedSelfSendKas = formatOpenSwapCommitKasFromSompi(recommendedSelfSendSompi);
  const makeFailure = (candidateAttempts, lastSelectionError2) => ({
    ok: false,
    reason: "no_usable_open_swap_commit_utxo",
    detail: `No usable UTXO is available to create this offer. This wallet has funds, but not in a UTXO size/shape that can safely build this transaction. Needed: approximately ${neededKas} KAS plus network fee in one spendable UTXO, or in a small number of compatible UTXOs. To fix this, send yourself about ${recommendedSelfSendKas} KAS from another wallet, or switch to a wallet that has a suitable UTXO. Then refresh holdings and try again.`,
    neededSompi: args.commitAmountSompi.toString(),
    neededKas,
    recommendedSelfSendSompi: recommendedSelfSendSompi.toString(),
    recommendedSelfSendKas,
    totalAvailableSompi: totalAvailableSompi.toString(),
    totalAvailableKas: formatOpenSwapCommitKasFromSompi(totalAvailableSompi),
    largestUtxoSompi: largestUtxoSompi.toString(),
    largestUtxoKas: formatOpenSwapCommitKasFromSompi(largestUtxoSompi),
    utxoCount: args.ownerEntries.length,
    validUtxoCount: validEntries.length,
    candidateInputLimit: 8,
    candidateAttempts,
    lastSelectionError: lastSelectionError2
  });
  if (!validEntries.length) {
    return makeFailure(0, "no_valid_utxos");
  }
  const attempts = normalSendBuildCandidateSets(validEntries, args.commitAmountSompi, false, 0n).slice(0, NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS);
  let lastSelectionError = attempts.length ? "no_candidate_succeeded" : "no_candidate_set";
  for (const candidate of attempts) {
    const entries = candidate.map((item) => item.entry.entry);
    const selectedTotalSompi = candidate.reduce((acc, item) => acc + item.amount, 0n);
    let transactions = [];
    try {
      let rate = args.effectiveFeeRate;
      for (let attempt = 0; attempt < (args.desktop ? 4 : 1); attempt++) {
        const created = await createTransactions({
          outputs: [{ address: args.listP2shAddress, amount: args.commitAmountSompi }],
          changeAddress: args.changeAddress,
          feeRate: rate,
          priorityFee: { amount: 0n, source: FeeSource.SenderPays },
          entries,
          networkId: args.networkId
        });
        transactions = created && Array.isArray(created.transactions) ? created.transactions : [];
        if (transactions.length !== 1) {
          lastSelectionError = "candidate_requires_multiple_transactions";
          break;
        }
        if (args.desktop) {
          const tx = Transaction2.deserializeFromSafeJSON(transactions[0].serializeToSafeJSON()), inputs = tx.inputs;
          let required;
          try {
            for (const input of inputs) input.signatureScript = "41" + "00".repeat(64) + "01";
            tx.inputs = inputs;
            required = calculateTransactionFee(args.networkId, tx);
          } finally {
            inputs.forEach((input) => input.free());
            tx.free();
          }
          if (required === void 0) {
            lastSelectionError = "candidate_exceeds_standard_mass";
            break;
          }
          const fee = transactions[0].feeAmount;
          if (fee < required) {
            lastSelectionError = "candidate_fee_below_sdk_minimum";
            const ratio = (required * 1000000n + (fee || 1n) - 1n) / (fee || 1n);
            rate = Math.max(rate + 1, Math.ceil(rate * Number(ratio) / 1e6));
            transactions.forEach((tx2) => tx2.free());
            transactions = [];
            continue;
          }
        }
        transactions = [];
        return {
          ok: true,
          created,
          entries,
          selectedCount: entries.length,
          selectedTotalSompi: selectedTotalSompi.toString()
        };
      }
    } catch (e) {
      lastSelectionError = e && typeof e.message === "string" ? e.message.slice(0, 180) : String(e).slice(0, 180);
    } finally {
      transactions.forEach((tx) => tx.free());
    }
  }
  return makeFailure(attempts.length, lastSelectionError);
}
function buildCanonicalOpenSwapSendJson(kind, sell) {
  if (kind === "ca_to_kas") {
    const ca = typeof sell?.ca === "string" ? sell.ca.trim().toLowerCase() : "";
    return ca ? `{"p":"krc-20","op":"send","ca":"${ca}"}` : "";
  }
  const tick = typeof sell?.ticker === "string" ? sell.ticker.trim().toLowerCase() : "";
  return tick ? `{"p":"krc-20","op":"send","tick":"${tick}"}` : "";
}
function buildCanonicalOpenSwapSendJsonHex(kind, sell) {
  const json = buildCanonicalOpenSwapSendJson(kind, sell);
  return json ? Buffer.from(json, "utf8").toString("hex") : "";
}
function toBaseUnits(humanIn, dec) {
  const raw = String(humanIn || "").trim();
  if (!raw) return null;
  const s = raw.startsWith(".") ? `0${raw}` : raw;
  if (!/^[0-9]+(\.[0-9]+)?$/.test(s)) return null;
  const parts = s.split(".");
  const whole = parts[0] || "0";
  const frac = parts.length > 1 ? parts[1] : "";
  if (dec === 0) {
    if (frac && !/^0+$/.test(frac)) return null;
    return BigInt(whole).toString();
  }
  if (frac.length > dec) return null;
  const fracPadded = frac.padEnd(dec, "0");
  const combined = `${whole}${fracPadded}`;
  return BigInt(combined).toString();
}
function bytesToHex(v) {
  if (typeof v === "string") {
    const s = v.trim();
    if (/^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0) return s.toLowerCase();
    return "";
  }
  try {
    if (v && typeof v === "object") {
      if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
      if (Array.isArray(v)) return Buffer.from(v).toString("hex");
    }
  } catch {
  }
  return "";
}
function spkToHex(spk) {
  if (!spk) return "";
  if (typeof spk === "string") return bytesToHex(spk);
  try {
    if (typeof spk.toJSON === "function") spk = spk.toJSON();
  } catch {
  }
  const v = spk && typeof spk === "object" ? spk.version : void 0;
  const s = spk && typeof spk === "object" ? spk.script : void 0;
  const sHex = bytesToHex(s);
  if (typeof v !== "number" || !sHex) return "";
  const vHex = (v >>> 0).toString(16).padStart(4, "0");
  const spkHex = (vHex + sHex).toLowerCase();
  if (!/^[0-9a-f]+$/.test(spkHex) || spkHex.length % 2 !== 0) return "";
  return spkHex;
}
function buildOpenSwapPskbForOffer(txToSignObj, signatureScriptHex, redeemScriptHex, ctx) {
  let pskt = new PSKT(void 0);
  pskt = pskt.inputsModifiable();
  pskt = pskt.outputsModifiable();
  pskt = pskt.toConstructor();
  const input0 = txToSignObj && Array.isArray(txToSignObj.inputs) ? txToSignObj.inputs[0] : null;
  if (!input0) throw new Error("tx_to_sign_missing_input0");
  const input0ForPskt = {
    previousOutpoint: input0.previousOutpoint,
    signatureScript: signatureScriptHex,
    sequence: input0.sequence,
    sigOpCount: input0.sigOpCount,
    sighashType: SighashType.SingleAnyOneCanPay,
    utxo: input0.utxo
  };
  pskt = pskt.inputAndRedeemScript(
    input0ForPskt,
    {
      redeemScript: redeemScriptHex,
      sighashType: SighashType.SingleAnyOneCanPay
    }
  );
  const outputs = Array.isArray(txToSignObj.outputs) ? txToSignObj.outputs : [];
  for (const out of outputs) {
    const valueAny = out && out.value;
    const value = typeof valueAny === "bigint" ? valueAny : BigInt(String(valueAny || 0));
    pskt = pskt.output({
      value,
      scriptPublicKey: out.scriptPublicKey
    });
  }
  const bundle = new PSKB();
  bundle.add(pskt);
  const arr = ctx.decodePskbPayloadArray(bundle.serialize());
  if (!Array.isArray(arr) || arr.length !== 1) throw new Error("pskb_array_len_must_be_1");
  const p0 = arr[0] ?? null;
  const global0 = p0 && typeof p0 === "object" ? p0.global : null;
  const input0Out = p0 && Array.isArray(p0.inputs) ? p0.inputs[0] : null;
  if (!global0 || !input0Out) throw new Error("pskb_unexpected_shape");
  global0.inputsModifiable = true;
  global0.outputsModifiable = true;
  input0Out.sighashType = SighashType.SingleAnyOneCanPay;
  input0Out.signatureScript = signatureScriptHex;
  return ctx.encodePskbPayloadArray(arr);
}
function buildOpenSwapSendTxToSignObj(args) {
  const sendP2shSpkHex = spkToHex(payToAddressScript(args.sendP2shAddress));
  if (!sendP2shSpkHex) throw new Error("send_p2sh_spk_failed");
  const makerKasReceiveSpkHex = spkToHex(payToAddressScript(args.makerKasReceiveAddress));
  if (!makerKasReceiveSpkHex) throw new Error("maker_receive_spk_failed");
  if (args.makerAskSompi <= 0n) throw new Error("maker_ask_sompi_invalid");
  return {
    version: 0,
    lockTime: 0n,
    gas: 0n,
    payload: "",
    subnetworkId: "0000000000000000000000000000000000000000",
    inputs: [
      {
        previousOutpoint: {
          transactionId: args.listRevealTxid,
          index: args.p2shSendIndex
        },
        sequence: 0n,
        sigOpCount: 1,
        utxo: {
          outpoint: {
            transactionId: args.listRevealTxid,
            index: args.p2shSendIndex
          },
          amount: args.p2shSendSompi,
          scriptPublicKey: sendP2shSpkHex,
          blockDaaScore: 0,
          isCoinbase: false
        }
      }
    ],
    outputs: [
      {
        value: args.makerAskSompi,
        scriptPublicKey: makerKasReceiveSpkHex
      }
    ]
  };
}
function buildOpenSwapTermsCommitment(offerTerms) {
  const raw = JSON.stringify(offerTerms);
  return crypto2.createHash("sha256").update(raw, "utf8").digest("hex");
}
async function buildOpenMakerCommit({ active, normalized, sellMeta, networkId, rpc, effectiveFeeRate, desktop, userId, cfg, cnRecipientGatesFromPolicy }) {
  const failure = (status, body) => ({ ok: false, status, body });
  const userPub = new PublicKey2(String(active.user_pubkey || "").trim());
  const userPubXOnly = userPub.toXOnlyPublicKey().toString();
  const makerListPayload = normalized.kind === "ca_to_kas" ? {
    p: "krc-20",
    op: "list",
    ca: String(normalized.sell.ca || "").trim().toLowerCase(),
    amt: String(sellMeta.baseAmountStr)
  } : {
    p: "krc-20",
    op: "list",
    tick: String(normalized.sell.ticker || "").trim().toUpperCase(),
    amt: String(sellMeta.baseAmountStr)
  };
  const sendKind = normalized.kind === "ca_to_kas" ? "ca_to_kas" : "tick_to_kas";
  const makerSendJson = buildCanonicalOpenSwapSendJson(sendKind, normalized.sell);
  if (!makerSendJson) {
    return failure(500, { ok: false, reason: "maker_send_payload_invalid" });
  }
  const makerSendPayload = JSON.parse(makerSendJson);
  const listScript = new ScriptBuilder().addData(userPubXOnly).addOp(Opcodes.OpCheckSig).addOp(Opcodes.OpFalse).addOp(Opcodes.OpIf).addData(Buffer.from("kasplex")).addI64(0n).addData(Buffer.from(JSON.stringify(makerListPayload))).addOp(Opcodes.OpEndIf);
  const listRedeemScriptHex = listScript.toString();
  const listP2shAddressObj = addressFromScriptPublicKey3(listScript.createPayToScriptHashScript(), networkId);
  const listP2shAddress = listP2shAddressObj ? listP2shAddressObj.toString() : "";
  if (!listP2shAddress) {
    return failure(500, { ok: false, reason: "p2sh_list_address_failed" });
  }
  const sendScript = new ScriptBuilder().addData(userPubXOnly).addOp(Opcodes.OpCheckSig).addOp(Opcodes.OpFalse).addOp(Opcodes.OpIf).addData(Buffer.from("kasplex")).addI64(0n).addData(Buffer.from(makerSendJson)).addOp(Opcodes.OpEndIf);
  const sendRedeemScriptHex = sendScript.toString();
  const sendP2shAddressObj = addressFromScriptPublicKey3(sendScript.createPayToScriptHashScript(), networkId);
  const sendP2shAddress = sendP2shAddressObj ? sendP2shAddressObj.toString() : "";
  if (!sendP2shAddress) {
    return failure(500, { ok: false, reason: "p2sh_send_address_failed" });
  }
  const commitAmountSompi = kaspaToSompi2("0.3");
  if (commitAmountSompi === void 0 || commitAmountSompi <= 0n) {
    return failure(500, { ok: false, reason: "invalid_commit_amount" });
  }
  const ownerAddress = String(active.address0 || "").trim();
  const ownerUtxos = await rpc.getUtxosByAddresses({ addresses: [ownerAddress] });
  const ownerEntries = ownerUtxos && Array.isArray(ownerUtxos.entries) ? ownerUtxos.entries : [];
  if (!ownerEntries.length) {
    return failure(409, { ok: false, reason: "no_utxos" });
  }
  const openSwapCommitCovenantExclusion = applyOpenSwapCovenantExclusion({
    networkId,
    address: ownerAddress,
    entries: ownerEntries,
    inspectionKind: "open_swap_offer_commit_covenant_exclusion_v1"
  });
  if (!openSwapCommitCovenantExclusion.entries.length) {
    return failure(409, {
      ok: false,
      reason: "open_swap_offer_commit_only_covenant_utxos",
      stage: "commit_build",
      covenant_exclusion: openSwapCommitCovenantExclusion.exclusion
    });
  }
  const commitFunding = await selectOpenSwapCommitFundingEntries({
    ownerEntries: openSwapCommitCovenantExclusion.entries,
    commitAmountSompi,
    listP2shAddress,
    changeAddress: ownerAddress,
    effectiveFeeRate,
    networkId,
    desktop
  });
  if (!commitFunding.ok) {
    return failure(409, {
      ok: false,
      reason: commitFunding.reason,
      stage: "commit_build",
      detail: commitFunding.detail,
      neededSompi: commitFunding.neededSompi,
      neededKas: commitFunding.neededKas,
      recommendedSelfSendSompi: commitFunding.recommendedSelfSendSompi,
      recommendedSelfSendKas: commitFunding.recommendedSelfSendKas,
      totalAvailableSompi: commitFunding.totalAvailableSompi,
      totalAvailableKas: commitFunding.totalAvailableKas,
      largestUtxoSompi: commitFunding.largestUtxoSompi,
      largestUtxoKas: commitFunding.largestUtxoKas,
      utxoCount: commitFunding.utxoCount,
      validUtxoCount: commitFunding.validUtxoCount,
      candidateInputLimit: commitFunding.candidateInputLimit,
      candidateAttempts: commitFunding.candidateAttempts,
      lastSelectionError: commitFunding.lastSelectionError,
      covenant_exclusion: openSwapCommitCovenantExclusion.exclusion
    });
  }
  const commitCreated = commitFunding.created;
  const commitPtxs = commitCreated && Array.isArray(commitCreated.transactions) ? commitCreated.transactions : [];
  if (!commitPtxs.length) {
    return failure(500, { ok: false, reason: "unexpected_commit_batch" });
  }
  const rid = `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const createdAtMs = Date.now();
  const createdAt = new Date(createdAtMs).toISOString();
  const ttlSeconds = Number(normalized.ttl || 0);
  const expiresAt = ttlSeconds > 0 ? new Date(createdAtMs + ttlSeconds * 1e3).toISOString() : "";
  const complianceOnly = (() => {
    if (normalized.kind !== "ca_to_kas") return false;
    const ca = typeof normalized?.sell?.ca === "string" ? normalized.sell.ca.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{64}$/.test(ca)) return false;
    if (!cnRecipientGatesFromPolicy) return false;
    try {
      const gates = cnRecipientGatesFromPolicy(cfg);
      return Array.isArray(gates.regulated_cas) && gates.regulated_cas.includes(ca);
    } catch {
      return false;
    }
  })();
  const sellDisplayName = normalized.kind === "ca_to_kas" ? String(sellMeta && sellMeta.sellName || normalized.sell?.name || "").trim().slice(0, 128) : "";
  const sellForDisplay = sellDisplayName ? { ...normalized.sell, name: sellDisplayName } : normalized.sell;
  const normalizedForDisplay = sellForDisplay === normalized.sell ? normalized : { ...normalized, sell: sellForDisplay };
  const offerTermsForHash = {
    version: 1,
    mode: "open_swap_v2",
    discovery: "manual_import",
    fillMode: "full_fill_only",
    protocol: { makerOp: "list", takerOp: "send" },
    kind: normalized.kind,
    maker: {
      walletId: normalized.maker.walletId,
      walletType: normalized.maker.walletType,
      networkId: normalized.maker.networkId,
      kasReceiveAddress: normalized.maker.kasReceiveAddress,
      userPubkey: normalized.maker.userPubkey
    },
    sell: normalized.sell,
    buy: normalized.buy,
    ttl: normalized.ttl,
    partial: normalized.partial,
    complianceOnly,
    makerListPayload,
    makerSendPayload,
    sendP2shAddress,
    sendRedeemScriptHex
  };
  const offerDraftBase = {
    version: 1,
    mode: "open_swap_v2",
    discovery: "manual_import",
    fillMode: "full_fill_only",
    protocol: {
      makerOp: "list",
      takerOp: "send"
    },
    kind: normalized.kind,
    maker: normalized.maker,
    sell: sellForDisplay,
    buy: normalized.buy,
    ttl: normalized.ttl,
    partial: normalized.partial,
    complianceOnly,
    offerDescription: normalized.offerDescription,
    offerInfoUrl: normalized.offerInfoUrl,
    createdAt,
    expiresAt,
    makerListPayload,
    makerSendPayload,
    sendP2shAddress,
    sendRedeemScriptHex
  };
  const cached = {
    createdAtMs,
    userId,
    walletId: String(active.id || "").trim(),
    networkId,
    feeRate: effectiveFeeRate,
    makerAddress0: String(active.address0 || "").trim(),
    makerUserPubkey: String(active.user_pubkey || "").trim(),
    normalized: normalizedForDisplay,
    offerDraftBase,
    offerTermsForHash,
    listRedeemScriptHex,
    listP2shAddress,
    sendRedeemScriptHex,
    sendP2shAddress,
    makerListPayload,
    makerSendPayload,
    commitPtxs
  };
  const unsignedCommit = commitPtxs.map((ptx) => ({
    tx: ptx.serializeToSafeJSON(),
    inputCount: Array.isArray(ptx.getUtxoEntries?.()) ? ptx.getUtxoEntries().length : 0
  }));
  return { ok: true, rid, cached, unsignedCommit, commitPtxs, normalizedForDisplay, offerDraftBase, openSwapCommitCovenantExclusion };
}
async function buildOpenMakerList({ cached, commitTxids, rpc, sleepMs, desktop, encodePushOnlyP2shSigScript }) {
  const failure = (status, body) => ({ ok: false, status, body });
  let stage = "p2sh_wait";
  cached.commitTxids = commitTxids;
  stage = "p2sh_wait";
  const deadlineMs = Date.now() + 12e4;
  const wanted = new Set(commitTxids);
  let commitEntry = null;
  while (Date.now() < deadlineMs) {
    try {
      const p2sh = await rpc.getUtxosByAddresses({ addresses: [cached.listP2shAddress] });
      const list = p2sh && Array.isArray(p2sh.entries) ? p2sh.entries : [];
      const match = list.find((e) => {
        const tid = e && e.outpoint ? e.outpoint.transactionId : "";
        return tid && wanted.has(tid);
      });
      commitEntry = match || null;
    } catch {
      commitEntry = null;
    }
    if (commitEntry) break;
    await sleepMs(500);
  }
  if (!commitEntry) {
    return failure(504, { ok: false, reason: "p2sh_commit_utxo_timeout", stage });
  }
  const buildReveal = async (feeRateToUse) => {
    const created = await createTransactions({
      priorityEntries: [commitEntry],
      entries: [],
      changeAddress: cached.sendP2shAddress,
      outputs: [],
      feeRate: feeRateToUse,
      priorityFee: 0n,
      networkId: cached.networkId
    });
    const transactions = created && Array.isArray(created.transactions) ? created.transactions : [];
    if (transactions.length !== 1) throw new Error("unexpected_reveal_batch");
    const reveal02 = transactions[0];
    const wantedTxid = String(commitEntry?.outpoint?.transactionId || "");
    const wantedIdx = Number(commitEntry?.outpoint?.index ?? -1);
    const inputIndex0 = reveal02.transaction.inputs.findIndex((input) => {
      const op = input && input.previousOutpoint ? input.previousOutpoint : null;
      const tid = op && typeof op.transactionId === "string" ? op.transactionId : "";
      const idx = op && typeof op.index === "number" ? op.index : -1;
      return tid === wantedTxid && idx === wantedIdx;
    });
    if (inputIndex0 === -1) throw new Error("p2sh_input_not_found");
    if (inputIndex0 !== 0) throw new Error("p2sh_input_not_input0");
    const dummySig = new Uint8Array(64);
    const dummySigScriptHex = encodePushOnlyP2shSigScript(dummySig, SighashType.SingleAnyOneCanPay, cached.listRedeemScriptHex);
    reveal02.fillInput(0, dummySigScriptHex);
    const requiredFee = desktop ? calculateTransactionFee(cached.networkId, reveal02.transaction) : openSwapToccataRequiredFee(cached.networkId, reveal02.transaction, "reveal_tx_mass_exceeds_standard");
    if (requiredFee === void 0) throw Error("Offer reveal exceeds standard mass.");
    return { reveal0: reveal02, requiredFee };
  };
  stage = "reveal_build";
  let revealBuilt = await buildReveal(cached.feeRate);
  if (revealBuilt.reveal0.feeAmount < revealBuilt.requiredFee) {
    const currentFee = revealBuilt.reveal0.feeAmount > 0n ? revealBuilt.reveal0.feeAmount : 1n;
    const scale = 1000000n;
    const scaled = (revealBuilt.requiredFee * scale + currentFee - 1n) / currentFee;
    const neededFeeRate = Math.max(1, cached.feeRate * (Number(scaled) / 1e6));
    const bumpedFeeRate = Math.max(cached.feeRate, neededFeeRate);
    revealBuilt = await buildReveal(bumpedFeeRate);
    cached.feeRate = bumpedFeeRate;
    if (revealBuilt.reveal0.feeAmount < revealBuilt.requiredFee) {
      return failure(500, { ok: false, reason: "reveal_fee_under_minimum", stage });
    }
  }
  const reveal0 = revealBuilt.reveal0;
  const input0 = reveal0.transaction.inputs?.[0] ?? null;
  const op0 = input0 && typeof input0 === "object" ? input0.previousOutpoint : null;
  const op0TxidHex = bytesToHex(op0 && op0.transactionId);
  if (!op0TxidHex) {
    return failure(500, { ok: false, reason: "commit_outpoint_txid_invalid", stage });
  }
  const txToSignObj = {
    version: reveal0.transaction.version,
    lockTime: reveal0.transaction.lockTime,
    subnetworkId: reveal0.transaction.subnetworkId,
    gas: reveal0.transaction.gas,
    payload: reveal0.transaction.payload,
    inputs: [
      {
        previousOutpoint: { transactionId: op0TxidHex, index: Number(op0.index) },
        sequence: input0.sequence,
        sigOpCount: input0.sigOpCount,
        utxo: input0.utxo
      }
    ],
    outputs: Array.isArray(reveal0.transaction.outputs) ? reveal0.transaction.outputs.map((out) => {
      const spkHex = spkToHex(out && out.scriptPublicKey);
      if (!spkHex) throw new Error("reveal_output_scriptPublicKey_invalid");
      return {
        value: typeof out?.value === "bigint" ? out.value : BigInt(String(out?.value || 0)),
        scriptPublicKey: spkHex
      };
    }) : []
  };
  if (!Array.isArray(txToSignObj.outputs) || !txToSignObj.outputs.length) {
    return failure(500, { ok: false, reason: "reveal_outputs_missing", stage });
  }
  let txToSignSafeJson = new Transaction2(txToSignObj).serializeToSafeJSON();
  if (desktop) {
    const safe = JSON.parse(txToSignSafeJson);
    safe.inputs[0].utxo.address = null;
    txToSignSafeJson = JSON.stringify(safe);
  }
  cached.txToSignObj = txToSignObj;
  cached.txToSignSafeJson = txToSignSafeJson;
  return { ok: true, txToSignSafeJson };
}
async function buildOpenMakerAuthorization({ cached, signature0, ctx }) {
  const { normalizeOpCheckSigSignature64, encodePushOnlyP2shSigScript, validateOpenSwapPskbV2, repoRoot } = ctx;
  const failure = (status, body) => ({ ok: false, status, body });
  const stage = "reveal_submit";
  const sig0 = normalizeOpCheckSigSignature64(signature0, "open_swap_v2.signature0");
  const sigScriptHex0 = encodePushOnlyP2shSigScript(sig0, SighashType.SingleAnyOneCanPay, cached.listRedeemScriptHex);
  const txToSign = Transaction2.deserializeFromSafeJSON(cached.txToSignSafeJson);
  const txInputs = Array.isArray(txToSign.inputs) ? txToSign.inputs : [];
  if (!txInputs[0]) {
    return failure(500, { ok: false, reason: "tx_to_sign_missing_input0", stage });
  }
  txInputs[0].signatureScript = sigScriptHex0;
  txToSign.inputs = txInputs;
  txToSign.finalize();
  const makerListPskb = buildOpenSwapPskbForOffer(cached.txToSignObj, sigScriptHex0, cached.listRedeemScriptHex, ctx);
  const v = await validateOpenSwapPskbV2(repoRoot, { phase: "offer", kind: cached.normalized.kind, pskb: makerListPskb });
  if (!v.ok) {
    return failure(500, {
      ok: false,
      reason: "open_swap_offer_internal_validation_failed",
      stage,
      errors: v.errors,
      warnings: v.warnings
    });
  }
  const listRevealTxid = String(txToSign.id || "").trim();
  if (!listRevealTxid) {
    return failure(500, { ok: false, reason: "reveal_local_txid_missing", stage });
  }
  const outputs = Array.isArray(txToSign.outputs) ? txToSign.outputs : [];
  let p2shSendIndex = -1;
  let p2shSendSompi = 0n;
  for (let i = 0; i < outputs.length; i++) {
    const out = outputs[i];
    const addrObj = addressFromScriptPublicKey3(out && out.scriptPublicKey ? out.scriptPublicKey : null, cached.networkId);
    const addr = addrObj ? addrObj.toString() : "";
    if (addr && addr === cached.sendP2shAddress) {
      p2shSendIndex = i;
      p2shSendSompi = typeof out?.value === "bigint" ? out.value : BigInt(String(out?.value || 0));
      break;
    }
  }
  if (p2shSendIndex < 0 || p2shSendSompi <= 0n) {
    return failure(500, { ok: false, reason: "p2sh_send_output_not_found", stage });
  }
  const makerAskSompi = kaspaToSompi2(String(cached.normalized?.buy?.amount || ""));
  if (makerAskSompi === void 0 || makerAskSompi <= 0n) {
    return failure(500, { ok: false, reason: "maker_ask_sompi_invalid", stage });
  }
  const sendTxToSignObj = buildOpenSwapSendTxToSignObj({
    listRevealTxid,
    p2shSendIndex,
    p2shSendSompi,
    sendP2shAddress: cached.sendP2shAddress,
    makerKasReceiveAddress: String(cached.normalized?.maker?.kasReceiveAddress || "").trim(),
    makerAskSompi
  });
  const sendTxToSignSafeJson = new Transaction2(sendTxToSignObj).serializeToSafeJSON();
  cached.revealTxToSubmitSafeJson = txToSign.serializeToSafeJSON();
  cached.makerListPskb = makerListPskb;
  cached.listRevealTxid = listRevealTxid;
  cached.p2shSendIndex = p2shSendIndex;
  cached.p2shSendSompi = p2shSendSompi.toString();
  cached.sendTxToSignObj = sendTxToSignObj;
  cached.sendTxToSignSafeJson = sendTxToSignSafeJson;
  return { ok: true, sendTxToSignSafeJson, listRevealTxid, p2shSendIndex, p2shSendSompi };
}
async function buildOpenMakerPackage({ cached, sendSignature0, ctx }) {
  const { normalizeOpCheckSigSignature64, encodePushOnlyP2shSigScript, validateOpenSwapPskbV2, repoRoot } = ctx;
  const failure = (status, body) => ({ ok: false, status, body });
  const stage = "send_submit";
  const sendSig0 = normalizeOpCheckSigSignature64(sendSignature0, "open_swap_v2.sendSignature0");
  const sendSigScriptHex0 = encodePushOnlyP2shSigScript(sendSig0, SighashType.SingleAnyOneCanPay, cached.sendRedeemScriptHex);
  const makerSendPskb = buildOpenSwapPskbForOffer(cached.sendTxToSignObj, sendSigScriptHex0, cached.sendRedeemScriptHex, ctx);
  const expectedSendJsonHex = buildCanonicalOpenSwapSendJsonHex(cached.normalized.kind, cached.normalized.sell);
  if (!expectedSendJsonHex) {
    return failure(500, { ok: false, reason: "maker_send_payload_invalid", stage });
  }
  const sendValidation = await validateOpenSwapPskbV2(repoRoot, {
    phase: "accept",
    kind: cached.normalized.kind,
    pskb: makerSendPskb,
    expectedSendJsonHex
  });
  if (!sendValidation.ok) {
    return failure(400, {
      ok: false,
      reason: "maker_send_pskb_invalid",
      stage,
      errors: sendValidation.errors,
      warnings: sendValidation.warnings
    });
  }
  const termsCommitment = buildOpenSwapTermsCommitment(cached.offerTermsForHash);
  const finalOfferDraft = {
    ...cached.offerDraftBase,
    termsCommitment,
    makerListPskb: cached.makerListPskb,
    makerSendPskb,
    listCommitTxids: cached.commitTxids,
    listRevealTxid: cached.listRevealTxid,
    p2shSendOutpoint: { txid: cached.listRevealTxid, index: cached.p2shSendIndex },
    p2shSendSompi: cached.p2shSendSompi,
    sendP2shAddress: cached.sendP2shAddress,
    sendRedeemScriptHex: cached.sendRedeemScriptHex
  };
  const offerBlob = JSON.stringify(finalOfferDraft);
  const offerId = crypto2.createHash("sha256").update(`${cached.listRevealTxid}
${termsCommitment}`, "utf8").digest("hex").slice(0, 24);
  return { ok: true, offerId, offerBlob, finalOfferDraft, makerSendPskb, termsCommitment };
}
function desktopMakerTerms(cached) {
  const payload = cached.makerListPayload;
  return { maker: cached.makerAddress0, makerPublicKey: cached.makerUserPubkey, asset: payload.ca ? { ca: payload.ca } : { tick: payload.tick }, amountRaw: String(payload.amt), askSompi: String(kaspaToSompi2(String(cached.normalized.buy.amount))), expiresAt: cached.offerDraftBase.expiresAt ? Date.parse(cached.offerDraftBase.expiresAt) : 0 };
}
function hydrateDesktopOfferCache(cache) {
  for (const key of ["txToSignObj", "sendTxToSignObj"]) {
    const tx = cache?.[key];
    if (!tx) continue;
    tx.lockTime = BigInt(tx.lockTime);
    tx.gas = BigInt(tx.gas);
    for (const input of tx.inputs || []) {
      input.sequence = BigInt(input.sequence);
      if (input.utxo) {
        input.utxo.amount = BigInt(input.utxo.amount);
        input.utxo.blockDaaScore = BigInt(input.utxo.blockDaaScore);
      }
    }
    for (const output of tx.outputs || []) output.value = BigInt(output.value);
  }
  return cache;
}
function desktopMakerCache(cached, offerRid) {
  const { commitPtxs, ...plain } = cached;
  return { offerRid, cache: plain };
}
export {
  analyzeOpenSwapRequest,
  buildOpenMakerAuthorization,
  buildOpenMakerCommit,
  buildOpenMakerList,
  buildOpenMakerPackage,
  buildOpenSwapSendTxToSignObj,
  desktopMakerCache,
  desktopMakerTerms,
  hydrateDesktopOfferCache,
  toBaseUnits
};
