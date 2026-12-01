# 🔒 BrankasKoin — Private Crypto-Portfolio Agent on Terminal 3

A trusted AI agent on the [Terminal 3](https://terminal3.io) T3 Network (T3N)
for the **DoraHacks Terminal 3 Build+Scale Agent Micro Grant** ($1,800, Top 2;
deadline 24 Dec 2026 22:59 WIB).

**The idea:** you connect an exchange API key that stays **sealed inside the
Intel TDX enclave**. The agent computes your portfolio value in IDR + price
alerts without ever exposing the key — the model never sees it. Only
aggregates (total value, per-asset values, alerts) leave the enclave.

Front-end: a Telegram bot in Indonesian (same proven pattern as SinyalKoin:
Node + Telegram Bot API + CoinMarketCap prices in IDR).

## What runs where (honest status, live — 1 Des 2026)

| Piece | Status |
|---|---|
| Portfolio math, alerts, bot commands, CMC client | ✅ Runs locally, tested (see below) |
| Local demo end-to-end (mock balances + mock prices) | ✅ Runs, transcript in `out/local-demo.log` |
| Sealed-key flow (fingerprint + secret reference only) | ✅ Implemented + tested; local vault is a **test-only stand-in, NOT a TEE** |
| Node tests | ✅ `npm test` **86/86 pass** (incl. regression test: render 517 aset < 4096 karakter Telegram) |
| Rust vault contract (`contracts/brankaskoin-vault`) | ✅ `cargo test` **13/13 pass**; WASM component **built** (262.261 byte, exports store/portfolio/**balances**/check/forget). **v0.4.0 registered on T3N as id 1229** (v0.3.0 = id 1226, v0.2.0 = id 1225, v0.1.0 = id 1224, all superseded) |
| T3N wiring (`src/t3n.js`) | ✅ Verified against the installed SDK v5.44.1 types; email-OTP login (`connectT3nOtp`) — code TTL 1 minute |
| HMAC design question | ✅ Answered (see below) — Binance only, signed in-contract |
| Real TEE execution on T3N | ✅ Live: tenant `did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063`, contract v0.4.0 id 1229, vault + secrets maps, self-grant portfolio+check+balances |
| Live `portfolio` call (TEE) | ✅ **BERHASIL 1 Des 2026 ~09.47 WIB** (`out/live-portfolio.json`): 244 aset, total **Rp3.291.687.580**, +0,94% 24 jam, Binance testnet |
| Live `balances` call via agent (TEE, no prices) | ✅ **BERHASIL 1 Des 2026 ~11.31 WIB** (`out/invoke-v040-verified.json`): **517 aset**, exchange Binance, fingerprint kunci testnet — tahan rate limit CMC karena tanpa fetch harga |
| Public agent registration (ERC-8004 card) | ✅ **LIVE 1 Des 2026 ~10.04 WIB**: org `did:t3n:23e9ee6a457456177db61f7f23586a58a96bd6e3` ("BrankasKoin"), agen `did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9` ("BrankasKoin"), kartu published: https://cn-api.sg.testnet.t3n.terminal3.io/api/agent-card/did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9 |
| Agent delegation + funding | ✅ Delegasi **portfolio+check+balances** v0.4.0 (s.d. 1 Mar 2027); dana agen **3.550 kredit** (50 + 500 + 3.000 top-up; saldo pemilik ~6.450). Tiap `/portofolio` ≈ 100 kredit (check + balances) |
| Bot via agen (`invoke()`) | ✅ **LIVE**: mode `t3n-agent`, `invokeCheck` (seal gate via TEE) + `invokeBalances` (holdings tanpa harga) + harga IDR via CMC di Vercel |
| Deploy bot (Vercel) | ✅ **LIVE**: https://brankaskoin.vercel.app (`/health` mode `t3n-agent`, vault `t3n-tee`), webhook `https://brankaskoin.vercel.app/webhook`, bot Telegram **@BrankasKoinBot** |
| `/portofolio` end-to-end (bot) | ✅ **TERVERIFIKASI LIVE 1 Des 2026 ~14.16 WIB** (Angga, Telegram): total + top-10 aset (BTC 1 @ Rp1.114.405.169 ▲1,06%, USDC/USDT/TUSD/FDUSD 10.000, PAXG 1, ETH 1, ZEC 1 ▲10,17%, JST 3.554). Pesan dibatasi top-10 karena Telegram menolak >4096 karakter (render 517 aset = ~36 ribu karakter — bug yang diperbaiki 1 Des, commit 5878d2f) |
| DoraHacks registration / submission | ⏳ Submit Build setelah batas 3-BUIDL lepas (~6 Des 21.12 WIB); deadline 24 Des — tidak terblokir |

## Live run attempt — 30 Nov 2026 (blocked, verified)

The key was claimed by Angga and connected as `custom.terminal3`
(20,000 test credits). Helper
`~/workspace/custom-connectors/custom.terminal3/bin/t3n.py` passes its
surrogate as `T3N_API_KEY` to `scripts/live-run.mjs`, which runs
`connectT3n` → register vault WASM → create vault/secrets maps, and stops
before seeding any exchange key.

**Result: the run fails before reaching the node.** The SDK README states
the claim-page key is "the private key of the ETH wallet you registered
with" and "never leaves your machine; it's used locally to sign the login
challenge". `connectT3n` calls `sdk.eth_get_address(apiKey)` first, and
the surrogate `hsurr:...` is not a valid `0x` private key:

```
Error: Invalid Ethereum private key (INVALID_ARGUMENT): hsur…5e0f [redacted]
    at walletFromPrivateKey → eth_get_address → connectT3n (src/t3n.js:89)
```

Verified twice with the helper, same error, zero requests to
`cn-api.sg.testnet.t3n.terminal3.io` — no 401/403 was ever involved. The
`X-T3N-Api-Key` header is a different credential: the bearer key minted
for an org-owned agent/service for stateless `POST /api/invoke` calls, not
the claim-page key. Do NOT retry the same run unchanged.

**Ways forward (need a decision):** (1) run `scripts/live-run.mjs` on a
machine holding the real key (`T3N_API_KEY=0x... node scripts/live-run.mjs`);
(2) switch the login to email-OTP auth (`createEmailOtpAuthInput({ email,
getOtpCode })` — the node emails a code to `angklers@gmail.com`, relayed
in chat like the DoraHacks OTP). Either path then continues: register
contract → create maps → seed a Binance TEST key → live `portfolio` call.

## Live run — email OTP (30 Nov–1 Dec 2026, ✅ SUCCESS)

Angga approved the OTP path and the run went through `scripts/live-run-otp.mjs`
(`connectT3nOtp` → register WASM → create maps, stops before seeding).
Transcript: `out/live-run-otp.log`; result: `out/live-run.json`.

- `InitEmailOtp` ack received → OTP email sent to `angklers@gmail.com`;
  the code was relayed in chat and read from `.otp-code` (deleted on read).
- **Authenticated** as `did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063`
  (label `testnet-dev`, status `active`; quotas: max 10 contracts, 50 maps).
- **Contract registered:** id `1224`,
  name `z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault`.
- **Maps created:** `vault` + `secrets`, private, readers/writers = contract only.
- One transient failure on the first attempt (30 Nov ~23:57 WIB):
  `resolveTrustAnchor` threw `fetch failed` for `/api/trust-manifest`;
  a direct re-run of the same calls seconds later succeeded, and plain
  Node `fetch` to the same URL returned 200 — judged transient (proxy/node
  hiccup), not a code problem. No retry was needed beyond re-running.
- **Next:** seed a Binance TEST key (read-only; provided by the user 1 Dec
  ~00:16 WIB for one-time use) → live `portfolio` call → org → public
  agent + ERC-8004 card → deploy bot → repo + video → submit on DoraHacks
  (deadline 24 Dec).

## Live run — retarget to testnet (1 Dec 2026, ⏳ awaiting OTP code)

Angga approved Option A ("Ya, ubah kontrak ke testnet + daftar ulang", 1 Dec
~00:19 WIB). The v0.1.0 contract hardcodes the production host
`api.binance.com`, so the testnet key cannot be seeded into it.
`scripts/live-run-seed.mjs` (`connectT3nOtp` → register v0.2.0 → store seal
→ seed testnet key → live `portfolio`) is running in the background and
waiting on the OTP code file (`.otp-code`, deleted on read, 10-minute
window from the `otp-email-sent` log line).

- **Host change:** `BINANCE_API_BASE = "https://testnet.binance.vision"` in
  `contracts/brankaskoin-vault/src/lib.rs` (one constant; production
  `https://api.binance.com` is the one-line switch, documented in the
  contract README + DESIGN.md). `cargo test` 10/10, WASM rebuilt (258.550
  byte, component-model magic `0d 00 01 00`, exports
  `z:brankaskoin-vault/contracts@0.1.0` with store/portfolio/check/forget,
  `api.binance.com` appears 0 times in the binary); `npm test` 42/42
  (new test asserts the testnet host + no production URL + version 0.2.0).
- **Version:** `VAULT_VERSION` bumped `0.1.0` → `0.2.0` in `src/t3n.js`;
  v0.1.0 stays registered as id 1224 and is NOT overwritten or deleted.
  New `storeSeal` helper added (builds the KeySeal from the API key
  fingerprint; `portfolio` needs a stored seal or it fails NoRecord).
- **Delegation grant — CORRECTED 1 Dec 2026:** an earlier version of this
  section claimed the direct self-call was gated by the contract manifest
  `http_allow_list`. That is WRONG. Per the official docs ("Outbound HTTP
  calls are authorized by the user, not the contract"), a contract declares
  NO hosts: egress is resolved on every call from the calling user's
  grant, and a direct self-call's `allowed_hosts` come from a **self-grant**
  (grantee = the member's own DID). The v0.2.0 seed run proved it live:
  `portfolio` failed with `HttpError::EgressDenied("testnet.binance.vision")`
  because no self-grant existed. Fix: `scripts/live-run-grant.mjs` sets the
  self-grant (`portfolio` + `check`; `testnet.binance.vision` +
  `pro-api.coinmarketcap.com`) via `t3n.updateMemberDelegation`, then
  retries `portfolio`. The agent-path grant (org edge) will need the same
  hosts when the public agent is created (stage 3).
- **Key verification:** the testnet pair could NOT be verified from this
  VM — Binance testnet answers HTTP 451 (geo-block) here before auth is
  evaluated. The live `portfolio` call on the T3N node (SG) is the real
  test; a 451/geo failure there is a finding, not a reason to retry with
  a production key.

## Live run — portfolio live ✅ (1 Des 2026 ~09.47 WIB)

Run `scripts/live-run-grant.mjs` (v3i) akhirnya berhasil setelah 9 putaran
OTP semalam (TTL kode ternyata 1 menit — penyebab semua "OTP has expired"):
login OTP → registrasi v0.3.0 dilewati (sudah id 1226) → self-grant diset →
`portfolio` live menjawab. Hasil: `out/live-portfolio.json` — **244 aset,
total Rp3.291.687.580**, `total_change_24h_pct` 0,94%, exchange Binance
(testnet), `key_fingerprint` = fingerprint kunci testnet. Kontrak v0.3.0
id 1226 adalah versi berjalan; v0.1.0 (id 1224) dan v0.2.0 (id 1225)
superseded.

## Agen publik (org + kartu ERC-8004) — ✅ LIVE 1 Des 2026

- **Org:** `did:t3n:23e9ee6a457456177db61f7f23586a58a96bd6e3` ("BrankasKoin")
- **Agen:** `did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9` ("BrankasKoin", keyId `a758fd33a32354e2`)
- **Kartu ERC-8004 (publik):** https://cn-api.sg.testnet.t3n.terminal3.io/api/agent-card/did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9
- **Delegasi:** agen di-grant `portfolio` + `check` + `balances` atas kontrak v0.4.0 (id 1229), berlaku s.d. 1 Mar 2027 (90 hari). Tanpa grant, `invoke()` agen ditolak `function_not_delegated`. Kartu ≠ izin.
- **Dana agen:** 3.550 kredit total (50 awal + 500 top-up + 3.000 top-up 1 Des). Tiap `/portofolio` ≈ 100 kredit (check + balances). Saldo pemilik ~6.450 kredit. Top-up via `scripts/fund-agent-diagnose.mjs --topup-credits N` (butuh login email-OTP, kode 1 menit).
- **`src/t3n-agent.js`** — jalur panggil agen untuk bot: `invoke()` stateless (`POST /api/invoke` + header `X-T3N-Api-Key`, `pii_did` = data owner). `src/server.js` memakai jalur ini bila `T3N_AGENT_API_KEY` diset (mode `t3n-agent` di `/health`). `pii_did` v1 = DID tenant Angga (demo satu pengguna); multi-user butuh tenant + grant per pengguna (NEXT-STEPS §10 #9).
- **Fungsi `balances` (v0.4.0):** mengembalikan saldo saja tanpa fetch harga — tahan rate limit CMC (Keyless `listings/latest` sempat 429 dan membuat `portfolio` gagal `fuel_exhausted`). Harga IDR dihitung bot di Vercel via CMC (Keyless; Pro opsional via `CMC_API_KEY`). Pesan `/portofolio` dibatasi top-10 aset karena Telegram menolak >4096 karakter.

**Peringatan apiKey agen:** `createAgent` mengembalikan `t3n_key_...` tepat sekali dan TIDAK bisa dilihat ulang / di-regenerate. Kunci ini tersimpan di env Vercel (`T3N_AGENT_API_KEY`) dan sudah dibersihkan dari log lokal (`out/org-agent-setup-run2.log`, 1 Des 2026). Jangan pernah ke repo, log, atau chat. Hilang = buat agen baru.

Riset lengkap: `docs/NEXT-STEPS.md` (1 Des 2026). Skrip: `scripts/org-agent-setup.mjs`, `scripts/delegate-agent.mjs`, `scripts/fund-agent-diagnose.mjs`.

## Deploy bot (Vercel) — ✅ LIVE

- **URL:** https://brankaskoin.vercel.app (`/health` → `{"ok":true,"mode":"t3n-agent","vault":"t3n-tee"}`)
- **Bot Telegram:** **@BrankasKoinBot** (id 9289960348), webhook `https://brankaskoin.vercel.app/webhook`
- **Env vars (production, terenkripsi):** `TELEGRAM_BOT_TOKEN`, `T3N_AGENT_API_KEY` (secret agen), `WEBHOOK_URL`. `CMC_API_KEY` opsional (mode Pro); tanpa itu Keyless. `T3N_TENANT_DID` opsional (default = DID tenant).
- Pola SinyalKoin: `api/index.js` (serverless entry — default export HARUS function/server) + `vercel.json` (rewrite semua rute → `/api/index`). Push ke GitHub → Vercel auto-redeploy. Rute deploy via MCP rusak (`list_projects` 403) — deploy lewat dashboard / import GitHub, env var via konektor REST `custom.vercel`.
- Caveat: scheduler alert 60 detik + `AlertStore` in-memory tidak persist antar invokasi serverless — alert one-shot bisa hilang saat fungsi dingin. `/portofolio` dibatasi top-10 aset (Telegram batas 4096 karakter).

## Quick start (local demo, mock data only)

```bash
npm install
npm test        # unit tests — must all pass
npm run demo    # end-to-end demo with mock balances + mock prices
# or: bash scripts/local-demo.sh   (saves transcripts to out/)
```

No key is needed for the demo. Never paste a real exchange API key anywhere
in this project — in production the key is seeded into the T3N secrets map
from your own device (see `src/t3n.js`).

## Layout

```
src/
  portfolio.js  — pure portfolio math + IDR rendering
  prices.js     — CoinMarketCap client (Keyless/Pro, retry, dedupe)
  sealed.js     — sealed-key rules: fingerprints, scrubbing, local test vault
  agent.js      — BrankasKoinAgent orchestration + one-shot alerts
  bot.js        — Telegram bot (raw Bot API, Indonesian commands)
  server.js     — node:http server: / (landing), /health, /webhook;
                  default export = handler untuk Vercel
  t3n.js        — T3N wiring, verified against SDK v5.44.1 (NOT executed:
                  needs T3N_API_KEY)
  t3n-agent.js  — jalur invoke() stateless via agen (POST /api/invoke)
  demo.mjs      — CLI demo with mock data
api/
  index.js      — Vercel serverless entry (default export handler)
vercel.json     — rewrite semua rute -> /api/index
agent-card.json — draf kartu ERC-8004 agen (DID placeholder, x402Support false)
scripts/
  org-agent-setup.mjs — setup org + agen + kartu (rute B, OTP; --dry-run dulu)
  live-run-grant.mjs  — live run: register v0.3.0 + self-grant + portfolio
contracts/
  agent-vault-starter/   — official reference vault (read-only reference)
  brankaskoin-vault/     — our vault contract (Rust → WASM component, built)
test/
  run-tests.mjs          — node:test suite
docs/
  RESEARCH.md   — hackathon research (verified facts)
  DESIGN.md     — agent design, sealed-key flow, traction plan
  NEXT-STEPS.md — riset langkah org -> agen -> kartu -> deploy (1 Des 2026)
```

## Telegram commands

- `/portofolio` — portfolio value in IDR (aggregates only)
- `/harga <SIMBOL>` — price of one coin, e.g. `/harga BTC`
- `/alert <JUMLAH_RP> [diatas|dibawah]` — one-shot alert, e.g. `/alert 200000000 dibawah`
- `/alerts`, `/hapusalert <nomor>`
- `/kunci` — seal a key (**demo: MOCK key only** — never paste a real key in chat)
- `/hapuskunci`, `/bantuan`

## The sealed-key rule

A raw exchange API key is **never** stored, logged, returned, or sent by this
codebase. What moves around is only a *seal*: `{ exchange, keyFingerprint
(sha256, first 16 hex), secretRef }`. In production the key AND secret live
in the tenant secrets map `z:<tid>:secrets`, and the contract reads them
back at call time with `kv_store::get` and HMAC-signs the Binance balance
request inside the enclave. Tests assert the key never appears in any output.

## HMAC — answered in stage 2 (Binance only)

There are NO `{{secret.*}}` placeholders: `http-with-placeholders`
resolves only `{{profile.<field>}}` markers — any other namespace is
rejected with `placeholder-denied` regardless of the manifest — and the
host `signing` interface signs only with host-managed keys, never HMAC
with an arbitrary secret. So the contract computes HMAC-SHA256 itself,
in Rust, with pure-Rust `hmac` + `sha2` crates
(`logic::hmac_sha256_hex`, verified against the RFC 4231 test vector),
over the query `timestamp=<cluster-ms>&recvWindow=60000`, with the
timestamp from deterministic cluster time
(`cluster_timestamp_secs() * 1000`). The secret never leaves the enclave;
only the signature goes out on the wire. Only **Binance** is supported:
Indodax (HMAC-SHA512) and Tokocrypto were dropped — their exact signing
schemes were never verified from an authoritative source. The agent's
delegation grant must list `api.binance.com` and
`pro-api.coinmarketcap.com` in `allowed_hosts`, or the host denies the
egress. See `docs/DESIGN.md` and `contracts/brankaskoin-vault/README.md`.

## License

MIT
