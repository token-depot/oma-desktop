// Final KCC20 v1 relay floor, pinned to rusty-kaspa a41a333 (2.0.1).
// Keep SDK storage mass intact. Price the exact signed shape in the existing fee loop.
export function kcc20RelayFeeFloor(tx) {
  const safe = JSON.parse(tx.serializeToSafeJSON());
  if (safe.version !== 1) throw new Error("kcc20_burn_relay_fee_version_invalid");
  const bytes = (hex) => {
    if (typeof hex !== "string" || !/^(?:[0-9a-f]{2})*$/i.test(hex)) throw new Error("kcc20_burn_relay_fee_hex_invalid");
    return BigInt(hex.length / 2);
  };
  let size = 94n + bytes(safe.payload), budget = 0n, scriptMass = 0n;
  for (const input of safe.inputs) {
    if (!Number.isInteger(input.computeBudget) || input.computeBudget < 0 || input.computeBudget > 65535) throw new Error("kcc20_burn_relay_fee_budget_invalid");
    size += 54n + bytes(input.signatureScript);
    budget += BigInt(input.computeBudget);
  }
  for (const output of safe.outputs) {
    // Safe JSON includes the two-byte script version in scriptPublicKey.
    const scriptWithVersion = bytes(output.scriptPublicKey);
    if (scriptWithVersion < 2n) throw new Error("kcc20_burn_relay_fee_script_invalid");
    size += 18n + scriptWithVersion - 2n + (output.covenant ? 34n : 0n);
    scriptMass += scriptWithVersion * 10n;
  }
  const computeMass = size + scriptMass + budget * 100n;
  const transientMass = size * 4n;
  // Raw-post TESTNET_PARAMS: 500,000 compute / 1,000,000 transient.
  const normalizedTransientMass = transientMass / 2n;
  const feeSompi = (computeMass > normalizedTransientMass ? computeMass : normalizedTransientMass) * 100n;
  return { size, computeMass, transientMass, normalizedTransientMass, feeSompi };
}
