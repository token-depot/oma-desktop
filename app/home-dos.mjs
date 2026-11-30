import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { boundedJSON } from "./issue-confirmation.mjs";
import navigation from "./app-navigation.cjs";

const dosId = /^[a-f0-9]{32}$/;
const token = /^[A-Za-z0-9_-]{43}$/;
const id = /^[a-f0-9-]{36}$/;
const pairingCode = /^([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/;
const connectLink = /^oma-issue:\/\/dos-connect\/([a-f0-9]{32})\/([A-Za-z0-9_-]{43})$/;
const buyLink = /^oma-issue:\/\/dos-buy\/([a-f0-9]{32})\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const cancelLink = /^oma-issue:\/\/dos-cancel\/([a-f0-9]{32})\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const record = value => value != null && Object.getPrototypeOf(value) === Object.prototype;
const fields = (value, expected) => record(value) && Object.keys(value).sort().join(",") === expected;

export function isDosConnectLink(value) {
  return typeof value === "string" && connectLink.test(value);
}

export function loadHomeDosTrust(directory) {
  const file = path.join(directory, "trusted-origins.json");
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const uid = process.getuid?.();
  const folder = fs.lstatSync(directory);
  if (!folder.isDirectory() || !stat.isFile() || folder.uid !== uid ||
      stat.uid !== uid || (folder.mode & 0o077) || (stat.mode & 0o077) || stat.size > 2048)
    throw Error("Invalid private Home DOS trust record.");
  const trust = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!fields(trust, "origins,version") || trust.version !== 1)
    throw Error("Invalid Home DOS trust record.");
  return trust.origins;
}

export function isWalletIdentity(wallet) {
  return fields(wallet, "address,kind,network,publicKey,version") &&
    wallet.kind === "oma-public-wallet" && wallet.version === 1 && wallet.network === "testnet" &&
    /^kaspatest:[a-z0-9]{61,75}$/.test(wallet.address) && /^0[23][a-f0-9]{64}$/.test(wallet.publicKey);
}

export function createHomeDos({ origins, store, selectedWallet, confirm, isReady = () => true,
    fetchImpl = globalThis.fetch, now = Date.now }) {
  if (!record(origins) || Object.keys(origins).length < 1 || Object.keys(origins).length > 8)
    throw Error("Provision the trusted DOS origins.");
  const trusted = new Map(Object.entries(origins).map(([key, origin]) => {
    if (!dosId.test(key)) throw Error("Invalid provisioned DOS identity.");
    return [key, navigation.testOrigin(origin)];
  }));
  if (new Set(trusted.values()).size !== trusted.size) throw Error("Each DOS needs its own origin.");
  let pairing = false, browserClient = null, pulsingClient = null, logoutEpoch = 0;
  const revokedBrowserClients = new Set();

  function walletFor(selection) {
    const wallet = selectedWallet(selection);
    if (!isWalletIdentity(wallet)) throw Error("Select a Testnet-10 wallet first.");
    return wallet;
  }
  function key(selection) {
    return createHash("sha256").update("home-dos\n" + selection.network + "\n" + selection.id).digest("hex");
  }
  function binding(value, wallet) {
    if (!fields(value, "accountEmail,accountId,dosId,expires,networkId,origin,wallet") ||
        !id.test(value.accountId) || typeof value.accountEmail !== "string" || value.accountEmail.length > 150 ||
        !/^[^\s@\x00-\x1f\x7f]+@[^\s@\x00-\x1f\x7f]+\.[^\s@\x00-\x1f\x7f]+$/.test(value.accountEmail) ||
        value.networkId !== "testnet-10" || !Number.isSafeInteger(value.expires) ||
        trusted.get(value.dosId) !== value.origin ||
        !fields(value.wallet, "address,publicKey") || value.wallet.address !== wallet.address ||
        value.wallet.publicKey !== wallet.publicKey)
      throw Error("The DOS pairing identity differs from the reviewed wallet.");
    return { ...value };
  }
  function saved(selection, wallet = walletFor(selection)) {
    const row = store.read()[key(selection)];
    if (!row) return null;
    const { client, ...value } = row;
    if (client !== undefined && !token.test(client)) throw Error("Invalid saved home DOS connection.");
    return { ...binding(value, wallet), client };
  }
  const sameAccount = (a, b) => a.dosId === b.dosId && a.accountId === b.accountId && a.accountEmail === b.accountEmail;
  const sameWallet = (a, b) => a.address === b.address && a.publicKey === b.publicKey;
  function write(selection, home) {
    const rows = store.read();
    if (home) rows[key(selection)] = home;
    else delete rows[key(selection)];
    store.write(rows);
  }
  async function request(origin, op, data) {
    const response = await fetchImpl(origin + "/api/dos/pairing/" + op, {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(4000),
      body: JSON.stringify(data)
    });
    if (response.status === 409) return null;
    return boundedJSON(response, 8192);
  }
  async function retry(origin, op, data) {
    try { return await request(origin, op, data); }
    catch { return request(origin, op, data); }
  }
  function publicStatus(home, status) {
    return { dosId: home.dosId, origin: home.origin, account: home.accountEmail, networkId: home.networkId,
      address: home.wallet.address, status };
  }
  const revokeReadiness = home => retry(home.origin, "readiness", { client: home.client, ready: false });

  async function updateBrowserReadiness(selection) {
    const home = selection && isReady(selection) ? saved(selection) : null;
    const next = home?.client && home.expires > now() && !revokedBrowserClients.has(home.client) ? home : null;
    const previous = browserClient;
    browserClient = next;
    let revoke;
    if (previous && previous.client !== next?.client) {
      revokedBrowserClients.add(previous.client);
      revoke = revokeReadiness(previous).catch(() => null);
    }
    if (!next || pulsingClient === next.client) {
      await revoke;
      return;
    }
    pulsingClient = next.client;
    const epoch = logoutEpoch;
    try {
      const reply = await request(next.origin, "readiness", { client: next.client, ready: true });
      if (reply?.state === "reconnect") revokedBrowserClients.add(next.client);
    } finally {
      if (pulsingClient === next.client) pulsingClient = null;
      if (epoch !== logoutEpoch) await revokeReadiness(next).catch(() => null);
      await revoke;
    }
  }

  return {
    updateBrowserReadiness,
    route(selection) {
      return saved(selection)?.origin ?? null;
    },
    offersOrigin(selection) {
      if (trusted.size === 1) return trusted.values().next().value;
      return selection ? saved(selection)?.origin ?? null : null;
    },
    async disconnect() {
      logoutEpoch++;
      const previous = browserClient;
      browserClient = null;
      const rows = store.read();
      const bindings = new Map(previous ? [[previous.client, previous]] : []);
      let changed = false;
      for (const row of Object.values(rows)) {
        if (!record(row) || !Object.hasOwn(row, "client")) continue;
        if (typeof row.client === "string" && token.test(row.client) && row.expires > now() &&
            typeof row.origin === "string" && trusted.get(row.dosId) === row.origin)
          bindings.set(row.client, { origin: row.origin, client: row.client });
        delete row.client;
        changed = true;
      }
      for (const client of bindings.keys()) revokedBrowserClients.add(client);
      if (changed) store.write(rows);
      const remote = await Promise.allSettled([...bindings.values()].map(revokeReadiness));
      return remote.every(reply => reply.status === "fulfilled");
    },
    async takeReview(selection, action = "buy") {
      const wallet = walletFor(selection), home = saved(selection, wallet);
      if (!home?.client || home.expires <= now() || !isReady(selection)) return null;
      const cancelling = action === "cancel";
      const result = await request(home.origin, "review", { client: home.client, ...(cancelling ? { action } : {}) });
      if (!isReady(selection) || !sameWallet(wallet, walletFor(selection)) ||
          saved(selection, wallet)?.client !== home.client) return null;
      const link = (cancelling ? "oma-issue://dos-cancel/" : "oma-issue://dos-buy/") + home.dosId + "/" + result?.id;
      return (cancelling ? cancelLink : buyLink).test(link) ? link : null;
    },
    async takeDK1Review(selection) {
      const wallet = walletFor(selection), home = saved(selection, wallet);
      if (!home?.client || home.expires <= now() || !isReady(selection)) return null;
      const response = await fetchImpl(home.origin + "/api/dos/dk1/desktop-review", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({ client: home.client })
      });
      if (!response.ok || response.status === 204 || !isReady(selection) || !sameWallet(wallet, walletFor(selection)) ||
          saved(selection, wallet)?.client !== home.client) return null;
      const reply = await boundedJSON(response, 384 * 1024);
      return reply?.offer?.mode === "d_stablecoin_open_v1" ? reply.offer : null;
    },
    async cancellation(selection, link, action, proof) {
      const match = typeof link === "string" && cancelLink.exec(link);
      const wallet = walletFor(selection), home = saved(selection, wallet);
      if (!match || !home?.client || match[1] !== home.dosId || home.expires <= now() ||
          !["packet", "status", "proof", "dismiss"].includes(action))
        throw Error("Reconnect the maker wallet to its registered home DOS.");
      const response = await fetchImpl(home.origin + "/api/dos/offers/desktop-cancellation", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(35_000),
        body: JSON.stringify({ client: home.client, action, id: match[2], ...(action === "proof" ? { proof } : {}) })
      });
      if (!response.ok) {
        if (response.status === 401) throw Error("Reconnect the maker wallet to this DOS.");
        if (response.status === 404) throw Error("This cancellation belongs to a different trader or wallet.");
        if (response.status === 409) throw Error("DOS could not verify the exact cancellation. Check My Swaps.");
        throw Error("This DOS cancellation is unavailable.");
      }
      const result = await boundedJSON(response, 512 * 1024);
      if (result?.id !== match[2] || !sameWallet(wallet, walletFor(selection)) || saved(selection, wallet)?.client !== home.client)
        throw Error("The maker wallet or home DOS connection changed.");
      return { ...result, origin: home.origin };
    },
    async prepareHostedBuy(selection, offer) {
      const wallet = walletFor(selection), home = saved(selection, wallet);
      if (!home?.client || home.expires <= now() || !isReady(selection))
        throw Error("Connect the buying wallet to its registered home DOS.");
      const response = await fetchImpl(home.origin + "/api/dos/offers/desktop-prepare-hosted-buy", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ client: home.client, id: offer.offerId, quote: offer.quote })
      });
      if (!response.ok) throw Error("The home DOS could not recheck this exact quoted listing.");
      const result = await boundedJSON(response, 4096);
      const link = "oma-issue://dos-buy/" + home.dosId + "/" + result?.id;
      if (!buyLink.test(link) || result.offerId !== offer.offerId || result.quote !== offer.quote ||
          !isReady(selection) || !sameWallet(wallet, walletFor(selection)) || saved(selection, wallet)?.client !== home.client)
        throw Error("The quote or buying wallet changed.");
      return link;
    },
    async purchase(selection, link, action, proof) {
      const match = typeof link === "string" && buyLink.exec(link);
      const wallet = walletFor(selection);
      const home = saved(selection, wallet);
      if (!match || !home?.client || match[1] !== home.dosId || home.expires <= now() ||
          !["packet", "status", "proof", "cancel"].includes(action))
        throw Error("Reconnect the buying wallet to its registered home DOS.");
      const response = await fetchImpl(home.origin + "/api/dos/offers/desktop-purchase", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
        credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(35_000),
        body: JSON.stringify({ client: home.client, action, id: match[2], ...(action === "proof" ? { proof } : {}) })
      });
      if (!response.ok) {
        if (response.status === 401) throw Error("Reconnect the buying wallet to this DOS.");
        if (response.status === 404) throw Error("This purchase belongs to a different trader or wallet.");
        if (response.status === 409) throw Error("DOS could not verify this purchase. Keep the saved operation and refresh Offers.");
        throw Error("This DOS is unavailable for purchase.");
      }
      const result = await boundedJSON(response, 512 * 1024);
      if ((action === "packet" ? result.purchaseId : result.id) !== match[2] ||
          !sameWallet(wallet, walletFor(selection)) || saved(selection, wallet)?.client !== home.client)
        throw Error("The buying wallet or home DOS connection changed.");
      return { ...result, origin: home.origin };
    },
    async navigate(selection, page) {
      if (!["home", "offers", "settings", "logout"].includes(page))
        throw Error("Unsupported Home DOS page.");
      const wallet = walletFor(selection);
      const home = saved(selection, wallet);
      if (!home?.client || home.expires <= now() || revokedBrowserClients.has(home.client) || !isReady(selection))
        return { homeReconnect: true };
      const active = await retry(home.origin, "status", { client: home.client });
      if (!active || !sameAccount(home, binding(active, wallet)))
        return { homeReconnect: true };
      const result = await request(home.origin, "navigate", { client: home.client, page });
      if (result?.queued !== true || !isReady(selection) || !sameWallet(wallet, walletFor(selection)))
        return { homeReconnect: true };
      const browserAppId = ["com.apple.Safari", "com.google.Chrome"].includes(result.browserAppId) ? result.browserAppId : null;
      return { homeQueued: true, ...(browserAppId ? { browserAppId } : {}) };
    },
    async publish(selection, offerBlob, offerId) {
      const wallet = walletFor(selection);
      if (typeof offerBlob !== "string" || Buffer.byteLength(offerBlob) > 384 * 1024 ||
          !/^[0-9a-f]{24}$/.test(offerId)) throw Error("Invalid saved DOS offer.");
      const home = saved(selection, wallet);
      if (!home?.client || home.expires <= now())
        throw Error("Reconnect this wallet to its registered home DOS before Publish.");
      const active = await retry(home.origin, "status", { client: home.client });
      if (!active || !sameAccount(home, binding(active, wallet)))
        throw Error("The registered home DOS session is no longer connected.");
      if (!sameWallet(wallet, walletFor(selection)) || !isReady(selection))
        throw Error("Unlock the selected wallet before Publish.");
      let response;
      try {
        response = await fetchImpl(home.origin + "/api/dos/offers/publish", {
          method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(25_000),
          body: JSON.stringify({ client: home.client, offerBlob })
        });
      } catch { throw Error("DOS Publish result is unknown. Retry this same saved offer."); }
      if (!response.ok) throw Error(response.status === 409 ?
        "DOS could not verify the live offer yet. Retry the same saved offer." :
        "DOS Publish was not confirmed. Keep the saved offer and reconnect if needed.");
      const receipt = await boundedJSON(response, 8192);
      if (receipt?.offerId !== offerId || !Number.isFinite(Date.parse(receipt.publishedAt)) ||
          !sameWallet(wallet, walletFor(selection)))
        throw Error("DOS Publish receipt is unresolved. Retry the same saved offer.");
      return { offerId, publishedAt: receipt.publishedAt };
    },
    async status(selection) {
      const wallet = walletFor(selection);
      const home = saved(selection, wallet);
      if (!home) return { status: "unpaired" };
      let state = "signed-out";
      if (home.client && home.expires > now()) {
        try {
          const reply = await retry(home.origin, "status", { client: home.client });
          if (reply) {
            const updated = binding(reply, wallet);
            if (!sameAccount(home, updated) || updated.expires !== home.expires) throw Error("The DOS session changed.");
            const readiness = await request(home.origin, "readiness", { client: home.client });
            state = isReady(selection) && !revokedBrowserClients.has(home.client) &&
              (readiness?.state === "ready" || readiness?.state === "manual") ? "connected" : "reconnect";
          }
        } catch { state = "unavailable"; }
      }
      if (!sameWallet(wallet, walletFor(selection))) throw Error("The selected wallet changed.");
      if (!pairing && state === "signed-out" && home.client && saved(selection, wallet)?.client === home.client) {
        const { client, ...remembered } = home;
        write(selection, remembered);
      }
      return publicStatus(home, state);
    },
    async pair(selection, value) {
      const browser = isDosConnectLink(value);
      const parsed = typeof value === "string" && (browser ? connectLink : pairingCode).exec(value.trim());
      if (!parsed || !trusted.has(parsed[1])) throw Error("This request is not from a provisioned DOS.");
      if (pairing) throw Error("A DOS pairing is already in progress.");
      const [, expectedId, code] = parsed;
      const origin = trusted.get(expectedId);
      const wallet = walletFor(selection);
      if (!isReady(selection)) throw Error("Unlock the selected Testnet-10 wallet, then open the connection again.");
      const prior = saved(selection, wallet);
      const client = randomBytes(32).toString("base64url");
      const body = { code, client, wallet };
      const epoch = logoutEpoch;
      const recheck = () => {
        if (epoch !== logoutEpoch) throw Error("The wallet was logged out during DOS pairing.");
        if (!sameWallet(wallet, walletFor(selection))) throw Error("The selected wallet changed.");
        if (!isReady(selection)) throw Error("The selected wallet was locked.");
      };
      const resolve = op => retry(origin, op, body);
      pairing = true;
      let committed = false, persisted = false;
      try {
        const pending = binding(await resolve("claim"), wallet);
        if (pending.dosId !== expectedId || pending.origin !== origin || pending.expires <= now() ||
            pending.expires > now() + 2 * 60_000) throw Error("The request has expired or belongs to another DOS.");
        recheck();
        const transferring = prior && !sameAccount(prior, pending);
        const accepted = await confirm({
          title: "Home DOS pairing", message: transferring ? "Change the home DOS for this wallet?" : "Connect this wallet to your home DOS?",
          detail: [origin, "Account " + pending.accountEmail, "Network Testnet-10", wallet.address,
            ...(transferring ? ["Current home " + prior.origin + " · " + prior.accountEmail] : [])].join("\n"),
          deadline: pending.expires
        });
        if (!accepted) return { status: "cancelled" };
        recheck();
        if (pending.expires <= now()) throw Error("The DOS pairing request has expired.");
        const home = binding(await resolve("complete"), wallet);
        if (!sameAccount(home, pending) || home.origin !== origin || home.expires <= now() ||
            home.expires > now() + 12 * 60 * 60_000) throw Error("The approved DOS session changed.");
        recheck();
        write(selection, { ...home, client });
        persisted = true;
        if (browser) {
          const receipt = await resolve("ack");
          if (receipt?.acknowledged !== true) throw Error("The DOS did not confirm the approved connection.");
          recheck();
        }
        committed = true;
        if (browser) void updateBrowserReadiness(selection).catch(() => {});
        return publicStatus(home, "connected");
      } finally {
        try {
          if (!committed) {
            try { await request(origin, "cancel", body); } catch {}
            if (persisted) {
              if (prior && epoch !== logoutEpoch) delete prior.client;
              write(selection, prior);
            }
          }
        } finally { pairing = false; }
      }
    }
  };
}
