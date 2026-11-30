import { createHash, randomUUID } from "node:crypto";
import { createOfferServer } from "./offer-server.mjs";
import { checkOffer } from "./offer-confirmation.mjs";
import { offerScripts, offerSignatureScript } from "./offer-request.mjs";
import { readTokenMetadata, tokenDisplay } from "./token-metadata.mjs";
import { reconcileTransaction } from "./transaction-recovery.mjs";
import { canonical } from "./transaction-review.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest = text => createHash("sha256").update(text).digest("hex");
const settled = status => status === "cancelled" || status === "rejected";
const networkId = network => network === "testnet" ? "testnet-10" : "mainnet";
const listingId = (txid, network) => networkId(network) + ":oma-krc20-open-offer-v1:" + txid + ":0";

function exactEntry(entries, listing) {
  const matches = entries.filter(entry => {
    const outpoint = entry.outpoint;
    try { return outpoint.transactionId === listing.transactionId && outpoint.index === listing.index; }
    finally { outpoint?.free?.(); }
  });
  return matches.length === 1 && matches[0].isCoinbase === false &&
    String(matches[0].amount) === listing.amountSompi ? matches[0] : null;
}

export function createOpenCancelCoordinator({ k, rpcPool, appSigning, journal, store, homeDos,
    selectedWallet, isReady, builder, normalizeDesktopOfferTransaction, localOrigin,
    recoveryFetch = globalThis.fetch, metadata = readTokenMetadata, now = Date.now }) {
  const servers = new Map(), inFlight = new Set();
  function selected(selection, paired = true) {
    const identity = selectedWallet(selection);
    if (!["mainnet", "testnet"].includes(identity?.network) || identity.network !== selection.network ||
        (paired && identity.network !== "testnet") || !isReady(selection))
      throw Error("Select and unlock the maker wallet on the listing network.");
    const origin = paired ? homeDos?.route(selection) : localOrigin;
    if (!origin) throw Error("Connect the maker wallet to its home DOS.");
    return { identity, origin };
  }
  function recheck(selection, current, paired = true) {
    if (canonical(selected(selection, paired)) !== canonical(current)) throw Error("The maker wallet or home DOS changed.");
  }
  function offerServer(origin, local = false) {
    const key = local ? "local:" + origin : origin;
    if (!servers.has(key)) servers.set(key, createOfferServer({ k, journal, store, origin, now, recoveryFetch,
      localOpenMaker: local }));
    return servers.get(key);
  }
  function existing(selection, identity, offerId) {
    const records = Object.values(store.read()).filter(record => record.owner === selection.id &&
      record.input.offerId === offerId && canonical(record.identity) === canonical(identity) &&
      record.phases.offer_cancel && journal.get(record.phases.offer_cancel.request.requestId)?.status !== "cancelled");
    if (records.length > 1) throw Error("Multiple saved cancellations need reconciliation.");
    return records[0];
  }
  async function prepare(selection, packet, operationId, current, offers, paired) {
    const { terms, listing, offerSha256, quantityHuman } = packet;
    const { network } = selection;
    if (typeof packet.offerBlob !== "string" || digest(packet.offerBlob) !== offerSha256 ||
        terms?.maker !== current.identity.address || terms.makerPublicKey !== current.identity.publicKey ||
        !listing || packet.offerId !== listingId(listing.transactionId, network))
      throw Error("The saved listing or maker wallet changed.");
    const offer = JSON.parse(packet.offerBlob);
    const token = terms.asset.ca ? "CA:" + terms.asset.ca : terms.asset.tick;
    const display = tokenDisplay(await metadata({ network, token }), network, token, terms.amountRaw);
    if (paired && display.amount !== quantityHuman) throw Error("The cancellation quantity differs from the published amount.");
    const scripts = offerScripts(k, { network, terms });
    let transaction;
    try {
      const address = scripts.send.p2shAddress, redeem = scripts.send.script.toString();
      if (offer.mode !== "open_swap_v2" || offer.maker?.networkId !== networkId(network) ||
          offer.maker?.walletType !== "standard" || offer.complianceOnly !== false || offer.partial?.enabled !== false ||
          offer.sendP2shAddress !== address || offer.sendRedeemScriptHex !== redeem ||
          offer.p2shSendOutpoint?.txid !== listing.transactionId || offer.p2shSendOutpoint.index !== 0 ||
          listing.index !== 0 || String(offer.p2shSendSompi) !== listing.amountSompi)
        throw Error("The saved package differs from the exact listing output.");
      const rpc = await rpcPool.get(network);
      const { entries } = await rpc.getUtxosByAddresses({ addresses: [address] });
      try {
        const entry = exactEntry(entries, listing);
        if (!entry) throw Error("The original listing output is spent, changed, or unavailable.");
        const built = await builder.buildOpenCancellation({
          sendEntry: entry, p2shSendOutpoint: offer.p2shSendOutpoint,
          makerKasReceiveAddress: terms.maker, sendRedeemScriptHex: redeem, networkId: networkId(network),
          encodePushOnlyP2shSigScript: (signature, _sighash, script) => offerSignatureScript(k, signature, script)
        });
        if (!built.ok) throw Error("The existing Open builder could not prepare the cancellation fee and return.");
        transaction = normalizeDesktopOfferTransaction(built.txToSignSafeJson, network);
      } finally { entries?.forEach(entry => entry.free?.()); }
    } finally { scripts.list.script.free(); scripts.send.script.free(); }
    recheck(selection, current, paired);
    return offers.prepare({ owner: selection.id, identity: current.identity, operationId,
      stage: "offer_cancel", terms, transaction, listing,
      input: { kind: paired ? "dos-maker-cancel" : "local-maker-cancel", offerId: packet.offerId },
      context: { display, offerSha256 } });
  }
  return {
    async inspectLocal(selection, offer) {
      const current = selected(selection, false);
      if (offer.mode !== "open_swap_v2" || offer.maker?.networkId !== networkId(selection.network) ||
          offer.maker.kasReceiveAddress !== current.identity.address ||
          offer.maker.userPubkey !== current.identity.publicKey || offer.p2shSendOutpoint?.index !== 0 ||
          offer.listRevealTxid !== offer.p2shSendOutpoint.txid || !/^[a-f0-9]{64}$/.test(offer.listRevealTxid))
        return { status: "unverified" };
      const record = existing(selection, current.identity, listingId(offer.listRevealTxid, selection.network));
      if (record?.completion) return record.completion;
      const request = record?.phases.offer_cancel.request;
      if (request && appSigning.savedResult(request.requestId))
        return { status: "pending" };
      if (request?.expiresAt > now()) return { status: "review" };
      try {
        const rpc = await rpcPool.get(selection.network);
        const { entries } = await rpc.getUtxosByAddresses({ addresses: [offer.sendP2shAddress] });
        try {
          const listing = { transactionId: offer.listRevealTxid, index: 0, amountSompi: String(offer.p2shSendSompi) };
          return { status: exactEntry(entries, listing) ? "unspent" : "unavailable" };
        } finally { entries?.forEach(entry => entry.free?.()); }
      } catch { return { status: "unverified" }; }
    },
    async advanceLocal(selection, source, action = "advance") {
      if (inFlight.has(selection.id)) throw Error("This cancellation is already being checked.");
      inFlight.add(selection.id);
      try {
        const current = selected(selection, false);
        const packet = { ...source, offerId: listingId(source.listing.transactionId, selection.network),
          offerSha256: digest(source.offerBlob) };
        const saved = existing(selection, current.identity, packet.offerId);
        if (!saved) {
          if (action !== "advance") return { status: "dismissed" };
          const prepared = await prepare(selection, packet, randomUUID(), current, offerServer(current.origin, true), false);
          return { status: "review", requestId: prepared.request.requestId };
        }
        const request = saved.phases.offer_cancel.request;
        if (canonical(request.listing) !== canonical(source.listing) ||
            canonical(request.terms) !== canonical(source.terms) ||
            saved.phases.offer_cancel.context.offerSha256 !== packet.offerSha256)
          throw Error("The saved cancellation does not match the original listing.");
        const offers = offerServer(request.origin, true);
        const record = offers.restore(selection.id, saved.operationId);
        if (record.completion) return record.completion;
        const result = appSigning.savedResult(request.requestId);
        if (!result) {
          if (action === "check") return { status: "review" };
          if (action === "dismiss" || request.expiresAt <= now()) {
            await appSigning.execute({ op: "cancel", id: request.requestId });
            if (action === "dismiss") return { status: "dismissed" };
            const prepared = await prepare(selection, packet, randomUUID(), current, offerServer(current.origin, true), false);
            return { status: "review", requestId: prepared.request.requestId };
          }
          return { status: "review", requestId: request.requestId };
        }
        if (action === "dismiss") throw Error("This cancellation is already signed. Check its status.");
        const rpc = await rpcPool.get(selection.network), text = result.transactions[0];
        const txid = JSON.parse(text).id;
        recheck(selection, current, false);
        let uncertain = false;
        if (action === "advance") {
          try { await offers.submit({ owner: selection.id, operationId: record.operationId, result, rpc }); }
          catch { uncertain = true; }
        }
        const [chain, tokens] = await Promise.all([
          reconcileTransaction({ k, rpc, network: selection.network, text, fetchImpl: recoveryFetch }),
          checkOffer(k, request, result, { fetchImpl: recoveryFetch })
        ]);
        recheck(selection, current, false);
        if (chain.status === "accepted" && chain.transactionId === txid && tokens?.txid === txid &&
            (tokens.state === "confirmed" && tokens.outcome === "cancelled" || tokens.state === "rejected")) {
          return offers.complete(selection.id, record.operationId,
            { status: tokens.state === "confirmed" ? "cancelled" : "rejected", transactionId: txid });
        }
        return { status: "pending", transactionId: txid, uncertain, retryable: chain.status === "retryable" };
      } finally { inFlight.delete(selection.id); }
    },
    reviewDetails(requestId) {
      for (const record of Object.values(store.read())) {
        const phase = record.phases?.offer_cancel;
        if (phase?.request.requestId === requestId)
          return { ...phase.context.display, local: record.input.kind === "local-maker-cancel" };
      }
      return null;
    },
    async advance(selection, link, id, action = "advance") {
      if (!uuid.test(id) || inFlight.has(selection.id)) throw Error("This cancellation is already being checked.");
      inFlight.add(selection.id);
      try {
        const current = selected(selection);
        const offers = offerServer(current.origin);
        const remote = await homeDos.cancellation(selection, link, "status");
        if (remote.origin !== current.origin || remote.id !== id) throw Error("The home DOS cancellation changed.");
        const record = offers.restore(selection.id, id);
        if (record && (canonical(record.identity) !== canonical(current.identity) ||
            record.phases.offer_cancel?.request.origin !== current.origin || record.input.offerId !== remote.offerId))
          throw Error("The local cancellation belongs to a different listing or wallet.");
        const request = record?.phases.offer_cancel.request;
        const row = request && journal.get(request.requestId);
        const result = request && appSigning.savedResult(request.requestId);
        const complete = state => {
          const txid = JSON.parse(result.transactions[0]).id;
          if (state.transactionId !== txid) throw Error("The DOS recorded a different cancellation transaction.");
          if (!record.completion) offers.complete(selection.id, id, { status: state.status, transactionId: txid });
          return { status: state.status, transactionId: txid };
        };
        if (settled(remote.status)) return result ? complete(remote) : remote;
        if (remote.status === "dismissed") {
          if (result) throw Error("The signed cancellation is saved. Check its exact status before another attempt.");
          return { status: "dismissed" };
        }
        if (action === "check") return remote;
        if (!record) {
          if (action !== "advance" || remote.status !== "awaiting_review")
            throw Error("Resume this cancellation on the wallet that holds its saved request.");
          if (existing(selection, current.identity, remote.offerId))
            throw Error("This listing already has a saved cancellation. Resume it in the Desktop Swap modal.");
          const packet = await homeDos.cancellation(selection, link, "packet");
          if (packet.origin !== current.origin || packet.id !== remote.id || packet.offerId !== remote.offerId)
            throw Error("The published listing or maker wallet changed.");
          const prepared = await prepare(selection, packet, remote.id, current, offers, true);
          return { status: "review", requestId: prepared.request.requestId };
        }
        if (action === "dismiss" || row?.status === "cancelled" || !result && request.expiresAt <= now()) {
          if (result) throw Error("The signed cancellation is saved. Resume its exact result.");
          if (row?.status !== "cancelled") await appSigning.execute({ op: "cancel", id: request.requestId });
          const reply = await homeDos.cancellation(selection, link, "dismiss");
          if (reply.status !== "dismissed") throw Error("DOS could not close this unsigned request.");
          return { status: "dismissed" };
        }
        if (!result) {
          if (remote.status !== "awaiting_review") throw Error("Resume this cancellation on the wallet that signed it.");
          return { status: "review", requestId: request.requestId };
        }
        const txid = JSON.parse(result.transactions[0]).id;
        const recorded = await homeDos.cancellation(selection, link, "proof", { request, result });
        if (settled(recorded.status)) return complete(recorded);
        if (recorded.status !== "pending" || recorded.transactionId !== txid)
          throw Error("DOS could not bind the exact signed cancellation.");
        const rpc = await rpcPool.get("testnet");
        recheck(selection, current);
        let uncertain = false;
        try { await offers.submit({ owner: selection.id, operationId: id, result, rpc }); }
        catch { uncertain = true; }
        const checked = await homeDos.cancellation(selection, link, "status");
        return settled(checked.status) ? complete(checked) : { status: "pending", transactionId: txid, uncertain };
      } finally { inFlight.delete(selection.id); }
    }
  };
}
