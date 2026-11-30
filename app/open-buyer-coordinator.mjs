// Native DOS Open Buy uses the original builder and the existing app signing journal.
import { createHash } from "node:crypto";
import { createOfferServer } from "./offer-server.mjs";
import { canonical } from "./transaction-review.mjs";
import { formatUnits } from "./public-runtime.mjs";
import { readTokenMetadata, tokenDisplay } from "./token-metadata.mjs";

const purchaseId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash = text => createHash("sha256").update(text).digest("hex");

export function createOpenBuyerCoordinator({ k, rpcPool, appSigning, journal, store, homeDos,
    selectedWallet, isReady, builder, recoveryFetch = globalThis.fetch, metadata = readTokenMetadata, hosted = false }) {
  const servers = new Map(), inFlight = new Set();
  function selected(selection) {
    const identity = selectedWallet(selection);
    if (!identity || (!hosted && identity.network !== "testnet") || !isReady(selection)) throw Error("Select and unlock the buying wallet on the offer’s network.");
    const origin = homeDos.route(selection);
    if (!origin) throw Error("Connect the buying wallet to its home DOS.");
    return { identity, origin };
  }
  function server(origin) {
    if (!servers.has(origin)) servers.set(origin, createOfferServer({ k, journal, store, origin, recoveryFetch, localOpenMaker: hosted }));
    return servers.get(origin);
  }
  function recheck(selection, expected) {
    const current = selected(selection);
    if (canonical(current) !== canonical(expected)) throw Error("Buying wallet or home DOS changed.");
  }
  async function prepare(selection, link, remote, current, offers, operationId) {
    if (remote.status !== "awaiting_review") throw Error("Retrieve this purchase from the original Desktop Wallet.");
    const packet = await homeDos.purchase(selection, link, "packet");
    if (packet.origin !== current.origin || packet.purchaseId !== operationId || packet.id !== remote.offerId ||
        typeof packet.offerBlob !== "string" || hash(packet.offerBlob) !== packet.offerSha256 ||
        packet.buyer?.address !== current.identity.address || packet.buyer?.publicKey !== current.identity.publicKey)
      throw Error("The DOS offer or buying wallet changed.");
    const network = current.identity.network;
    const networkId = network === 'mainnet' ? 'mainnet' : 'testnet-10';
    const offer = JSON.parse(packet.offerBlob), maker = offer.maker, list = offer.makerListPayload;
    if (offer.mode !== "open_swap_v2" || maker?.walletType !== "standard" || maker.networkId !== networkId ||
        offer.complianceOnly !== false || offer.partial?.enabled !== false || list?.p !== "krc-20" || list.op !== "list" ||
        packet.id !== networkId + ":oma-krc20-open-offer-v1:" + offer.listRevealTxid + ":0" ||
        offer.p2shSendOutpoint?.txid !== offer.listRevealTxid || offer.p2shSendOutpoint.index !== 0)
      throw Error("The DOS offer does not match a supported personal Open Swap.");
    const terms = { maker: maker.kasReceiveAddress, makerPublicKey: maker.userPubkey,
      asset: list.ca ? { ca: list.ca } : { tick: list.tick }, amountRaw: String(list.amt),
      askSompi: String(k.kaspaToSompi(String(offer.buy?.amount))), expiresAt: offer.expiresAt ? Date.parse(offer.expiresAt) : 0 };
    const token = list.ca ? "CA:" + list.ca : list.tick;
    const display = tokenDisplay(await metadata({ network, token }), network, token, terms.amountRaw);
    if (display.amount !== packet.quantityHuman) throw Error("The token display quantity differs from the listed amount.");
    const rpc = await rpcPool.get(network);
    const built = await builder.buildOpenBuyerTransaction({
      rpc, rpcNetworkId: networkId, offer, offerId: packet.id,
      takerKasSendAddress: current.identity.address, takerTokenReceiveAddress: current.identity.address,
      makerWalletType: "standard", makerCustodyModel: "self_1of1", takerWalletType: "standard", custodyModel: "self_1of1"
    });
    if (!built.ok) {
      if (["no_utxos", "insufficient_funds_for_offer", "open_swap_send_finalize_taker_only_covenant_utxos"].includes(built.body.reason)) {
        const price = formatUnits(terms.askSompi, 8);
        const available = formatUnits(built.body.availableSompi ?? "0", 8);
        throw Error(`Insufficient KAS. This offer costs ${price} KAS plus the token carrier and network fee. Available buyer funding was ${available} KAS.`);
      }
      if (built.body.reason === "offer_send_outpoint_consumed") throw Error("This offer is no longer available.");
      throw Error("The original Open buyer builder could not prepare this offer.");
    }
    recheck(selection, current);
    const transaction = builder.normalizeDesktopOfferTransaction(built.txToSignSafeJson, network);
    return offers.prepare({ owner: selection.id, identity: current.identity, operationId, stage: "offer_buy",
      terms, transaction, listing: { transactionId: offer.listRevealTxid, index: 0, amountSompi: String(offer.p2shSendSompi) },
      input: { kind: hosted ? "hosted-buyer" : "dos-buyer", offerId: packet.id },
      context: { display: hosted ? { ...display, hosted: true } : display, offerSha256: packet.offerSha256 }
    });
  }
  function signedFee(request, result) {
    const tx = k.Transaction.deserializeFromSafeJSON(result.transactions[0]);
    try {
      const networkId = request.network === 'mainnet' ? 'mainnet' : 'testnet-10';
      const mass = k.calculateTransactionMass(networkId, tx);
      if (mass > k.maximumStandardTransactionMass() ||
          BigInt(request.maxFeeSompi) < builder.openSwapFinalizeToccataRequiredFee(networkId, mass))
        throw Error("The signed purchase does not meet the Open Swap fee rules. Keep the saved operation.");
    } finally { tx.free(); }
  }
  return {
    reviewDetails(requestId) {
      for (const record of Object.values(store.read())) {
        const phase = record.phases?.offer_buy;
        if (phase?.request.requestId === requestId) return phase.context.display;
      }
      return null;
    },
    async advance(selection, link, operationId, decision = "advance") {
      if (!purchaseId.test(operationId) || inFlight.has(selection.id)) throw Error("This purchase is already being checked.");
      inFlight.add(selection.id);
      try {
        const current = selected(selection), offers = server(current.origin);
        const remote = await homeDos.purchase(selection, link, "status");
        if (remote.origin !== current.origin || remote.id !== operationId) throw Error("The home DOS purchase changed.");
        if (remote.status === "cancelled") return { status: "cancelled" };
        const record = offers.restore(selection.id, operationId);
        if (record && (canonical(record.identity) !== canonical(current.identity) ||
            record.phases.offer_buy?.request.origin !== current.origin || record.input.offerId !== remote.offerId))
          throw Error("A different purchase uses this saved operation.");
        if (!record) {
          if (decision === "check") return { status: remote.status, transactionId: remote.transactionId };
          if (decision !== "advance") throw Error("There is no saved wallet purchase to cancel.");
          const prepared = await prepare(selection, link, remote, current, offers, operationId);
          return { status: "review", requestId: prepared.request.requestId };
        }
        const request = record.phases.offer_buy.request, row = journal.get(request.requestId);
        const result = appSigning.savedResult(request.requestId);
        if (decision === "cancel" || row.status === "cancelled" || !result && request.expiresAt <= Date.now()) {
          if (result) throw Error("The purchase is signed. Resume this exact payment.");
          if (row.status !== "cancelled") await appSigning.execute({ op: "cancel", id: request.requestId });
          const reply = await homeDos.purchase(selection, link, "cancel");
          if (reply.status !== "cancelled") throw Error("The DOS could not cancel the unsigned purchase.");
          return { status: "cancelled" };
        }
        if (!result) {
          if (decision === "check") return { status: remote.status, transactionId: remote.transactionId };
          if (remote.status !== "awaiting_review") throw Error("Retrieve this signed purchase from the original Desktop Wallet.");
          return { status: "review", requestId: request.requestId };
        }
        const txid = JSON.parse(result.transactions[0]).id;
        const terminal = state => ["confirmed", "rejected"].includes(state.status);
        const complete = state => {
          if (state.transactionId !== txid) throw Error("DOS confirmed a different transaction.");
          if (!record.completion) offers.complete(selection.id, operationId, { status: state.status, transactionId: txid });
          return { status: state.status, transactionId: txid };
        };
        if (terminal(remote)) return complete(remote);
        if (decision === "check") return { status: "pending", transactionId: txid };
        signedFee(request, result);
        const rpc = await rpcPool.get(request.network);
        recheck(selection, current);
        // Reconciliation checks the original saved input set and bytes before any retry.
        let submissionError;
        try { await offers.submit({ owner: selection.id, operationId, result, rpc }); }
        catch (error) { submissionError = error; }
        const evidence = await homeDos.purchase(selection, link, "proof", { request, result });
        if (terminal(evidence)) return complete(evidence);
        if (evidence.status !== "pending" || evidence.transactionId !== txid) throw Error("DOS did not record the exact signed payment.");
        return { status: "pending", transactionId: txid, uncertain: !!submissionError };
      } finally { inFlight.delete(selection.id); }
    }
  };
}
