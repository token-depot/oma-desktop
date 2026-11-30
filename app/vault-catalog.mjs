import {
  carrier, decodeHolderColumns, exact, familyParameters, hashPattern, hex, lockingScript, makeHolder,
  number, positiveInt, precisionCommitment, program, expansionFamilyVersion, isKrakenDemoFamily, redeemFamilyVersion, require, spendEntry, supportsCombinedRedemption,
} from './d-stablecoins-program.mjs';
import { deriveGenesis } from './d-stablecoins-request.mjs';

const key = (id, index) => id + ':' + index;

/** Follow the exact reviewed artifact from explicitly accepted pilot family births. */
export function rebuildDStablecoinCatalog(k, families, blocks, verifyTransactionId) {
  const registry = new Map(), registeredIds = new Set(), observed = new Set(), transactions = new Set();
  const live = new Map(), accepted = new Set(), blockIds = new Set();
  for (const family of families) {
    const versioned = Object.hasOwn(family, 'decimals');
    const fallback = Object.hasOwn(family, 'familyVersion');
    const priced = family.familyVersion === 5 || family.familyVersion === redeemFamilyVersion || isKrakenDemoFamily(family.familyVersion);
    exact(family, ['transactionId', 'familyId', 'maxSupplyRaw', ...(versioned ? ['decimals'] : []),
      ...(fallback ? ['familyVersion'] : []), ...(priced ? ['feed'] : [])]);
    require(!fallback || versioned && ([3, 4, 5, redeemFamilyVersion].includes(family.familyVersion) || isKrakenDemoFamily(family.familyVersion)));
    const parameters = familyParameters(versioned ? precisionCommitment(family.decimals, family.familyVersion, family.feed) : undefined);
    require(hashPattern.test(family.transactionId) && hashPattern.test(family.familyId) &&
      number(family.maxSupplyRaw) > 0n && number(family.maxSupplyRaw) <= parameters.maxSupplyRaw &&
      !registry.has(family.transactionId) && !registeredIds.has(family.familyId), 'Invalid pilot family registry.');
    registry.set(family.transactionId, { ...family, commitment: parameters.commitment });
    registeredIds.add(family.familyId);
  }

  for (const block of blocks) {
    require(hashPattern.test(block.hash) && !blockIds.has(block.hash) && Array.isArray(block.transactions));
    blockIds.add(block.hash);
    for (const tx of block.transactions) {
      const parents = tx.inputs.flatMap((input, index) => {
        const point = key(input.transactionId, input.index);
        const coin = live.get(point);
        return coin ? [{ input, index, point, coin }] : [];
      });
      const genesis = registry.get(tx.id);
      if (!genesis && !parents.length && !tx.outputs.some(out => registeredIds.has(out.covenant?.covenantId))) continue;
      require(tx.version === 1 && hashPattern.test(tx.id) && !transactions.has(tx.id));
      verifyTransactionId(k, tx);
      transactions.add(tx.id);
      accepted.add(tx.id);
      const successors = new Map();

      function add(index, role, familyId, state) {
        const out = tx.outputs[index];
        require(out?.covenant?.covenantId === familyId && out.covenant.authorizingInput === 0 &&
          out.scriptPublicKey === lockingScript(k, program(role, state)) &&
          number(out.value) > 0n && (role !== 'Vault' || number(out.value) >= carrier),
        'An accepted output does not match the registered D-Stablecoin covenant.');
        successors.set(index, { role, familyId, state, transactionId: tx.id, index,
          scriptPublicKey: out.scriptPublicKey, amount: out.value });
      }

      if (!parents.length) {
        require(genesis && !observed.has(genesis.familyId) && tx.inputs.length === 1 &&
          deriveGenesis(k, tx.inputs[0], tx.outputs[0]) === genesis.familyId,
        'A D-Stablecoin family is missing a verified predecessor.');
        const cap = genesis.maxSupplyRaw;
        add(0, 'Family', genesis.familyId, { max_supply: cap, remaining: cap, extension_commitment: genesis.commitment });
        observed.add(genesis.familyId);
      } else {
        const { coin, input, index } = parents[0];
        const { role, state, familyId } = coin;
        const commitment = state.extension_commitment;
        require(index === 0 && parents.every(parent => parent.coin.familyId === familyId &&
          parent.coin.state.extension_commitment === commitment) &&
          new Set(parents.map(parent => parent.point)).size === parents.length);
        const { entry, args } = spendEntry(role, state, input.signatureScript);
        if (role === 'Family') {
          const expansion = entry === 'mint_more' && familyParameters(commitment).version === expansionFamilyVersion;
          require((expansion ? parents.length === 2 : entry === 'open_vault' && parents.length === 1) && args[0]?.length === 32);
          const units = positiveInt(args[2]);
          const remaining = number(state.remaining) - units;
          const issuer = hex(args[0]);
          let vault;
          if (expansion) {
            const previous = parents[1];
            const added = args[3]?.length ? positiveInt(args[3]) : 0n;
            require(previous.index === 1 && previous.coin.role === 'Vault' && previous.coin.state.issuer === issuer &&
              spendEntry('Vault', previous.coin.state, previous.input.signatureScript).entry === 'authorize_mint_more' &&
              number(tx.outputs[1].value) === number(previous.coin.amount) + added);
            vault = { ...previous.coin.state, debt: String(number(previous.coin.state.debt) + units) };
          } else {
            const margin = args[3]?.length ? String(positiveInt(args[3])) : '0';
            vault = { vault_id: input.transactionId, issuer, debt: String(units), margin, extension_commitment: commitment };
          }
          require(remaining >= 0n);
          add(0, 'Family', familyId, { ...state, remaining: String(remaining) });
          add(1, 'Vault', familyId, vault);
          add(2, 'KCC20', familyId, makeHolder(issuer, units, commitment));
        } else if (role === 'Vault') {
          if (entry === 'close') {
            require(number(state.debt) === 0n && parents.length === 1);
          } else if (entry === 'add_collateral') {
            require(parents.length === 1 && number(tx.outputs[0].value) === number(coin.amount) + positiveInt(args[0]));
            add(0, 'Vault', familyId, state);
          } else {
            require(entry === 'redeem' || entry === 'repay_all_tokens');
            const holders = parents.slice(1);
            const repay = entry === 'repay_all_tokens';
            const combined = !repay && supportsCombinedRedemption(familyParameters(commitment).version);
            require((combined ? holders.length >= 1 : holders.length === 1) &&
              holders.every((holder, i) => holder.index === i + 1 && holder.coin.role === 'KCC20' &&
                spendEntry('KCC20', holder.coin.state, holder.input.signatureScript).entry === 'authorize_redemption'));
            const held = holders[0].coin.state;
            require(holders.every(({ coin: other }) => other.state.owner === held.owner &&
              other.state.owner_scheme === held.owner_scheme && other.state.borrow_scheme === held.borrow_scheme &&
              other.state.borrow_guard === held.borrow_guard));
            const available = holders.reduce((sum, { coin: other }) => sum + number(other.state.amount), 0n);
            const units = repay ? available : positiveInt(args[0]);
            require(units <= number(state.debt) && units <= available &&
              (!repay || held.owner === state.issuer));
            add(0, 'Vault', familyId, { ...state, debt: String(number(state.debt) - units) });
            if (units < available) add(1, 'KCC20', familyId, { ...held, amount: String(available - units) });
          }
        } else {
          require(entry === 'transfer' && parents.every((parent, i) => parent.coin.role === 'KCC20' &&
            (i === 0 || spendEntry('KCC20', parent.coin.state, parent.input.signatureScript).entry === 'transfer_delegator')));
          const holderIndexes = tx.outputs.flatMap((out, index) => out.covenant?.covenantId === familyId ? [index] : []);
          const next = decodeHolderColumns(args, holderIndexes.length);
          require(next.every(state => state.extension_commitment === commitment) &&
            next.reduce((total, state) => total + number(state.amount), 0n) ===
            parents.reduce((total, parent) => total + number(parent.coin.state.amount), 0n));
          next.forEach((state, i) => add(holderIndexes[i], 'KCC20', familyId, state));
        }
      }
      require(tx.outputs.every((out, index) => !registeredIds.has(out.covenant?.covenantId) || successors.has(index)));
      parents.forEach(parent => live.delete(parent.point));
      successors.forEach((coin, index) => live.set(key(tx.id, index), coin));
    }
  }
  const snapshots = [...observed].map(familyId => {
    const amounts = role => [...live.values()].filter(coin => coin.familyId === familyId && coin.role === role);
    const family = amounts('Family'), holders = amounts('KCC20'), vaults = amounts('Vault');
    const supply = holders.reduce((total, coin) => total + number(coin.state.amount), 0n);
    const debt = vaults.reduce((total, coin) => total + number(coin.state.debt), 0n);
    require(family.length === 1 && supply === debt, 'The accepted family supply or vault debt is inconsistent.');
    return { familyId, allowance: family[0], holders, vaults, debtRaw: String(debt) };
  });
  return { families: snapshots, accepted };
}
