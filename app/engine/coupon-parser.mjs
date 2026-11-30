import networkShared from './network-shared.mjs';
import engine from './send-engine.mjs';
export function createCouponParser(context){
const getNetworkSharedOrNull=()=>networkShared;
const getAppNetworkKeyOrNull=raw=>networkShared.normalizeAppNetworkKey(raw);
const getSelectedBroadcastTokenMeta=()=>context.tokenMeta;
const getCouponAmountDisplay=()=>context.amountDisplay;
const getActiveNetworkId=()=>context.networkId;
const getActiveAddress=()=>context.address;
const getSendEngineOrThrow=()=>engine;
function normalizeBroadcastAddressForMatch(raw) {
    return String(raw || '').trim().toLowerCase();
  }

function csvCellToText(value) {
    return String(value == null ? '' : value).trim();
  }

function parseCsvRows(text) {
    const src = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      const next = src[i + 1];

      if (inQuotes) {
        if (ch === '"' && next === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cell += ch;
        }
        continue;
      }

      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell);
        cell = '';
      } else if (ch === '\n') {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = '';
      } else if (ch !== '\r') {
        cell += ch;
      }
    }

    if (inQuotes) throw new Error('coupon_csv_unclosed_quote');
    row.push(cell);
    if (row.some((v) => String(v || '').trim())) rows.push(row);

    return rows;
  }

function normalizeCsvHeaderName(value) {
    return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  }

function addressPrefixForNetwork(networkId) {
    const shared = getNetworkSharedOrNull();
    if (shared && typeof shared.addressPrefixForNetwork === 'function') {
      const prefix = shared.addressPrefixForNetwork(networkId);
      return String(prefix || '').trim().toLowerCase();
    }
    return networkId === 'mainnet' ? 'kaspa:' : 'kaspatest:';
  }

function couponAddressValidForNetwork(address, networkId) {
    const addr = String(address || '').trim().toLowerCase();
    const prefix = addressPrefixForNetwork(networkId);
    return !!addr && !!prefix && addr.indexOf(prefix) === 0;
  }

function deriveSendToken(list) {
    const ca = String(list && list.ca ? list.ca : '').trim().toLowerCase();
    if (ca) return 'CA:' + ca;

    const assetName = String(list && list.assetName ? list.assetName : '').trim();
    if (assetName) return assetName;

    throw new Error('transfer_list_token_missing');
  }

function extractTxidFromResult(res) {
    if (res && typeof res.txid === 'string' && res.txid.trim()) {
      return res.txid.trim();
    }

    const keys = ['txids', 'revealTxids', 'commitTxids'];
    for (const key of keys) {
      const arr = res && Array.isArray(res[key]) ? res[key] : [];
      for (const v of arr) {
        const s = String(v || '').trim();
        if (s) return s;
      }
    }

    return '';
  }

function formatRawUnits(rawStr, decimals) {
    const raw = String(rawStr || '').trim();
    const d = Number(decimals);
    if (!/^\d+$/.test(raw)) return '';
    if (!Number.isInteger(d) || d < 0) return raw;
    if (d === 0) return raw.replace(/^0+(?=\d)/, '') || '0';

    const padded = raw.padStart(d + 1, '0');
    const whole = padded.slice(0, -d).replace(/^0+(?=\d)/, '') || '0';
    const frac = padded.slice(-d).replace(/0+$/, '');
    return frac ? whole + '.' + frac : whole;
  }

function parseTransferList(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('transfer_list_not_object');

    const version = Number(obj.version);
    if (version !== 1) throw new Error('transfer_list_version_invalid');

    const networkIdRaw = String(obj.networkId || '').trim();
    const networkId = getAppNetworkKeyOrNull(networkIdRaw);
    if (!networkId) throw new Error('transfer_list_network_invalid');

    const sourceWalletAddress = String(obj.sourceWalletAddress || '').trim();
    if (!sourceWalletAddress) throw new Error('transfer_list_source_wallet_missing');

    const assetName = String(obj.assetName || '').trim();
    const ca = String(obj.ca || '').trim().toLowerCase();
    const kind = String(obj.kind || '').trim();
    const decimals = Number.isInteger(obj.decimals) ? Number(obj.decimals) : null;
    const fulfillmentBatchId = String(obj.fulfillmentBatchId || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(fulfillmentBatchId)) throw new Error('transfer_list_batch_id_invalid');

    const rows = Array.isArray(obj.rows) ? obj.rows : [];
    if (rows.length === 0) throw new Error('transfer_list_rows_empty');

    const normalizedRows = rows.map((row, idx) => {
      const purchaseId = String(row && row.purchaseId ? row.purchaseId : '').trim();
      const to = String(row && row.to ? row.to : '').trim();
      const amountRaw = String(row && row.amountRaw ? row.amountRaw : '').trim();
      const fulfillmentExecutionNonce = String(
        row && row.fulfillmentExecutionNonce ? row.fulfillmentExecutionNonce : ''
      ).trim().toLowerCase();

      if (!purchaseId) throw new Error('transfer_list_row_purchase_id_missing:' + idx);
      if (!to) throw new Error('transfer_list_row_destination_missing:' + idx);
      if (!/^\d+$/.test(amountRaw) || amountRaw === '0') throw new Error('transfer_list_row_amount_invalid:' + idx);
      if (!/^[0-9a-f]{64}$/.test(fulfillmentExecutionNonce)) {
        throw new Error('transfer_list_row_execution_nonce_invalid:' + idx);
      }

      return {
        purchaseId,
        to,
        amountRaw,
        fulfillmentExecutionNonce
      };
    });

    return {
      version,
      networkId,
      sourceWalletAddress,
      assetName,
      ca,
      kind,
      decimals,
      fulfillmentBatchId,
      rows: normalizedRows
    };
  }

function buildCouponBroadcastListFromCsv(text) {
    const tokenMeta = getSelectedBroadcastTokenMeta();
    if (!tokenMeta.token) throw new Error('coupon_token_missing');
    if (tokenMeta.isKas) throw new Error('coupon_kas_not_supported');
    if (!Number.isInteger(tokenMeta.decimals) || tokenMeta.decimals < 0) throw new Error('coupon_token_decimals_missing');

    const amountDisplay = getCouponAmountDisplay();
    const amountRaw = getSendEngineOrThrow().humanToRawAmount(amountDisplay, tokenMeta.decimals);
    if (!amountRaw) throw new Error('coupon_amount_invalid');

    const networkId = getActiveNetworkId();
    if (!networkId) throw new Error('coupon_network_missing');

    const sourceWalletAddress = getActiveAddress();
    if (!sourceWalletAddress) throw new Error('coupon_source_wallet_missing');

    const parsed = parseCsvRows(text);
    if (parsed.length < 2) throw new Error('coupon_csv_rows_empty');

    const headers = parsed[0].map(normalizeCsvHeaderName);
    const addressIndex = headers.indexOf('address');
    if (addressIndex < 0) throw new Error('coupon_csv_address_header_missing');

    const labelIndex = headers.indexOf('label');
    const emailIndex = headers.indexOf('email');
    const subscriberIdIndex = headers.indexOf('subscriber_id');
    const notesIndex = headers.indexOf('notes');
    const seenAddresses = new Set();
    const rows = [];

    for (let i = 1; i < parsed.length; i++) {
      const row = parsed[i];
      if (!row || !row.some((v) => csvCellToText(v))) continue;

      const address = csvCellToText(row[addressIndex]);
      if (!address) throw new Error('coupon_csv_row_address_missing:' + String(i + 1));
      if (!couponAddressValidForNetwork(address, networkId)) throw new Error('coupon_csv_row_address_invalid:' + String(i + 1));

      const addressKey = normalizeBroadcastAddressForMatch(address);
      if (seenAddresses.has(addressKey)) throw new Error('coupon_csv_duplicate_address:' + String(i + 1));
      seenAddresses.add(addressKey);

      rows.push({
        address,
        to: address,
        label: labelIndex >= 0 ? csvCellToText(row[labelIndex]) : '',
        email: emailIndex >= 0 ? csvCellToText(row[emailIndex]) : '',
        subscriber_id: subscriberIdIndex >= 0 ? csvCellToText(row[subscriberIdIndex]) : '',
        notes: notesIndex >= 0 ? csvCellToText(row[notesIndex]) : '',
        amountRaw
      });
    }

    if (rows.length === 0) throw new Error('coupon_csv_rows_empty');

    return {
      version: 1,
      kind: 'coupon_broadcast',
      networkId,
      sourceWalletAddress,
      assetName: tokenMeta.isCa ? '' : tokenMeta.token,
      ca: tokenMeta.isCa ? tokenMeta.token.slice(3).toLowerCase() : tokenMeta.ca,
      token: tokenMeta.token,
      tokenLabel: tokenMeta.label,
      decimals: tokenMeta.decimals,
      couponAmountDisplay: amountDisplay,
      amountRaw,
      rows
    };
  }
return {parseTransferList,buildCouponBroadcastListFromCsv,deriveSendToken,extractTxidFromResult,formatRawUnits};}
