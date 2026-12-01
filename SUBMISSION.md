# BrankasKoin — DoraHacks submission draft

Hackathon: **Terminal 3 Build+Scale Agent Micro Grant** ($1,800, Top 2;
deadline 24 Dec 2026 22:59 WIB).
Repo: https://github.com/Angklers/brankaskoin (publik)
Video: _TODO — sedang dibuat (`out/demo.mp4`, tautan langsung `https://raw.githubusercontent.com/Angklers/brankaskoin/main/out/demo.mp4`; validator menolak blob GitHub)_
Live demo (bot Telegram): https://brankaskoin.vercel.app — bot **@BrankasKoinBot**, `/portofolio` terverifikasi live 1 Des 2026 ~14.16 WIB
Kartu agen (ERC-8004, publik): https://cn-api.sg.testnet.t3n.terminal3.io/api/agent-card/did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9
DoraHacks Build URL: _TODO — submit setelah batas 3-BUIDL lepas (~6 Des 21.12 WIB)_

> STATUS (1 Des 2026): semua live — kontrak v0.4.0 id 1229, org + agen +
> kartu ERC-8004, delegasi portfolio+check+balances, bot @BrankasKoinBot
> di Vercel, `/portofolio` terverifikasi live. Sisa: video demo + submit
> Build (setelah ~6 Des) + langkah Visibility (X + Telegram).

## Tagline

Agen portofolio kripto privat di TEE Terminal 3: kunci API exchange
tersegel di dalam enclave — hanya nilai portofolio (IDR) + alert yang keluar.

## Description

BrankasKoin is a private crypto-portfolio agent on the Terminal 3 T3
Network (T3N). You connect an exchange API key that stays **sealed
inside the Intel TDX enclave**: the agent computes your portfolio value
in IDR plus one-shot price alerts without ever exposing the key — the
model never sees it. Only aggregates (total value, per-asset values,
alerts) leave the enclave.

How it works:

- A Rust vault contract (`brankaskoin-vault`, compiled to a WASM
  component) runs inside the TEE. It reads the sealed key + secret from
  the tenant secrets map, HMAC-signs the Binance balance request
  **inside the enclave** (pure-Rust HMAC-SHA256, RFC 4231 test vector),
  fetches IDR prices from CoinMarketCap, and returns aggregates only.
  The raw key never leaves the enclave; only the signature goes out on
  the wire. Binance only — Indodax/Tokocrypto were dropped because their
  exact signing schemes were never verified from an authoritative source.
- The public agent is org-owned (organisation → agent → fund → ERC-8004
  card, published at `GET /api/agent-card/<did>`). The bot calls the
  vault through the agent with stateless `invoke()` (`POST /api/invoke`,
  header `X-T3N-Api-Key`, `pii_did` = data owner). The agent can only
  call what the data owner explicitly delegated (`portfolio` + `check`) —
  registration is onboarding, not permission.
- Front-end: a Telegram bot in Indonesian (same proven pattern as
  SinyalKoin): `/portofolio`, `/harga`, `/alert` (one-shot),
  `/alerts`, `/kunci` (mock seal in demo), `/bantuan`.

### Live deployment (T3N testnet, 1 Des 2026 — terverifikasi)

- Tenant: `did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063`
  (label `testnet-dev`, status `active`)
- Kontrak `brankaskoin-vault` **v0.4.0, id 1229**,
  nama `z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault`
  (v0.3.0 = id 1226, v0.2.0 = id 1225, v0.1.0 = id 1224, semua superseded).
  Fungsi baru v0.4.0: **`balances`** — saldo saja tanpa fetch harga,
  tahan rate limit CMC (Keyless `listings/latest` sempat 429 dan membuat
  `portfolio` gagal `fuel_exhausted`).
- **Live `portfolio` call BERHASIL 1 Des 2026 ~09.47 WIB**
  (`out/live-portfolio.json`): **244 aset, total Rp3.291.687.580**,
  `total_change_24h_pct` 0,94%, exchange Binance (testnet),
  `key_fingerprint` = fingerprint kunci testnet. Self-grant terpasang
  (`portfolio` + `check` + `balances`; `testnet.binance.vision` +
  `pro-api.coinmarketcap.com`).
- **Live `balances` via agen BERHASIL 1 Des 2026 ~11.31 WIB**
  (`out/invoke-v040-verified.json`): **517 aset**, exchange Binance,
  fingerprint kunci testnet, tanpa harga (`hasPrices: false`).
- **Org + agen + kartu ERC-8004 LIVE 1 Des 2026 ~10.04 WIB:**
  org `did:t3n:23e9ee6a457456177db61f7f23586a58a96bd6e3` ("BrankasKoin"),
  agen `did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9` ("BrankasKoin"),
  kartu: https://cn-api.sg.testnet.t3n.terminal3.io/api/agent-card/did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9
- **Delegasi agen:** `portfolio` + `check` + `balances` atas kontrak
  v0.4.0, s.d. 1 Mar 2027. Dana agen 3.550 kredit (50 + 500 + 3.000);
  tiap `/portofolio` ≈ 100 kredit.
- **Bot @BrankasKoinBot LIVE di Vercel** (https://brankaskoin.vercel.app,
  `/health` mode `t3n-agent`): **`/portofolio` TERVERIFIKASI LIVE
  1 Des 2026 ~14.16 WIB** — total + top-10 aset (BTC 1 @ Rp1.114.405.169
  ▲1,06%, USDC/USDT/TUSD/FDUSD 10.000 @ ~Rp18.3xx, PAXG 1, ETH 1,
  ZEC 1 ▲10,17%, JST 3.554). Pesan dibatasi top-10 karena Telegram
  menolak >4096 karakter (render 517 aset = ~36 ribu karakter).

### What we learned — the sealed-key design

There are NO `{{secret.*}}` placeholders: `http-with-placeholders`
resolves only `{{profile.<field>}}` markers — any other namespace is
rejected with `placeholder-denied` — and the host `signing` interface
signs only with host-managed keys, never HMAC with an arbitrary secret.
So the contract computes HMAC-SHA256 itself, in Rust, over the query
`timestamp=<cluster-ms>&recvWindow=60000`, with the timestamp from
deterministic cluster time. The secret never leaves the enclave.

### Reproduce

```bash
npm install
npm test        # unit tests — harus semua lolos (86/86)
npm run demo    # demo lokal end-to-end (mock balances + mock prices)
# Live (butuh login email-OTP + kode 1 menit dari Angga):
node scripts/live-run-grant.mjs   # register v0.4.0 + self-grant + balances live
# Setup org + agen (sudah live — jangan jalankan ulang tanpa --org-did):
node scripts/org-agent-setup.mjs --dry-run   # rencana saja, tanpa perubahan
```

### Contacts

Telegram 085646316049 (primary), Discord Angklers (backup). Solo builder.

### Traction & visibility (T3: Traction 80% / Visibility 20%)

- Traction: dihitung dari kredit yang dikonsumsi di seluruh DID unik +
  dashboard/analytics yang disubmit. Agen sudah mengonsumsi kredit lewat
  invoke live (`balances` + `check` per `/portofolio`, ~100 kredit).
  Distribusi: bot @BrankasKoinBot (Telegram) + repo publik.
- Visibility: follow X `@terminal3io`, gabung
  `https://t.me/terminal3developer`, tag `@terminal3io` di postingan.
  _TODO — belum dilakukan (langkah manual dari akun Angga)._
