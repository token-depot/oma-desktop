// Compliance_Wallet/server/src/routes/open_swap_cancel.ts
import { calculateTransactionFee, createTransactions, SighashType, Transaction } from "./engine/sdk/kaspa.js";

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

// Compliance_Wallet/server/src/routes/open_swap_cancel.ts
function cancellationFeeRateFloor(networkId) {
  const toccataFloor = krc20ToccataFeeRateFloorFromAppNetworkKey(networkId === "testnet-10" ? "tn10" : "mainnet");
  return networkId === "testnet-10" ? Math.max(200, toccataFloor) : toccataFloor;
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
async function buildOpenCancellation({
  sendEntry,
  p2shSendOutpoint,
  makerKasReceiveAddress,
  sendRedeemScriptHex,
  networkId,
  encodePushOnlyP2shSigScript,
  minimumFee = (transaction) => calculateTransactionFee(networkId, transaction)
}) {
  const buildCancel = async (feeRateToUse) => {
    const created = await createTransactions({
      priorityEntries: [sendEntry],
      entries: [],
      changeAddress: makerKasReceiveAddress,
      outputs: [],
      feeRate: feeRateToUse,
      priorityFee: 0n,
      networkId
    });
    const transactions = created && Array.isArray(created.transactions) ? created.transactions : [];
    if (transactions.length !== 1) throw new Error("unexpected_cancel_batch");
    const cancel0 = transactions[0];
    const inputIndex0 = cancel0.transaction.inputs.findIndex((input) => {
      const op = input && input.previousOutpoint ? input.previousOutpoint : null;
      const txid = typeof op?.transactionId === "string" ? op.transactionId.trim() : "";
      const index = Number(op?.index ?? -1);
      return txid === p2shSendOutpoint.txid && index === p2shSendOutpoint.index;
    });
    if (inputIndex0 === -1) throw new Error("p2sh_send_input_not_found");
    if (inputIndex0 !== 0) throw new Error("p2sh_send_input_not_input0");
    const dummySig = new Uint8Array(64);
    const dummySigScriptHex = encodePushOnlyP2shSigScript(dummySig, SighashType.SingleAnyOneCanPay, sendRedeemScriptHex);
    cancel0.fillInput(0, dummySigScriptHex);
    const requiredFee = minimumFee(cancel0.transaction);
    if (requiredFee === void 0) throw Error("Offer cancellation exceeds standard mass.");
    return { cancel0, requiredFee };
  };
  const feeRateFloor = cancellationFeeRateFloor(networkId);
  let cancelFeeRate = feeRateFloor;
  let cancelBuilt = await buildCancel(cancelFeeRate);
  for (let pass = 0; pass < 4 && cancelBuilt.cancel0.feeAmount < cancelBuilt.requiredFee; pass++) {
    const currentFee = cancelBuilt.cancel0.feeAmount > 0n ? cancelBuilt.cancel0.feeAmount : 1n;
    const scale = 1000000n;
    const scaled = (cancelBuilt.requiredFee * scale + currentFee - 1n) / currentFee;
    const feeRateMultiplier = Number(scaled) / 1e6;
    const bumpedFeeRate = Math.max(feeRateFloor, cancelFeeRate * feeRateMultiplier * 1.02, cancelFeeRate + 1e-6);
    if (!Number.isFinite(bumpedFeeRate) || bumpedFeeRate <= cancelFeeRate) break;
    cancelFeeRate = bumpedFeeRate;
    cancelBuilt = await buildCancel(cancelFeeRate);
  }
  if (cancelBuilt.cancel0.feeAmount < cancelBuilt.requiredFee) {
    return { ok: false, reason: "cancel_fee_under_minimum", details: {
      feeSompi: cancelBuilt.cancel0.feeAmount.toString(),
      requiredFeeSompi: cancelBuilt.requiredFee.toString(),
      feeRate: cancelFeeRate
    } };
  }
  const input0 = cancelBuilt.cancel0.transaction.inputs?.[0] ?? null;
  const op0 = input0 && typeof input0 === "object" ? input0.previousOutpoint : null;
  const op0TxidHex = bytesToHex(op0 && op0.transactionId);
  if (!op0TxidHex) {
    return { ok: false, reason: "cancel_outpoint_txid_invalid" };
  }
  const txToSignObj = {
    version: cancelBuilt.cancel0.transaction.version,
    lockTime: cancelBuilt.cancel0.transaction.lockTime,
    subnetworkId: cancelBuilt.cancel0.transaction.subnetworkId,
    gas: cancelBuilt.cancel0.transaction.gas,
    payload: cancelBuilt.cancel0.transaction.payload,
    inputs: [
      {
        previousOutpoint: { transactionId: op0TxidHex, index: Number(op0.index) },
        sequence: input0.sequence,
        sigOpCount: input0.sigOpCount,
        utxo: input0.utxo
      }
    ],
    outputs: Array.isArray(cancelBuilt.cancel0.transaction.outputs) ? cancelBuilt.cancel0.transaction.outputs.map((out) => {
      const spkHex = spkToHex(out && out.scriptPublicKey);
      if (!spkHex) throw new Error("cancel_output_scriptPublicKey_invalid");
      return {
        value: typeof out?.value === "bigint" ? out.value : BigInt(String(out?.value || 0)),
        scriptPublicKey: spkHex
      };
    }) : []
  };
  if (!Array.isArray(txToSignObj.outputs) || txToSignObj.outputs.length !== 1) {
    return { ok: false, reason: "cancel_output_count_invalid", details: { outputCount: txToSignObj.outputs.length } };
  }
  const txToSignSafeJson = new Transaction(txToSignObj).serializeToSafeJSON();
  return { ok: true, txToSignSafeJson, outputCount: txToSignObj.outputs.length };
}
export {
  buildOpenCancellation,
  bytesToHex,
  spkToHex
};
