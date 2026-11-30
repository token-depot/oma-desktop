// Extracted OMA standard recovery derivation and standard v1 creation backups.
    function normalizeMnemonicInput(v) {
      return String(v || '').trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');
    }


export {normalizeMnemonicInput};
export function createOmaWallet(k,mnemonicPhrase,passphrase,network,wid,nowIso){
const walletType='standard',uiNetwork=()=>network;
let mnemonic,xprv,keygen,priv0,pub,address;
try{
            mnemonic = new k.Mnemonic(mnemonicPhrase);
            xprv = new k.XPrv(mnemonic.toSeed(passphrase));
            keygen = new k.PrivateKeyGenerator(xprv, false, 0n);
            priv0 = keygen.receiveKey(0);
            pub = priv0.toPublicKey(); var userPubKey = pub.toString();


var inner = {
                    v: 1,
                    created_at: nowIso,
                    wallet_id: wid,
                    wallet_type: walletType,
                    network: uiNetwork(),
                    mnemonic: mnemonic.phrase,
                    seed_passphrase: passphrase,
                    derivation: { kind: 'receive', index: 0, account: 0 }
                  };


              var ciphertext = k.encryptXChaCha20Poly1305(JSON.stringify(inner), passphrase);
              var keyfile = {
                kind: 'td-wallet-keyfile',
                v: 1,
                created_at: nowIso,
                wallet_id: wid,
                wallet_type: walletType,
                network: uiNetwork(),
                cipher: 'xchacha20poly1305-pw',
                ciphertext: ciphertext
              };

              var recovery = {
                kind: 'td-wallet-recovery',
                v: 1,
                created_at: nowIso,
                wallet_id: wid,
                wallet_type: walletType,
                network: uiNetwork(),
                mnemonic: mnemonic.phrase,
                derivation: { kind: 'receive', index: 0, account: 0 }
              };


address=pub.toAddress(network==='mainnet'?'mainnet':'testnet-10');
return {identity:{sourceWalletId:wid,network,address:address.toString(),publicKey:userPubKey},envelope:keyfile,recovery};
}finally{for(const value of [address,pub,priv0,keygen,xprv,mnemonic])value?.free();}
}
