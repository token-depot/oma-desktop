import { createHash } from "node:crypto";
import { boundedJSON } from "./issue-confirmation.mjs";

const origin = "https://token-depot.com";
const route = "/api/desktop-connect/native/";
const token = /^[A-Za-z0-9_-]{43}$/;
const validOriginLink = /^oma-issue:\/\/site-connect\/([A-Za-z0-9_-]{43})$/;
const offerId = /^testnet-10:oma-krc20-open-offer-v1:[a-f0-9]{64}:0$/;
const mainnetOfferId = /^mainnet:(?:oma-krc20-open-offer-v1|final_kcc20_open_v1):[a-f0-9]{64}:0$/;

export function createHostedBuyConnection({ selected, confirm, connectAppPair, deliver, report,
  resolvePairedBrowser = async () => null, activateBrowser = async () => false, fetchImpl = globalThis.fetch, now = Date.now }) {
  let binding = null, revision = 0, working = false, reportedError = '';
  let pendingConnection = null;
  function reportState(message) {
    if (message === reportedError) return;
    reportedError = message;
    report(message);
  }
  const sameWallet = (a, b) => a && b && a.id === b.id && a.network === b.network;
  async function post(action, credential, body = null) {
    const response = await fetchImpl(origin + route + action, {
      method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
      headers: { Authorization: "Bearer " + credential, "X-Desktop-Origin": origin, Accept: "application/json",
        ...(action === "claim" && body?.identity?.network === "mainnet" ? { "X-OMA-Mainnet-Open": "1" } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) throw Error("The website connection expired.");
    return response.status === 204 ? null : boundedJSON(response, action === 'take-buy' ? 384 * 1024 : 4096);
  }
  function disconnect() {
    ++revision;
    pendingConnection = null;
    reportState('');
    const current = binding;
    binding = null;
    return current ? post("disconnect", current.bearer).then(() => true, () => false) : Promise.resolve(true);
  }
  function walletChanged() {
    const wallet = selected();
    if (binding && !sameWallet(binding.wallet, wallet)) disconnect();
    const pending = pendingConnection;
    if (!pending) return;
    if (!sameWallet(pending.wallet, wallet) || now() >= pending.until) {
      pendingConnection = null;
      reportState("When you’re ready, select your wallet in OMA and click Connect Active Wallet again in Token Depot.");
    } else if (wallet.unlocked) {
      pendingConnection = null;
      void connect(pending.link).catch(error => reportState(error.message));
    }
  }
  async function connect(link) {
    const match = validOriginLink.exec(link);
    const wallet = selected();
    if (!match || wallet?.identity?.kind !== "oma-public-wallet" ||
        wallet.identity?.version !== 1 || !["mainnet", "testnet"].includes(wallet.network) ||
        wallet.identity.network !== wallet.network)
      throw Error("When you’re ready, select your wallet in OMA and click Connect Active Wallet again in Token Depot.");
    if (!wallet.unlocked) {
      // The website connection ticket lasts at most 90 seconds.
      pendingConnection = { link, wallet, until: now() + 90_000 };
      reportState("Choose the wallet you want to use. Click Unlock Wallet in OMA when you’re ready to connect.");
      return false;
    }
    pendingConnection = null;
    reportState('');
    const expected = ++revision;
    const testnet = wallet.network === "testnet";
    const networkLabel = testnet ? "Testnet-10" : "Mainnet";
    const appScope = "Offers and Token Depot apps";
    const allowed = await confirm({
      title: "Connect to Token Depot", message: `Connect the unlocked ${networkLabel} wallet?`,
      detail: "Website: " + origin + ". Wallet: " + wallet.identity.address +
        `. This approves the same browser tab for ${appScope}. Each financial signing phase still needs its own review and approval in Desktop Wallet.`,
    });
    const active = selected();
    if (!allowed || revision !== expected || !sameWallet(wallet, active) || !active.unlocked) return false;
    const opened = await post("claim", match[1], { identity: wallet.identity });
    if (!token.test(opened?.bearer ?? "") || !Number.isSafeInteger(opened?.expiresAt) || opened.expiresAt <= now())
      throw Error("The Token Depot approval link expired.");
    if (opened?.appPairReady !== true &&
        !/^oma-issue:\/\/pair\/[A-Za-z0-9_-]{43}$/.test(opened?.appPairUrl ?? "")) {
      void post("disconnect", opened.bearer).catch(() => {});
      throw Error("The Token Depot app connection could not be established.");
    }
    if (revision !== expected || !sameWallet(wallet, selected())) {
      void post("disconnect", opened.bearer).catch(() => {});
      return false;
    }
    if (binding) void post("disconnect", binding.bearer).catch(() => {});
    const current = { wallet, bearer: opened.bearer, expiresAt: opened.expiresAt };
    binding = current;
    let appPair;
    try { if (opened.appPairReady !== true) appPair = await connectAppPair(opened.appPairUrl, wallet.identity); }
    catch (error) { if (binding === current) disconnect(); throw error; }
    const connectionIsCurrent = () => {
      const active = selected();
      return revision === expected && binding === current && sameWallet(wallet, active) &&
        active.unlocked && current.expiresAt > now();
    };
    if (!connectionIsCurrent()) return false;
    reportState('');
    try {
      const browser = opened.appPairReady === true
        ? await resolvePairedBrowser(wallet.identity)
        : appPair?.browserAppId;
      if (["com.apple.Safari", "com.google.Chrome"].includes(browser) && connectionIsCurrent())
        await activateBrowser(browser);
    } catch {
      // Raising a browser window is optional after the connection succeeds.
    }
    return true;
  }
  async function poll() {
    walletChanged();
    const current = binding;
    if (!current || working) return;
    if (current.expiresAt <= now()) { disconnect(); reportState('The website connection expired.'); return; }
    working = true;
    try {
      const wallet = selected();
      const renewed = await post("heartbeat", current.bearer,
        { readiness: wallet?.unlocked ? "ready" : "locked" });
      if (binding !== current) return;
      if (!Number.isSafeInteger(renewed?.expiresAt) || renewed.expiresAt <= now()) throw Error("The website connection expired.");
      current.expiresAt = renewed.expiresAt;
      if (!wallet?.unlocked) { reportState(''); return; }
      const next = (await post("take-buy", current.bearer))?.offer;
      if (binding !== current || !sameWallet(current.wallet, selected()) || !selected()?.unlocked) return;
      if (!next) { reportState(''); return; }
      const { offerId: id, asset, amount, askSompi, expiresAt, maker, quote, validUntil } = next;
      const serialized = JSON.stringify({ offerId: id, asset, amount, askSompi, expiresAt, maker });
      const matchedNetwork = next.network === undefined ? wallet.network === "testnet" :
        next.network === "mainnet" && wallet.network === "mainnet";
      const validId = next.network === "mainnet" ? mainnetOfferId.test(id ?? '') &&
        (next.finalKcc20 ? id.startsWith("mainnet:final_kcc20_open_v1:") : id.startsWith("mainnet:oma-krc20-open-offer-v1:"))
        : next.dk1
        ? /^[a-f0-9]{24}$/.test(id ?? '') && next.dk1.offer?.offerId === id &&
          Number.isSafeInteger(next.dk1.publishedAt) && /^[a-f0-9]{64}$/.test(asset?.familyId ?? '')
        : offerId.test(id ?? '');
      if (!matchedNetwork || !validId || !Number.isSafeInteger(validUntil) || validUntil <= now() ||
          quote !== createHash("sha256").update(serialized).digest("hex")) throw Error("The quoted offer changed.");
      await deliver(current.wallet, next);
      reportState('');
    } catch (error) {
      if (binding === current) reportState(error.message);
    } finally { working = false; }
  }
  return { connect, poll, walletChanged, disconnect };
}
