# BrankasKoin — Design

## Problem

People do not trust random Telegram bots with their exchange API keys — and
they are right not to. A leaked key with trade permission drains an account.
At the same time, every portfolio bot needs the key to read balances. The
Terminal 3 TEE breaks the dilemma: the key lives sealed inside a hardware
enclave, the agent computes with it there, and only the answer leaves.

## Architecture

```
User (Telegram)                T3N testnet (Intel TDX enclave)
───────────────                ─────────────────────────────────
/kunci (mock in demo) ──┐
                       │   ┌─────────────────────────────────┐
/portofolio ───────────┼──▶│ brankaskoin-vault (WASM contract)│
                       │   │  store / portfolio / check /    │
                       │   │  forget                         │
                       │   │                                 │
                       │   │  z:<tid>:vault  (seals only)    │
                       │   │  z:<tid>:secrets (raw key+secret│
                       │   │   read back with kv-store,      │
                       │   │   HMAC-signed in-contract)      │
                       │   └──────────────┬──────────────────┘
                       │                  │ HMAC-SHA256-signed
                       │                  │ GET /api/v3/account
                       │                  ▼
                       │          Binance balances API
                       │                  │
                       │                  ▼
                       │          CMC Keyless (IDR prices)
                       │                  │
                       │   aggregates only (total, per-asset)
                       │◀─────────────────┘
Bot replies in IDR ◀───┘
```

### Components

- **Vault contract** (`contracts/brankaskoin-vault`, Rust → WASM component):
  adapts the official `agent-vault-starter` pattern — same `contracts` WIT
  interface, same caller rules (`store`/`forget` self-only, never delegated;
  `portfolio`/`check` callable by a granted agent for the granting customer
  only; records keyed by `hex(calling_user_did)`). Four functions:
  `store` (seal), `portfolio` (balances via kv-store secrets + in-contract
  HMAC-SHA256 + CMC prices → aggregates), `check` (yes/no rules: `has_key`,
  `min_total_idr`), `forget`. World: `tenant-http-placeholders`
  (tenant-context, logging, kv-store, http-with-placeholders). Built:
  `cargo test` 10/10, WASM component 258.501 byte (stage 2).
- **TypeScript app** (`src/`): the Telegram bot + HTTP server run outside the
  enclave and never see a key. They call the contract through the ADK
  (`T3nClient`, `TenantClient`, `tenant.contracts.execute`) — see `src/t3n.js`,
  verified against SDK v5.44.1 types in stage 2.
- **Prices** (`src/prices.js`): CoinMarketCap, IDR, same retry/dedupe pattern
  proven in SinyalKoin. Keyless by default; Pro when `CMC_API_KEY` is set.

### The sealed-key flow (production)

1. User seeds their exchange API key AND secret into their tenant secrets
   map `z:<tid>:secrets` from their own device
   (`tenant.maps.entrySet(tail, key, value)` — positional args,
   `src/t3n.js` `seedExchangeKey`). The raw values are written only to T3N,
   encrypted, inside the enclave boundary. Entry names carry the key
   fingerprint so they match the seal's `secret_ref`.
2. The contract stores only a seal in `z:<tid>:vault`:
   `{ exchange, key_fingerprint (sha256, first 16 hex), secret_ref }`.
3. On `portfolio`, the contract reads the key + secret back from
   `z:<tid>:secrets` with `kv_store::get` and HMAC-SHA256 signs the Binance
   balance request (`GET /api/v3/account?timestamp=<ms>&recvWindow=60000&
   signature=<hex>`, key in the `X-MBX-APIKEY` header) INSIDE the enclave.
   The secret never leaves the enclave; only the signature goes out on the
   wire. There are NO `{{secret.*}}` placeholders — the host rejects any
   namespace other than `{{profile.*}}` with `placeholder-denied`.
4. The contract fetches IDR prices from CMC Keyless, computes per-asset
   values + total + 24h change, and returns **aggregates only**. Errors and
   logs never name a value.

### Local demo flow (stage 1, this VM)

No TEE hardware here (no SGX/TDX/SEV CPU flags) and no T3N API key yet, so
the enclave steps are replaced by honest stand-ins with the same interface:

- `createLocalVault()` — in-memory, fingerprints + refs only, labelled
  `local-test-only-NOT-A-TEE`. Same methods as the T3N vault.
- Mock holdings source (fixed balances) + mock prices (fixed IDR values).
- The bot's `/kunci` seals a MOCK key only and refuses anything that looks
  like a real pasted key.

The agent logic, math, alerts, and key-hiding rules are identical in both
flows — only the backend changes in stage 2.

## Key decisions

- **Minimal, audited crypto only.** The contract signs with HMAC-SHA256
  using the pure-Rust `hmac` + `sha2` crates — no custom crypto, no key
  derivation, no encryption of its own. (Stage 1 assumed the host's
  placeholder resolution would carry the key; stage 2 proved that wrong —
  see HMAC below — and moved signing in-contract.)
- **Binance only.** One verified venue beats three guessed ones. Indodax
  (HMAC-SHA512) and Tokocrypto were dropped in stage 2: their exact signing
  schemes were never verified from an authoritative source.
- **Read-only keys by policy.** Seals require `read_only: true`. The agent
  reads balances; it never trades.
- **Aggregates only, by construction.** `portfolio` returns totals and
  per-asset values; `check` returns booleans. There is no function that
  returns a key, a balance with credentials, or a raw secret.
- **One-shot alerts.** An alert fires once and is removed, so a volatile
  market does not spam the user.
- **No new dependencies for the bot/server.** The bot uses the raw Telegram
  Bot API over `fetch` and the server is `node:http` — the only npm
  dependencies are the official `@terminal3/t3n-sdk` (for the stage-2 T3N
  path) and `tsx` (for running the SDK's TypeScript samples).
- **IDR-first, Indonesian-first.** Same as SinyalKoin: prices in Rupiah,
  bot replies in Indonesian — the audience Angga already reaches.

## HMAC — ANSWERED in stage 2 (no longer open)

Verified from the official docs + the vendored host WIT
(`host:interfaces@2.4.0`, `http-with-placeholders`): there are NO
`{{secret.*}}` placeholders — only `{{profile.<field>}}` markers are
resolved, and any other namespace is rejected with `placeholder-denied`
regardless of the manifest. The host `signing` interface signs only with
host-managed keys (cluster secp256k1, user wallets, contract-derived
P-256) — none of them is HMAC with an arbitrary secret.

So the contract signs **in-contract**: it reads the key + secret from
`z:<tid>:secrets` with `kv_store::get` and computes HMAC-SHA256 with
pure-Rust `hmac` + `sha2` (`logic::hmac_sha256_hex`, verified against the
RFC 4231 test vector in `cargo test`). Timestamp is deterministic cluster
time (`cluster_timestamp_secs() * 1000`), never wall-clock. The secret
never leaves the enclave; only the signature goes out on the wire.
Outbound HTTP is authorized by the CALLING USER, not the contract: the
contract declares no hosts. Egress is resolved on every call from the
caller's grant — a delegated call uses the subject user's grant, a direct
self-call uses the caller's own self-grant (grantee = the member's own
DID). Without a self-grant the contract still runs but cannot dial out
(`host/http.egress_denied` — proven live by the v0.2.0 seed run on
`testnet.binance.vision`). The self-grant must list
`testnet.binance.vision` and `pro-api.coinmarketcap.com` in
`allowed_hosts` (see `buildSelfGrant` / `grantSelfEgress` in `src/t3n.js`
and `scripts/live-run-grant.mjs`). Only Binance is supported (see Key
decisions).

## Traction plan (stage 2, not now)

Judging is Traction 80% / Visibility 20% — the build alone will not win.

- **Traction:** register the agent publicly on T3N (ERC-8004 agent card via
  `t3n agent create-card`, public registry) so usage counts per unique DID;
  ship the Telegram bot (users already exist around SinyalKoin); seed a
  small analytics dashboard (DID count, credit consumption, portfolio
  checks) as submission proof.
- **Visibility:** X posts tagging `@terminal3io`, join + participate in the
  T3 developer Telegram group, demo video showing a real sealed-key flow.
- **What NOT to do:** fake users, self-use farming, or AI-spam submissions —
  the organizer explicitly excludes bounty-hunter spam, and traction is
  counted per unique DID.

## Stage-2 checklist

1. Angga claims the T3 API key + 20,000 test tokens at
   https://www.terminal3.io/claim-page (email form; key shown once).
   ✅ DONE 30 Nov 2026 — claimed, "Your 20,000 test credits are ready",
   connected as `custom.terminal3`. BUT the key is an ETH private key
   used locally to sign the login challenge, so the `hsurr:` surrogate
   cannot drive the EthSign flow (see 2).
2. Run the documented quickstart (`src/t3n.js` `connectT3n`) → verify
   `did:t3n:...` authenticates on testnet.
   ✅ DONE via email-OTP 1 Dec 2026 ~00:10 WIB — `connectT3nOtp`
   (`createEmailOtpAuthInput`, code relayed in chat, read from `.otp-code`
   and deleted on read) authenticated as
   `did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063` (label `testnet-dev`,
   status `active`). The Eth private-key path stays blocked (surrogate
   cannot serve as a private key — see the "Live run attempt" history in
   README.md). One transient `resolveTrustAnchor` fetch failure on the
   first OTP attempt resolved itself on re-run.
3. Resolve the HMAC question with T3 (docs / TG group).
   ✅ DONE in stage 2 — answered from docs + vendored host WIT, no TG
   question needed. Binance only, signed in-contract.
4. Install Rust toolchain on a build machine; re-vendor `wit/deps/` from the
   Trinity release; `cargo test`; build the WASM component.
   ✅ DONE in stage 2 — cargo 1.100.1 + wasm32-wasip2 installed on this VM;
   `cargo test` 10/10; WASM component built (258.501 byte). `wit/deps/`
   transcribed from the release's host interface text (upstream download
   404/403); re-verify against the live node's release before registering.
5. Register the contract (`tenant.contracts.register`), create the vault map,
   seed a test key, run a live `portfolio` call on testnet.
   ✅ Register + maps DONE 1 Dec 2026 ~00:10 WIB — contract id `1224`,
   name `z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault`;
   maps `vault` + `secrets` created (private, contract-only ACLs).
   Result in `out/live-run.json`.
   🔁 RETARGET 1 Dec 2026 ~00:19 WIB (user-approved Option A) — v0.1.0
   hardcodes production `api.binance.com`, so the testnet key cannot be
   seeded into it. `BINANCE_API_BASE` → `https://testnet.binance.vision`
   (`src/lib.rs`, one constant); `cargo test` 10/10, WASM rebuilt
   (258.550 byte); `npm test` 42/42 (new testnet-host test);
   `VAULT_VERSION` 0.1.0 → 0.2.0; `storeSeal` helper added.
   ⏳ Still open: OTP login → register v0.2.0 → store seal → seed the
   Binance TEST key (received 1 Dec ~00:16 WIB, one-time use, never
   stored) → live `portfolio` call (`scripts/live-run-seed.mjs`, waiting
   on the OTP code as of ~00:22 WIB).
   ✅ Register v0.2.0 + seed DONE 1 Dec 2026 ~00:26 WIB — contract id
   `1225`, key seeded (fingerprint `d024517c44174a70`); portfolio call
   FAILED `EgressDenied("testnet.binance.vision")` — self-grant missing.
   Grant run 3 (~00:33 WIB): OTP OK, self-grant set, egress to Binance
   works, BUT portfolio FAILED `price source returned HTTP 400` —
   `quotes/latest` is dead keyless (error_code 1005, API key required).
   🔁 PRICE FIX 1 Dec 2026 ~00:35 WIB — `fetch_prices` → keyless
   `listings/latest` (v1, limit 500, convert=IDR), up to 3 retries,
   first-match-per-symbol dedupe (`logic::parse_listings_prices`, tested
   `cargo test` 12/12); `VAULT_VERSION` 0.2.0 → 0.3.0. Live run
   (`scripts/live-run-grant.mjs`, registers v0.3.0 first) pending OTP.
6. Create an organisation (needed to create agents + fund them), create the
   public agent, publish the ERC-8004 card.
7. Deploy the bot (Vercel, like SinyalKoin) + set the Telegram webhook.
8. Repo → video → register + submit on DoraHacks (deadline 24 Dec 2026
   22:59 WIB; the 3-BUIDL limit lifts ~6 Dec, so no slot problem).
9. Traction push: real users, X posts, dashboard proof.
