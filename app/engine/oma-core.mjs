import { createTransactions, RpcClient as ToccataRpcClient } from './sdk/kaspa.js';
const TN10_COVENANT_RPC_URL = "ws://tn10.token-depot.co:17210";
const NORMAL_SEND_SELECTION_FEE_BUFFER_SOMPI = 5000000n;
const NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS = 8;
const NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS = 40;
function normalSendPrintable(value) {
    if (value === null || value === undefined)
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
    }
    catch {
        return String(value);
    }
}
function normalSendReferenceEntry(reference) {
    return reference && typeof reference === "object" && reference.entry ? reference.entry : null;
}
function normalSendCovenantIdFromReference(reference) {
    const entry = normalSendReferenceEntry(reference);
    const canonical = entry ? entry.covenantId : undefined;
    return canonical === null || canonical === undefined ? null : normalSendPrintable(canonical);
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
    const index = rawIndex === null || rawIndex === undefined ? null : Number(rawIndex);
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
function normalSendEntriesFromResponse(response) {
    if (Array.isArray(response))
        return response;
    if (response && Array.isArray(response.entries))
        return response.entries;
    if (response && Array.isArray(response.utxos))
        return response.utxos;
    if (response && Array.isArray(response.result))
        return response.result;
    return [];
}
function normalSendEntryAmount(entry) {
    try {
        if (!entry || entry.amount === null || entry.amount === undefined)
            return 0n;
        if (typeof entry.amount === "bigint")
            return entry.amount;
        return BigInt(String(entry.amount));
    }
    catch {
        return 0n;
    }
}
function normalSendCandidateError(err) {
    const raw = String(err && err.message ? err.message : err);
    return raw.length > 180 ? `${raw.slice(0, 180)}...` : raw;
}
function normalSendCandidateKey(items, outpointKey = normalSendOutpointKeyFromReference) {
    return items.map((item) => outpointKey(item.entry)).sort().join("|");
}
function normalSendSelectedOutpoints(entries) {
    return entries.map((entry) => normalSendOutpointKeyFromReference(entry)).filter((key) => !!key).sort();
}
function normalSendBuildCandidateSets(entries, amountSompi, useMax, feeBufferSompi = NORMAL_SEND_SELECTION_FEE_BUFFER_SOMPI) {
    // Equal-value mining outputs are compared repeatedly. Read their SDK
    // outpoints once per input snapshot and keep the existing ordering.
    const outpointKeys = new Map();
    const outpointKey = (entry) => {
        let key = outpointKeys.get(entry);
        if (key === undefined) {
            key = normalSendOutpointKeyFromReference(entry);
            outpointKeys.set(entry, key);
        }
        return key;
    };
    const candidateKey = (items) => normalSendCandidateKey(items, outpointKey);
    const rows = (Array.isArray(entries) ? entries : [])
        .map((entry) => ({ entry, amount: normalSendEntryAmount(entry) }))
        .filter((row) => row.amount > 0n)
        .sort((a, b) => {
        if (a.amount !== b.amount)
            return a.amount < b.amount ? -1 : 1;
        const ak = outpointKey(a.entry);
        const bk = outpointKey(b.entry);
        return ak < bk ? -1 : ak > bk ? 1 : 0;
    });
    if (!rows.length)
        return [];
    if (useMax)
        return [rows];
    const targetSompi = amountSompi + feeBufferSompi;
    const candidateSets = [];
    const seen = new Set();
    const pushCandidate = (items) => {
        if (!items.length || items.length > NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS)
            return;
        const total = items.reduce((acc, item) => acc + item.amount, 0n);
        if (total < targetSompi)
            return;
        const key = candidateKey(items);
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
        const ak = candidateKey(a);
        const bk = candidateKey(b);
        return ak < bk ? -1 : ak > bk ? 1 : 0;
    });
    const preferred = candidateSets[0];
    // Keep the original first choice, then cover larger and combined funding
    // before callers apply the existing bounded attempt limit.
    const largestAccum = [];
    for (const row of rows.slice().reverse()) {
        if (largestAccum.length >= NORMAL_SEND_SELECTION_MAX_CANDIDATE_INPUTS)
            break;
        largestAccum.push(row);
        pushCandidate(largestAccum);
    }
    const coverage = new Map();
    for (const items of candidateSets) {
        const total = items.reduce((sum, item) => sum + item.amount, 0n);
        const key = candidateKey(items), previous = coverage.get(items.length);
        if (!previous || total > previous.total || (total === previous.total && key < previous.key))
            coverage.set(items.length, { items, total, key });
    }
    const prioritized = [
        ...(preferred ? [preferred] : []),
        ...Array.from(coverage.entries()).sort(([a], [b]) => a - b).map(([, value]) => value.items),
        ...candidateSets
    ];
    const emitted = new Set();
    return prioritized.filter(items => {
        const key = candidateKey(items);
        if (emitted.has(key))
            return false;
        emitted.add(key);
        return true;
    });
}
async function normalSendSelectBuildableEntries(args) {
    const candidateSets = normalSendBuildCandidateSets(args.entries, args.amountSompi, args.useMax);
    const attempts = candidateSets.slice(0, NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS);
    const createErrors = [];
    let candidatesTested = 0;
    for (const candidate of attempts) {
        candidatesTested += 1;
        const entries = candidate.map((item) => item.entry);
        const selectedTotalSompi = candidate.reduce((acc, item) => acc + item.amount, 0n);
        try {
            const created = await createTransactions({
                outputs: args.outputs,
                changeAddress: args.changeAddress,
                feeRate: args.feeRate,
                priorityFee: args.priorityFee,
                entries,
                networkId: args.networkId
            });
            const txs = created && Array.isArray(created.transactions) ? created.transactions : [];
            if (!txs.length) {
                createErrors.push(`candidate_${candidatesTested}:candidate_unexpected_empty_batch`);
                continue;
            }
            return {
                ok: true,
                entries,
                created,
                selection: {
                    selection_kind: "oma_normal_send_build_probe_selection_v1",
                    spendable_entries: args.entries.length,
                    candidate_sets: candidateSets.length,
                    candidates_tested: candidatesTested,
                    selected_entries: entries.length,
                    selected_total_sompi: selectedTotalSompi.toString(),
                    selected_outpoints: normalSendSelectedOutpoints(entries),
                    use_max: args.useMax,
                    fee_buffer_sompi: NORMAL_SEND_SELECTION_FEE_BUFFER_SOMPI.toString(),
                    create_errors: createErrors.slice(-8),
                    signing_enabled: false,
                    broadcasting_enabled: false,
                    minting_enabled: false
                }
            };
        }
        catch (err) {
            createErrors.push(`candidate_${candidatesTested}:${normalSendCandidateError(err)}`);
        }
    }
    return {
        ok: false,
        selection: {
            selection_kind: "oma_normal_send_build_probe_selection_v1",
            spendable_entries: args.entries.length,
            candidate_sets: candidateSets.length,
            candidates_tested: candidatesTested,
            selected_entries: 0,
            selected_total_sompi: "0",
            selected_outpoints: [],
            use_max: args.useMax,
            fee_buffer_sompi: NORMAL_SEND_SELECTION_FEE_BUFFER_SOMPI.toString(),
            create_errors: createErrors.slice(-8),
            signing_enabled: false,
            broadcasting_enabled: false,
            minting_enabled: false
        }
    };
}
async function applyNormalSendCovenantExclusion(args) {
    const totalEntries = Array.isArray(args.entries) ? args.entries.length : 0;
    const covenantOutpoints = new Set();
    for (const entry of args.entries) {
        const covenantId = normalSendCovenantIdFromReference(entry);
        const key = covenantId ? normalSendOutpointKeyFromReference(entry) : "";
        if (key)
            covenantOutpoints.add(key);
    }
    if (args.networkId === "testnet-10") {
        let rpc = null;
        try {
            rpc = new ToccataRpcClient({ url: TN10_COVENANT_RPC_URL, networkId: args.networkId });
            await rpc.connect();
            const response = await rpc.getUtxosByAddresses({ addresses: [args.address] });
            const toccataEntries = normalSendEntriesFromResponse(response);
            for (const entry of toccataEntries) {
                const covenantId = normalSendCovenantIdFromReference(entry);
                const key = covenantId ? normalSendOutpointKeyFromReference(entry) : "";
                if (key)
                    covenantOutpoints.add(key);
            }
        }
        finally {
            if (rpc) {
                try {
                    await rpc.disconnect();
                }
                catch { }
            }
        }
    }
    const spendableEntries = args.entries.filter((entry) => {
        const key = normalSendOutpointKeyFromReference(entry);
        return !key || !covenantOutpoints.has(key);
    });
    const excludedOutpoints = Array.from(covenantOutpoints).sort();
    return {
        entries: spendableEntries,
        exclusion: {
            inspection_kind: "oma_normal_send_covenant_exclusion_v1",
            networkId: args.networkId,
            address: args.address,
            total_entries: totalEntries,
            spendable_entries: spendableEntries.length,
            excluded_entries: totalEntries - spendableEntries.length,
            excluded_outpoints: excludedOutpoints,
            inspection_path: "reference.entry.covenantId",
            signing_enabled: false,
            broadcasting_enabled: false,
            minting_enabled: false
        }
    };
}
async function applyKrc20CommitMempoolSpendExclusion(args) {
    const response = await args.rpc.getMempoolEntriesByAddresses({
        addresses: [args.address],
        includeOrphanPool: false,
        filterTransactionPool: false
    });
    const mempoolEntries = response && Array.isArray(response.entries) ? response.entries : [];
    const spentOutpoints = new Set();
    for (const mempoolEntry of mempoolEntries) {
        const inputs = mempoolEntry &&
            mempoolEntry.transaction &&
            Array.isArray(mempoolEntry.transaction.inputs)
            ? mempoolEntry.transaction.inputs
            : [];
        for (const input of inputs) {
            const key = normalSendOutpointKeyFromValue(input && input.previousOutpoint);
            if (key)
                spentOutpoints.add(key);
        }
    }
    const candidateEntries = Array.isArray(args.entries) ? args.entries : [];
    const entries = candidateEntries.filter((entry) => {
        const key = normalSendOutpointKeyFromReference(entry);
        return !key || !spentOutpoints.has(key);
    });
    const excludedOutpoints = candidateEntries
        .map((entry) => normalSendOutpointKeyFromReference(entry))
        .filter((key) => !!key && spentOutpoints.has(key))
        .sort();
    return {
        entries,
        exclusion: {
            inspection_kind: "oma_krc20_commit_mempool_spend_exclusion_v1",
            address: args.address,
            candidate_entries: candidateEntries.length,
            mempool_entries: mempoolEntries.length,
            excluded_entries: candidateEntries.length - entries.length,
            excluded_outpoints: excludedOutpoints,
            spendable_entries: entries.length,
            signing_enabled: false,
            broadcasting_enabled: false,
            minting_enabled: false
        }
    };
}
function normalizeWalletWhitelistAddress(raw) {
    return String(raw || "").trim().toLowerCase();
}
function walletWhitelistGateForSend(params) {
    const whitelist = params.active &&
        params.active.whitelist &&
        params.active.whitelist.by_network
        ? params.active.whitelist.by_network
        : null;
    const bucketEntries = params.active && params.active.network === "mainnet"
        ? whitelist && whitelist.mainnet && Array.isArray(whitelist.mainnet.entries)
            ? whitelist.mainnet.entries
            : []
        : whitelist && whitelist.testnet && Array.isArray(whitelist.testnet.entries)
            ? whitelist.testnet.entries
            : [];
    const nowMs = typeof params.nowMs === "number" && Number.isFinite(params.nowMs)
        ? params.nowMs
        : Date.now();
    const maturityMs = 24 * 60 * 60 * 1000;
    const normalizedTo = normalizeWalletWhitelistAddress(params.to);
    const currentRows = bucketEntries
        .filter((row) => row && normalizeWalletWhitelistAddress(row.address))
        .filter((row) => {
        const removedAt = String(row.removed_at || "").trim();
        if (!removedAt)
            return true;
        const removedMs = Date.parse(removedAt);
        if (!Number.isFinite(removedMs))
            return true;
        return nowMs - removedMs < maturityMs;
    });
    if (currentRows.length < 1) {
        return { ok: true };
    }
    const allowedRows = currentRows.filter((row) => {
        const addedAt = String(row.added_at || "").trim();
        const addedMs = Date.parse(addedAt);
        if (!Number.isFinite(addedMs))
            return false;
        return nowMs - addedMs >= maturityMs;
    });
    if (allowedRows.some((row) => normalizeWalletWhitelistAddress(row.address) === normalizedTo)) {
        return { ok: true };
    }
    if (allowedRows.length < 1) {
        return {
            ok: false,
            reason: "wallet_whitelist_pending_maturity",
            error: "Whitelist is active, but no listed address has matured for 24 hours yet."
        };
    }
    return {
        ok: false,
        reason: "wallet_whitelist_destination_not_allowed",
        error: "Destination is not allowed by the active wallet whitelist."
    };
}
function getWalletWhitelistState(wallet) {
    const src = wallet && wallet.whitelist ? wallet.whitelist : null;
    const maturityMs = 24 * 60 * 60 * 1000;
    const nowMs = Date.now();
    function normalizeEntries(input) {
        if (!Array.isArray(input))
            return [];
        return input
            .filter((row) => row && typeof row.address === "string" && String(row.address).trim())
            .map((row) => ({
            address: String(row.address).trim(),
            added_at: typeof row.added_at === "string" ? String(row.added_at) : "",
            removed_at: typeof row.removed_at === "string" ? String(row.removed_at) : null
        }))
            .filter((row) => {
            const removedAt = String(row.removed_at || "").trim();
            if (!removedAt)
                return true;
            const removedMs = Date.parse(removedAt);
            if (!Number.isFinite(removedMs))
                return true;
            return nowMs - removedMs < maturityMs;
        });
    }
    const mainnetEntries = src &&
        src.by_network &&
        src.by_network.mainnet
        ? normalizeEntries(src.by_network.mainnet.entries)
        : [];
    const testnetEntries = src &&
        src.by_network &&
        src.by_network.testnet
        ? normalizeEntries(src.by_network.testnet.entries)
        : [];
    return {
        by_network: {
            mainnet: { entries: mainnetEntries },
            testnet: { entries: testnetEntries }
        }
    };
}
export { normalSendPrintable, normalSendReferenceEntry, normalSendCovenantIdFromReference, normalSendOutpointKeyFromValue, normalSendOutpointKeyFromReference, normalSendEntriesFromResponse, normalSendEntryAmount, normalSendCandidateError, normalSendCandidateKey, normalSendSelectedOutpoints, normalSendBuildCandidateSets, normalSendSelectBuildableEntries, applyNormalSendCovenantExclusion, applyKrc20CommitMempoolSpendExclusion, normalizeWalletWhitelistAddress, walletWhitelistGateForSend, getWalletWhitelistState };
