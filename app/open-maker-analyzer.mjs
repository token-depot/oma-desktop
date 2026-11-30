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
function normalizeAppNetworkKey(input) {
  const raw = typeof input === "string" ? input.trim().toLowerCase() : "";
  if (!raw) return null;
  if (raw === "mainnet") return "mainnet";
  if (raw === "tn10") return "tn10";
  if (raw === "testnet") return "tn10";
  if (raw === "testnet-10") return "tn10";
  return null;
}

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
export {
  analyzeOpenSwapRequest
};
