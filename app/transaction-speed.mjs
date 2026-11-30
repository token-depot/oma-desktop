import { kcc20BurnRelayFeeFloor } from './kcc20-burn-request.mjs';

function feeBucket(bucket) {
  const rate = bucket?.feerate;
  const seconds = bucket?.estimatedSeconds;
  if (!Number.isFinite(rate) || rate <= 0 || rate > 999_999_999 ||
      !Number.isFinite(seconds) || seconds < 0) return null;
  return { rate, seconds };
}

async function estimateFees(rpc) {
  let timer;
  try {
    const { estimate } = await Promise.race([
      rpc.getFeeEstimate(),
      new Promise(resolve => { timer = setTimeout(() => resolve({}), 3000); }),
    ]);
    return estimate;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function estimatedSeconds(k, review, buckets) {
  const tx = k.Transaction.deserializeFromSafeJSON(JSON.stringify(review.transaction));
  try {
    const { computeMass, normalizedTransientMass } = kcc20BurnRelayFeeFloor(tx);
    const mass = [computeMass, normalizedTransientMass, BigInt(tx.storageMass)]
      .reduce((highest, value) => value > highest ? value : highest, 0n);
    if (mass === 0n) return null;
    const rate = Number(review.feeSompi) / Number(mass);
    const suitable = buckets.filter(bucket => bucket.rate <= rate);
    return suitable.length ? Math.min(...suitable.map(bucket => bucket.seconds)) : null;
  } finally {
    tx.free();
  }
}

/** Present two fully built unsigned transactions before reserving or signing either. */
export async function chooseTransactionSpeed({
  k, rpc, standard, buildPriority, chooseFee, now = Date.now, requirePriorityOption = false,
}) {
  const unavailable = () => {
    if (requirePriorityOption) throw Error('A faster priority option is unavailable. Clear Compare priority fee to send at the standard fee.');
    return standard;
  };
  if (!chooseFee) return unavailable();
  const estimate = await estimateFees(rpc);
  const priorityBucket = feeBucket(estimate?.priorityBucket);
  if (!priorityBucket) return unavailable();
  const buckets = [priorityBucket, ...(Array.isArray(estimate.normalBuckets) ? estimate.normalBuckets : []).map(feeBucket),
    ...(Array.isArray(estimate.lowBuckets) ? estimate.lowBuckets : []).map(feeBucket)].filter(Boolean);
  let priority;
  try {
    priority = await buildPriority(String(Math.ceil(priorityBucket.rate)));
  } catch {
    return unavailable();
  }
  const extra = BigInt(priority.review.feeSompi) - BigInt(standard.review.feeSompi);
  if (extra <= 0n) return unavailable();
  const standardSeconds = estimatedSeconds(k, standard.review, buckets);
  const prioritySeconds = estimatedSeconds(k, priority.review, buckets);
  if (prioritySeconds === null || standardSeconds !== null && standardSeconds <= prioritySeconds)
    return unavailable();
  const deadline = Math.min(standard.request.expiresAt, priority.request.expiresAt);
  if (deadline <= now()) throw Error('The review expired. Prepare a fresh transaction.');
  if (prioritySeconds * 1000 >= deadline - now()) return unavailable();
  const choice = await chooseFee({
    stage: standard.request.stage, deadline, extraSompi: String(extra),
    standard: { feeSompi: standard.review.feeSompi, estimatedSeconds: standardSeconds },
    priority: { feeSompi: priority.review.feeSompi, estimatedSeconds: prioritySeconds },
  }, standard.request);
  if (choice === 'standard') return standard;
  if (choice === 'priority') return priority;
  throw Error('Fee selection cancelled.');
}
