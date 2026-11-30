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
function normalSendCandidateKey(items, outpointKey = normalSendOutpointKeyFromReference) {
    return items.map((item) => outpointKey(item.entry)).sort().join("|");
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
export { normalSendBuildCandidateSets, NORMAL_SEND_SELECTION_MAX_CANDIDATE_ATTEMPTS };
