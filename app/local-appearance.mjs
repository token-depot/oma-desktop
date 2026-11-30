import { createHash } from 'node:crypto';
import { SKINS } from './appearance-policy.mjs';

const contract = 'd0d62c9ce8b93a9d2b52801d8d336c28ea7b2b7d48588ae9fb556407dbc9f23a';
const key = createHash('sha256').update('oma-local-appearance-v1').digest('hex');
const walletKey = (network, id) => id ? createHash('sha256').update(network + ':' + id).digest('hex') : null;
const fallback = 'classic_teal';

export function hasLocalTdplusPurchase(records, journal) {
  return Object.values(records).some(record => {
    const completion = record.completion;
    const phase = record.phases?.offer_buy, request = phase?.request;
    if (completion?.status !== 'confirmed' || !/^[a-f0-9]{64}$/.test(completion.transactionId ?? '') ||
        record.input?.kind !== 'hosted-buyer' || request?.stage !== 'offer_buy' ||
        request.network !== 'mainnet' || request.terms?.asset?.ca !== contract ||
        !/^[1-9][0-9]*$/.test(request.terms.askSompi) || !/^[1-9][0-9]*$/.test(request.terms.amountRaw)) return false;
    const row = journal.get(request.requestId);
    if (row?.owner !== record.owner || row.status !== 'accepted' ||
        row.requestHash !== phase.requestHash || row.result?.requestHash !== phase.requestHash) return false;
    try { return JSON.parse(row.result.transactions[0]).id === completion.transactionId; }
    catch { return false; }
  });
}

export function createLocalAppearance({ store, hasPurchase }) {
  let unlocked = false;
  function preferences() {
    const value = store.read()[key];
    const overrides = value?.overrides;
    return { defaultSkin: SKINS.includes(value?.defaultSkin) ? value.defaultSkin : fallback,
      overrides: Object.fromEntries(Object.entries(overrides ?? {}).filter(([id, skin]) =>
        /^[a-f0-9]{64}$/.test(id) && SKINS.includes(skin))) };
  }

  function status({ network, id }) {
    if (!unlocked) unlocked = hasPurchase();
    const prefs = unlocked ? preferences() : { defaultSkin: fallback, overrides: {} };
    const override = prefs.overrides[walletKey(network, id)] ?? null;
    return { unlocked, network, id, skinId: override ?? prefs.defaultSkin, defaultSkin: prefs.defaultSkin, override };
  }

  function set(selection, { scope, skin }) {
    if (!status(selection).unlocked) throw Error('A confirmed Mainnet TDPLUS purchase is required.');
    if (!(scope === 'default' && SKINS.includes(skin) ||
          scope === 'wallet' && selection.id && (skin === null || SKINS.includes(skin))))
      throw Error('Choose a supported wallet color.');
    const prefs = preferences();
    const id = walletKey(selection.network, selection.id);
    if (scope === 'default') prefs.defaultSkin = skin;
    else if (skin === null) delete prefs.overrides[id];
    else prefs.overrides[id] = skin;
    store.write({ [key]: prefs });
    return status(selection);
  }

  return Object.freeze({ status, set });
}
