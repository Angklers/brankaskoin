# BrankasKoin — DoraHacks submission draft

Hackathon: **Terminal 3 Build+Scale Agent Micro Grant** ($1,800, Top 2;
deadline 24 Dec 2026 22:59 WIB).
Repo: _TODO — belum dibuat (usulan nama: `brankaskoin`)_
Video: _TODO — belum dibuat (tautan langsung `https://raw.githubusercontent.com/...`, validator menolak blob GitHub)_
Live demo (bot Telegram): _TODO — belum di-deploy (Vercel, `https://<domain>/webhook`)_
Kartu agen (ERC-8004, publik): _TODO — belum dibuat (`https://cn-api.sg.testnet.t3n.terminal3.io/api/agent-card/<agent-did>`)_
DoraHacks Build URL: _TODO — submit setelah batas 3-BUIDL lepas (~6 Des 21.12 WIB)_

> STATUS DRAF (1 Des 2026): semua yang bisa disiapkan tanpa mengubah
> state eksternal sudah siap — kartu draf (`agent-card.json`), skrip setup
> org+agen (`scripts/org-agent-setup.mjs`, `--dry-run` lolos), jalur
> `invoke()` bot (`src/t3n-agent.js`), entry Vercel (`api/index.js` +
> `vercel.json`). Yang masih menunggu Angga: nama org/agen, jumlah dana
> awal agen, deskripsi kartu final, rute eksekusi (OTP vs kunci privat),
> nama repo + narasi video (docs/NEXT-STEPS.md §10).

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
- Kontrak `brankaskoin-vault` **v0.3.0, id 1226**,
  nama `z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault`
  (v0.1.0 = id 1224, v0.2.0 = id 1225, keduanya superseded)
- **Live `portfolio` call BERHASIL 1 Des 2026 ~09.47 WIB**
  (`out/live-portfolio.json`): **244 aset, total Rp3.291.687.580**,
  `total_change_24h_pct` 0,94%, exchange Binance (testnet),
  `key_fingerprint` = fingerprint kunci testnet. Self-grant terpasang
  (`portfolio` + `check`; `testnet.binance.vision` +
  `pro-api.coinmarketcap.com`).
- Agen publik + kartu ERC-8004: _TODO — dibuat setelah keputusan Angga
  (skrip siap: `scripts/org-agent-setup.mjs`)_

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
npm test        # unit tests — harus semua lolos
npm run demo    # demo lokal end-to-end (mock balances + mock prices)
# Live (butuh login email-OTP + kode 1 menit dari Angga):
node scripts/live-run-grant.mjs   # register v0.3.0 + self-grant + portfolio live
# Setup org + agen (MENUNGGU keputusan Angga — mengubah state eksternal):
node scripts/org-agent-setup.mjs --dry-run   # rencana saja, tanpa perubahan
node scripts/org-agent-setup.mjs             # org -> agen -> dana -> kartu -> publish
```

### Contacts

Telegram 085646316049 (primary), Discord Angklers (backup). Solo builder.

### Traction & visibility (T3: Traction 80% / Visibility 20%)

- Traction: dihitung dari kredit yang dikonsumsi di seluruh DID unik +
  dashboard/analytics yang disubmit. _TODO — distribusi setelah deploy:
  audiens Telegram SinyalKoin adalah jalur paling masuk akal._
- Visibility: follow X `@terminal3io`, gabung
  `https://t.me/terminal3developer`, tag `@terminal3io` di postingan.
  _TODO — belum dilakukan._
