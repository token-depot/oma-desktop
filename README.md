# OMA Desktop Wallet

OMA Desktop Wallet is the Token Depot desktop wallet for Kaspa. Keys and transaction approval stay on the user's device. The wallet supports native KAS and supported KRC20 and KCC20 assets, and connects to Token Depot apps and Offers.

This repository starts with the application code and runtime assets from the Developer ID-signed **0.3.186** Mac acceptance build. It uses Electron **45.2.3** on Apple Silicon and includes the pinned Kaspa SDK **2.0.1**. This version checks saved KAS sends for acceptance and refreshes Holdings after confirmation. Source provenance is in [source-snapshot.json](source-snapshot.json).

## Layout

- `app/` contains the packaged main process, wallet UI, signer, and runtime assets.
- `macos/` contains the wallet app icon.
- `tests/` contains the existing trusted-signer and Electron acceptance fixtures.
- `licenses/` contains notices for bundled third-party components.

## Verify the source

Run the trusted-signer tests with Node.js 24. The fixtures use temporary storage and synthetic chain responses.

```sh
OMA_TRUSTED_SIGNER_APP="$PWD/app" node --test tests/oma-trusted-signer.test.mjs
```

Run the packaged UI fixture on a Mac with the pinned Electron runtime. It creates a disposable profile and exercises saved KAS confirmation.

```sh
OMA_TEST_KAS_CONFIRMATION=1 "$OMA_ELECTRON" tests/oma-trusted-signer-electron.cjs "$PWD/app" 0.3.186
```

Set `OMA_ELECTRON` to the full path to the Electron 45.2.3 executable. The signed app and installer are distributed separately.
