// The public resolver pool in Rusty Kaspa v2.0.1. Keep each batch independent of a stalled HTTPS request.
const mainnetResolvers = [
  ["troy.kaspa.stream", "alex.kaspa.red", "mark.kaspa.green", "luke.kaspa.blue"],
  ["eric.kaspa.stream", "john.kaspa.red", "jake.kaspa.green", "jack.kaspa.blue"],
  ["maxim.kaspa.stream", "mike.kaspa.red", "adam.kaspa.green", "noah.kaspa.blue"],
  ["sean.kaspa.stream", "paul.kaspa.red", "liam.kaspa.green", "ryan.kaspa.blue"],
];
const mainnetWrpc = /^wss:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.kaspa\.(?:stream|red|green|blue)\/kaspa\/mainnet\/wrpc\/borsh$/;

async function fetchResolvedWrpc(resolver, signal) {
  const response = await fetch(`https://${resolver}/v2/kaspa/mainnet/tls/wrpc/borsh`, {
    redirect: "error", signal, headers: { Accept: "application/json" },
  });
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error("The Mainnet resolver is unavailable.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) throw new Error("The resolver descriptor exceeds its size limit.");
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const descriptor = JSON.parse(json + decoder.decode());
  if (typeof descriptor?.uid !== "string" || !descriptor.uid ||
      typeof descriptor.url !== "string" || !mainnetWrpc.test(descriptor.url))
    throw new Error("The Mainnet resolver returned an invalid node descriptor.");
  return descriptor.url;
}

export async function resolveMainnetWrpc(signal) {
  for (const resolvers of mainnetResolvers) {
    signal.throwIfAborted();
    const batch = new AbortController();
    const deadline = setTimeout(() => batch.abort(), 1200);
    const requestSignal = AbortSignal.any([signal, batch.signal]);
    try {
      const url = await Promise.any(resolvers.map(resolver => fetchResolvedWrpc(resolver, requestSignal)));
      signal.throwIfAborted();
      return url;
    } catch {
      signal.throwIfAborted();
    } finally {
      clearTimeout(deadline);
      batch.abort();
    }
  }
  throw new Error("The public Mainnet resolvers did not return an eligible node.");
}

