# BrankasKoin vault contract (Rust → WASM component)

A T3N tenant contract for the BrankasKoin agent. It adapts the official
`agent-vault-starter` pattern (same `contracts` WIT interface, same caller
rules) to a sealed exchange key: the customer seals a key, and `portfolio`
computes the portfolio inside the enclave and returns **aggregates only**.

| Function | Who may call it | What it does |
|---|---|---|
| `store` | The customer, for themselves | Validates a KeySeal and saves it to `z:<tid>:vault` under the customer's DID |
| `portfolio` | The customer, or an agent they granted | Fetches balances (kv-store secrets + in-contract HMAC-SHA256) + IDR prices, returns aggregates only |
| `check` | The customer, or an agent they granted | Answers yes/no rules (`has_key`, `min_total_idr`) |
| `forget` | The customer, for themselves | Deletes the customer's seal |

The raw API key + secret are never passed to this contract. They are seeded
separately into `z:<tid>:secrets` from the user's own device, and the
contract reads them back at call time with `kv_store::get` and HMAC-SHA256
signs the Binance balance request inside the enclave. There are NO
`{{secret.*}}` placeholders — the host rejects any namespace other than
`{{profile.*}}` with `placeholder-denied`.

## Status: BUILT — not registered

- Stage 2 (30 Nov 2026): `cargo test` **10/10 pass** (incl. the RFC 4231
  HMAC-SHA256 test vector); WASM component **built** with
  `cargo build --target wasm32-wasip2 --release` →
  `target/wasm32-wasip2/release/brankaskoin_vault.wasm` (258.501 byte, valid
  component-model, exports `z:brankaskoin-vault/contracts@0.1.0`:
  store/portfolio/check/forget).
- Rust 1.100.1 + `wasm32-wasip2` target installed on this VM via rustup.
- `wit/deps/` was transcribed from the Trinity testnet-v1.0.12 host
  interface text (see `wit/README.md`) — re-verify against the release the
  live node runs before registering.
- NOT yet registered on T3N (needs `T3N_API_KEY`) and NOT yet executed on a
  T3N node.

## Build

```bash
rustup target add wasm32-wasip2
cargo test
cargo build --target wasm32-wasip2 --release
# → target/wasm32-wasip2/release/brankaskoin_vault.wasm
```

## Register (needs T3N_API_KEY — see ~/workspace/terminal-3/src/t3n.js)

```js
// tenant.contracts.register({ tail: 'brankaskoin-vault', version: '0.1.0', wasm })
// → { name, contract_id }. Then create the private maps z:<tid>:vault and
// z:<tid>:secrets, readers/writers = { only: [contract_id] }.
// See src/t3n.js registerVaultContract + seedExchangeKey.
```

## HMAC — answered in stage 2 (Binance only)

There are NO `{{secret.*}}` placeholders: `http-with-placeholders`
resolves only `{{profile.<field>}}` markers, and the host `signing`
interface cannot HMAC with an arbitrary secret. So this contract signs
in-contract: `kv_store::get` reads the key + secret from `z:<tid>:secrets`,
`logic::hmac_sha256_hex` (pure-Rust `hmac` + `sha2`, RFC 4231-verified)
signs `timestamp=<cluster-ms>&recvWindow=60000`, and the hex signature is
appended to `GET /api/v3/account` with the key in the `X-MBX-APIKEY`
header. Only Binance is supported — Indodax (HMAC-SHA512) and Tokocrypto
were dropped in stage 2 because their exact signing schemes were never
verified from an authoritative source.

## Host: Binance Spot Test Network (v0.2.0)

The balance endpoint host is `https://testnet.binance.vision`
(`BINANCE_API_BASE` in `src/lib.rs`), so the vault is exercised with a
worthless testnet key. Production is a one-constant switch to
`https://api.binance.com` — flip it and re-register as a new version when
the deployment moves to real funds. Never seed a production key into a
testnet build, or vice versa. v0.1.0 (production host) stays registered
as contract id 1224; v0.2.0 is the testnet build.

## Prices: CMC Keyless listings/latest (v0.3.0)

`fetch_prices` reads the Keyless `listings/latest` endpoint (v1, limit
500, `convert=IDR`) — NOT `quotes/latest`, which stopped answering
keyless calls in ~Dec 2026 (error_code 1005, API key required; the v3
path was wrong for keyless anyway). Listings are market-cap sorted, so
the parser (`logic::parse_listings_prices`) takes the FIRST row per
requested symbol (same-symbol junk tokens sit further down) and retries
up to 3 times on a non-200, an error status, or an unparsable page —
the keyless endpoint flakes per-request. A symbol missing from the page
is left unpriced, not an error. v0.2.0 (contract id 1225) is the
testnet build with the dead quotes source; v0.3.0 is the listings fix.

## License

MIT — see the repo root.
