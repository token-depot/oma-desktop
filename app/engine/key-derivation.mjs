import networkShared from './network-shared.mjs';
const getNetworkMeta=raw=>networkShared.getNetworkMeta(raw);
export function deriveSelfCustody(inner,pass,k){
    const mnemonicPhrase = inner && typeof inner.mnemonic === 'string' ? inner.mnemonic : '';
    if (!mnemonicPhrase.trim()) throw new Error('Keyfile missing mnemonic');

    const derivation = inner && typeof inner.derivation === 'object' && inner.derivation ? inner.derivation : {};
    const derivationAccountRaw = typeof derivation.account === 'number' ? derivation.account : Number(derivation.account);
    const derivationIndexRaw = typeof derivation.index === 'number' ? derivation.index : Number(derivation.index);

    const derivationAccount = Number.isFinite(derivationAccountRaw) && derivationAccountRaw >= 0 ? derivationAccountRaw : 0;
    const derivationIndex = Number.isFinite(derivationIndexRaw) && derivationIndexRaw >= 0 ? derivationIndexRaw : 0;

    const seedPassphrase =
      inner && typeof inner.seed_passphrase === 'string'
        ? inner.seed_passphrase
        : pass;

    const mnemonic = new k.Mnemonic(mnemonicPhrase);
    const xprv = new k.XPrv(mnemonic.toSeed(seedPassphrase));
    const keygen = new k.PrivateKeyGenerator(xprv, false, BigInt(derivationAccount));
    const priv0 = keygen.receiveKey(derivationIndex);

    const keyfileNetworkMeta = getNetworkMeta(String(inner.network || ''));
    if (!keyfileNetworkMeta || !keyfileNetworkMeta.sdkNetworkId) {
      throw new Error('Unsupported keyfile network');
    }
    const addr0 = String(priv0.toAddress(keyfileNetworkMeta.sdkNetworkId).toString());

    for(const value of [keygen,xprv,mnemonic]) value.free();
    return {priv0,address0:addr0,wallet_id:String(inner.wallet_id||'')};
}
