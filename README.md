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

## What runs where (honest status, stage 2 — 30 Nov 2026)

| Piece | Status |
|---|---|
| Portfolio math, alerts, bot commands, CMC client | ✅ Runs locally, tested (see below) |
| Local demo end-to-end (mock balances + mock prices) | ✅ Runs, transcript in `out/local-demo.log` |
| Sealed-key flow (fingerprint + secret reference only) | ✅ Implemented + tested; local vault is a **test-only stand-in, NOT a TEE** |
| Node tests | ✅ `npm test` 54/54 pass (43 baseline + 11 baru: kartu draf, setup helpers, jalur invoke agen) |
| Rust vault contract (`contracts/brankaskoin-vault`) | ✅ `cargo test` 10/10 pass; WASM component **built** (`target/wasm32-wasip2/release/brankaskoin_vault.wasm`, 258.550 byte, valid component-model, exports store/portfolio/check/forget). v0.1.0 (production host) registered on T3N as id 1224; v0.2.0 retargets the balance host to Binance testnet — see "Live run — retarget to testnet" below |
| T3N wiring (`src/t3n.js`) | ✅ Verified against the installed SDK v5.44.1 types (TenantClient construction, positional `entrySet`, string version, `{ only: [...] }` map ACLs); quickstart smoke-tested to the key gate — throws `T3nNotConfigured` before any SDK import when no key is set. Email-OTP path added 30 Nov 2026 (`connectT3nOtp` + `createFileOtpCodeReader`, see "Live run" below) |
| HMAC design question | ✅ Answered (see below) — Binance only, signed in-contract |
| Real TEE execution on T3N | ✅ Live OTP run succeeded 1 Dec 2026 ~00:10 WIB (see below): authenticated as `did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063`, vault contract registered (id 1224), vault + secrets maps created. The ETH-private-key path stays blocked (surrogate cannot serve as a private key). No TEE hardware on this VM either — real enclave execution happens on T3N nodes |
| `quickstart.ts` against T3N testnet | ⏳ Via the OTP path below (Eth path blocked: surrogate problem) |
| Live `portfolio` call (TEE) | ✅ **BERHASIL 1 Des 2026 ~09.47 WIB** (`out/live-portfolio.json`, diverifikasi ulang saat riset NEXT-STEPS): 244 aset, total **Rp3.291.687.580**, `total_change_24h_pct` 0,94%, exchange Binance testnet, self-grant terpasang, kontrak v0.3.0 id 1226 |
| Public agent registration (ERC-8004 card) | ⏳ **Draf siap** (1 Des 2026, `agent-card.json` + `scripts/org-agent-setup.mjs`, `--dry-run` lolos) — menunggu keputusan Angga (nama org/agen, dana, deskripsi kartu; lihat "Agen publik" di bawah) |
| Bot via agen (`invoke()`) | ⏳ Jalur kode siap (`src/t3n-agent.js` + wiring di `src/server.js`, mode `t3n-agent` bila `T3N_AGENT_API_KEY` diset) — belum ada apiKey agen (dibuat langkah org+agen di atas) |
| Deploy bot (Vercel) | ⏳ Entry siap (`api/index.js` + `vercel.json`, pola SinyalKoin) — belum di-deploy (butuh `T3N_AGENT_API_KEY` + webhook) |
| DoraHacks registration / submission | ⏳ Stage 3 (deadline 24 Dec — after the 3-BUIDL limit lifts ~6 Dec, so no slot problem) |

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

## Agen publik (org + kartu ERC-8004) — draf siap, menunggu Angga

Riset lengkap: `docs/NEXT-STEPS.md` (1 Des 2026). Yang sudah disiapkan
(tanpa mengubah state eksternal apa pun):

- **`agent-card.json`** — draf kartu ERC-8004 (`registration-v1`): nama
  **BrankasKoin** (PLACEHOLDER — menunggu konfirmasi Angga), deskripsi
  Bahasa Indonesia, services **DID-only** (v1, tanpa A2A/MCP),
  `x402Support: false` (keputusan masih terbuka), `active: true`,
  `supportedTrust: ["tee-attestation"]`, 564 byte final (< 16 KiB).
  Endpoint DID masih `did:t3n:PENDING_AGENT_DID` — diganti otomatis
  dengan DID agen asli saat setup. Key `_draft` di file ini menandai
  semua placeholder; skrip setup menghapusnya sebelum publish.
- **`scripts/org-agent-setup.mjs`** — setup org + agen + kartu, rute B
  (SDK via login email-OTP, pola yang sama dengan
  `scripts/live-run-grant.mjs`; BUKAN CLI kunci privat):
  `myOrgs()` guard dulu (org tidak idempotent — bila sudah ada org,
  skrip berhenti dan minta `--org-did`) → `createOrganisation` →
  `createAgent` **tanpa** `initialCredits` → `fundAgent` dari saldo
  pribadi (default **50 kredit**, bisa diubah `--fund-credits`) →
  `agentCardSet` → `agentCardPublish` → verifikasi publik
  `GET /api/agent-card/<did>`. Cek dulu:
  `node scripts/org-agent-setup.mjs --dry-run` (tidak memanggil SDK,
  tidak mengirim OTP). Hasil ditulis ke `out/org-agent-setup.json`
  (DID org, DID agen, keyId — **TANPA apiKey**).
- **`src/t3n-agent.js`** — jalur panggil agen untuk bot: `invoke()`
  stateless (`POST /api/invoke` + header `X-T3N-Api-Key`, `pii_did` =
  data owner). `src/server.js` memakai jalur ini bila
  `T3N_AGENT_API_KEY` diset (mode `t3n-agent` di `/health`); tanpa itu,
  perilaku lama tidak berubah (holdings mock). `pii_did` v1 = DID tenant
  Angga (demo satu pengguna); id Telegram (`tg:<id>`) BUKAN DID T3N dan
  tidak bisa jadi `pii_did` — multi-user butuh tenant + grant per
  pengguna (NEXT-STEPS §10 #9).

**Peringatan apiKey agen:** `createAgent` mengembalikan `t3n_key_...`
tepat sekali. Skrip mencetaknya SEKALI ke stdout dengan peringatan —
simpan SEGERA ke Secure Vault (seperti konektor `custom.terminal3`).
Jangan pernah ke repo, log, atau chat. Hilang = buat agen baru.

**Langkah setelah setup (bukan bagian skrip):** delegasi member — grant
`portfolio` + `check` ke agen atas kontrak vault (NEXT-STEPS §5).
Tanpa grant, `invoke()` agen ditolak `function_not_delegated`. Kartu ≠ izin.

## Deploy bot (Vercel) — entry siap, belum di-deploy

Pola SinyalKoin (`~/workspace/cmc-api-hackathon/`): `api/index.js`
(serverless entry — default export HARUS function/server, pelajaran
SinyalKoin) + `vercel.json` (rewrite semua rute → `/api/index`). Push ke
GitHub → Vercel auto-redeploy (rute deploy via MCP rusak: `list_projects`
403). Env vars di Vercel: `TELEGRAM_BOT_TOKEN` (sudah ada),
`T3N_AGENT_API_KEY` (baru, secret — dari Secure Vault),
`T3N_TENANT_DID` (opsional), `CMC_API_KEY` (opsional, mode Pro),
`WEBHOOK_URL` (`https://<domain>/webhook`). Setelah deploy, set webhook
Telegram ke `<domain>/webhook` — di Vercel bot berjalan via webhook,
BUKAN polling. Caveat yang sama seperti SinyalKoin: scheduler alert
60 detik + `AlertStore` in-memory tidak persist antar invokasi
serverless — alert one-shot bisa hilang saat fungsi dingin.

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
