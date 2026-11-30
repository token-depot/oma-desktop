import { createHash } from "node:crypto";
import { checkOffer } from "./offer-confirmation.mjs";
import { offerScripts, offerSignatureScript } from "./offer-request.mjs";
import { reconcileTransaction } from "./transaction-recovery.mjs";
import { canonical } from "./transaction-review.mjs";

export const hostedOffersOrigin = "https://token-depot.com";
const hexId = /^[a-f0-9]{64}$/;
const units = /^[1-9][0-9]{0,38}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = text => createHash("sha256").update(text).digest("hex");
function kasAmount(sompi) {
  const value = BigInt(sompi);
  const fraction = (value % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return String(value / 100_000_000n) + (fraction ? "." + fraction : "");
}

export function hostedOpenPacket(k, quote, now = Date.now()) {
  const { authorization, offerId, asset, maker, askSompi, amount, expiresAt, requestId, validUntil } = quote;
  const network = quote.network === 'mainnet' ? 'mainnet' : 'testnet';
  const networkId = network === 'mainnet' ? 'mainnet' : 'testnet-10';
  if (!authorization || !uuid.test(requestId) || !Number.isSafeInteger(validUntil) || validUntil <= now ||
      !hexId.test(authorization.transactionId) || offerId !== networkId + ":oma-krc20-open-offer-v1:" + authorization.transactionId + ":0" ||
      !units.test(authorization.amountRaw) || !units.test(authorization.depositSompi) || BigInt(authorization.depositSompi) >= 30_000_000n ||
      !units.test(askSompi) || !/^(?:0|[1-9][0-9]{0,37})(?:\.[0-9]{1,18})?$/.test(amount) ||
      !(network === "mainnet" ? /^kaspa:[a-z0-9]{30,84}$/ : /^kaspatest:[a-z0-9]{30,84}$/).test(maker) || !/^0[23][a-f0-9]{64}$/.test(authorization.makerPublicKey) ||
      !asset || Object.keys(asset).length !== 1 || !(Object.hasOwn(asset,"tick") ? /^[A-Z]{4,6}$/.test(asset.tick) : hexId.test(asset.ca)) ||
      expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= now) ||
      typeof authorization.witness !== "string" || authorization.witness.length > 2000 || !/^41[a-f0-9]{128}84(?:[a-f0-9]{2})+$/.test(authorization.witness))
    throw Error("The website did not provide a supported public listing authorization.");
  const terms = {
    maker, makerPublicKey: authorization.makerPublicKey, asset,
    amountRaw: authorization.amountRaw, askSompi, expiresAt: expiresAt ?? 0,
  };
  const makerKey = new k.PublicKey(terms.makerPublicKey);
  const makerAddress = makerKey.toAddress(networkId);
  try {
    if (makerAddress.toString() !== maker) throw Error("Maker address differs from the listing authorization.");
  } finally { makerAddress.free(); makerKey.free(); }

  const scripts = offerScripts(k, { terms, network });
  try {
    const address = scripts.send.p2shAddress;
    const redeem = scripts.send.script.toString();
    if (offerSignatureScript(k, authorization.witness.slice(2, 130), redeem) !== authorization.witness)
      throw Error("The maker authorization does not match the published token script.");
    const send = k.payToAddressScript(address);
    const payout = k.payToAddressScript(maker);
    try {
      // The existing buyer builder reads this one authorized input and maker
      // payout. It obtains live UTXOs and constructs all other outputs itself.
      const makerAuthorization = [{
        inputs: [{
          previousOutpoint: { transactionId: authorization.transactionId, index: 0 },
          signatureScript: authorization.witness,
          utxoEntry: { amount: authorization.depositSompi, scriptPublicKey: send.toJSON(), isCoinbase: false },
        }],
        outputs: [{ amount: askSompi, scriptPublicKey: payout.toJSON() }],
      }];
      const body = JSON.stringify({
        mode: "open_swap_v2", complianceOnly: false, partial: { enabled: false },
        maker: { walletType: "standard", networkId, kasReceiveAddress: maker, userPubkey: terms.makerPublicKey },
        makerListPayload: { p: "krc-20", op: "list", ...asset, amt: terms.amountRaw },
        listRevealTxid: authorization.transactionId,
        p2shSendOutpoint: { txid: authorization.transactionId, index: 0 },
        sendP2shAddress: address, p2shSendSompi: authorization.depositSompi,
        makerSendPskb: "PSKB" + Buffer.from(JSON.stringify(makerAuthorization)).toString("hex"),
        sell: { amount },
        buy: { amount: kasAmount(askSompi) },
        expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(),
      });
      return { id: offerId, origin: hostedOffersOrigin, purchaseId: requestId,
        offerBlob: body, offerSha256: digest(body), quantityHuman: amount };
    } finally { send.free(); payout.free(); }
  } finally { scripts.list.script.free(); scripts.send.script.free(); }
}

export function createHostedOpenPurchaseSource({
  k, store, journal, rpcPool, selectedWallet, recoveryFetch = globalThis.fetch, now = Date.now,
}) {
  const incoming = new Map();
  function saved(selection, id) {
    if (!uuid.test(id)) return null;
    return Object.values(store.read()).find(record => record.owner === selection.id && record.operationId === id &&
      record.input?.kind === "hosted-buyer" && record.phases?.offer_buy?.request?.origin === hostedOffersOrigin) ?? null;
  }
  async function settlement(phase, result) {
    const request = phase.request, publicTransaction = result.transactions[0];
    const transactionId = JSON.parse(publicTransaction).id;
    const [accepted, token] = await Promise.all([
      reconcileTransaction({ k, rpc: await rpcPool.get(request.network), network: request.network,
        text: publicTransaction, fetchImpl: recoveryFetch }),
      checkOffer(k, request, result, { fetchImpl: recoveryFetch }),
    ]);
    const status = accepted.status === "accepted" && accepted.transactionId === transactionId && token?.txid === transactionId
      ? token.state === "confirmed" && token.outcome === "purchased" ? "confirmed" :
        token.state === "rejected" ? "rejected" : "pending"
      : "pending";
    return { status, transactionId };
  }
  return {
    route: () => hostedOffersOrigin,
    accept(selection, quote) {
      for (const [id, item] of incoming) if (item.until <= now()) incoming.delete(id);
      if (incoming.size >= 16) throw Error("Finish the current website purchase before starting another.");
      const identity = selectedWallet(selection);
      if (identity.network !== (quote.network === 'mainnet' ? 'mainnet' : 'testnet') || identity.address === quote.maker)
        throw Error("Select a different wallet on the offer’s network.");
      const prior = Object.values(store.read()).find(record => record.owner === selection.id &&
        record.input?.kind === "hosted-buyer" && record.input.offerId === quote.offerId &&
        record.phases?.offer_buy && journal.get(record.phases.offer_buy.request.requestId)?.status !== "cancelled");
      if (prior) return prior.operationId;
      const packet = hostedOpenPacket(k, quote, now());
      incoming.set(packet.purchaseId, { packet, owner: selection.id, identity, until: quote.validUntil });
      return packet.purchaseId;
    },
    async purchase(selection, id, action, proof) {
      const identity = selectedWallet(selection);
      const record = saved(selection, id);
      if (record && canonical(record.identity) !== canonical(identity))
        throw Error("Select the wallet that started this purchase.");
      const queued = incoming.get(id);
      const matches = queued && queued.owner === selection.id && queued.until > now() &&
        canonical(queued.identity) === canonical(identity);
      const offerId = record?.input.offerId ?? (matches ? queued.packet.id : null);
      if (!offerId) throw Error("The public offer review expired. Reopen the offer from Token Depot.");
      const response = { id, origin: hostedOffersOrigin, offerId };
      if (action === "packet" && matches) return { ...queued.packet, buyer: identity };
      const phase = record?.phases.offer_buy, row = phase && journal.get(phase.request.requestId);
      if (action === "cancel" && !row?.result) {
        incoming.delete(id);
        return { ...response, status: "cancelled" };
      }
      if (action === "status" || action === "proof") {
        if (action === "proof" && (!row?.result || canonical(row.result) !== canonical(proof?.result) ||
            canonical(phase.request) !== canonical(proof?.request)))
          throw Error("Local purchase confirmation differs from the saved approval.");
        if (record?.completion) return { ...response, ...record.completion };
        if (!row?.result) return { ...response, status: row?.status === "cancelled" ? "cancelled" : "awaiting_review" };
        return { ...response, ...await settlement(phase, row.result) };
      }
      throw Error("The website purchase could not be resumed.");
    },
    resumable(selection) {
      return Object.values(store.read()).filter(record => record.owner === selection.id &&
        record.input?.kind === "hosted-buyer" && !record.completion && record.phases?.offer_buy &&
        Boolean(journal.get(record.phases.offer_buy.request.requestId)?.result))
        .map(record => record.operationId);
    },
  };
}
