//! `z:<tenant>:vault` — BrankasKoin's sealed exchange-key vault.
//!
//! The customer seals their exchange API key: the raw key AND secret are
//! seeded into `z:<tid>:secrets` from their own device (see src/t3n.js
//! `seedExchangeKey`) and this contract stores only a seal — { exchange,
//! key_fingerprint, secret_ref }. When `portfolio` runs, the contract reads
//! the key + secret back from `z:<tid>:secrets` with kv_store::get and
//! HMAC-SHA256 signs the Binance balance request INSIDE the enclave
//! (`fetch_balances`). The WASM never holds the plaintext key outside the
//! enclave, and only aggregates (per-asset IDR values + total) are returned.
//!
//! There are NO `{{secret.*}}` placeholders: `http-with-placeholders`
//! resolves ONLY `{{profile.<field>}}` markers; any other namespace is
//! rejected with `placeholder-denied`. The host `signing` interface cannot
//! HMAC with an arbitrary secret either, so signing is done in-contract
//! with pure-Rust `hmac` + `sha2` (see logic::hmac_sha256_hex).
//!
//! Maps (create them before first use; read/write for this contract only):
//! - `vault`: `hex(customer DID)` → the customer's KeySeal as JSON.
//! - `secrets`: `exchange-api-key:<ex>:<fp>` / `exchange-api-secret:<ex>:<fp>`
//!   → the raw key / secret (control-plane writes only; the contract reads).
//!
//! BUILD STATUS (stage 2): `cargo test` passes on this VM; the WASM
//! component builds with `cargo build --target wasm32-wasip2 --release`
//! against the transcribed `wit/deps/` (see wit/README.md). v1 (0.1.0,
//! production `api.binance.com`) was REGISTERED on T3N testnet 1 Dec 2026
//! (contract id 1224) via email-OTP login; v2 (0.2.0) retargets the balance
//! host to the Binance Spot Test Network (`testnet.binance.vision`, see
//! `BINANCE_API_BASE`) so it can be exercised with a worthless testnet key.
//! v3 (0.3.0) fixes the price source: `quotes/latest` is dead keyless
//! (needs an API key since ~Dec 2026), so `fetch_prices` now reads the
//! keyless `listings/latest` endpoint (limit 500, convert=IDR) with up to
//! 3 retries, first-match-per-symbol dedupe (see `logic::parse_listings_prices`).
//! v4 (0.4.0) adds `balances`: raw holdings only (symbol + amount), no
//! price fetch and no CMC call — the bot prices holdings itself via CMC Pro
//! on Vercel, so /portofolio works even when the keyless price source is
//! rate-limited (HTTP 429, verified live 1 Des 2026; `portfolio`'s retries
//! then burn the call's fuel budget -> HTTP 400 fuel_exhausted).

extern crate alloc;

pub mod logic;

#[cfg(target_arch = "wasm32")]
mod guest {
    use alloc::format;
    use alloc::string::{String, ToString};
    use alloc::vec::Vec;

    use serde_json::json;

    use super::logic::{self, KeySeal, VaultError};

    wit_bindgen::generate!({
        world: "brankaskoin-vault",
        path: "wit",
        generate_all,
    });

    use exports::z::brankaskoin_vault::contracts::{GenericInput, Guest};
    use host::interfaces::{http_with_placeholders as hwp, kv_store, logging};
    use host::tenant::tenant_context;

    /// CoinMarketCap Keyless listings endpoint (no auth needed) for IDR prices.
    ///
    /// `quotes/latest` is DEAD keyless since ~Dec 2026: it now requires an
    /// API key (error_code 1005, verified live 1 Dec 2026), and the v3 path
    /// used here was wrong anyway (keyless is v1). `listings/latest` still
    /// answers keyless (verified live 1 Dec 2026: 200 with BTC + IDR price)
    /// but flakes per-request, so `fetch_prices` retries up to 3 times.
    const CMC_LISTINGS_URL: &str =
        "https://pro-api.coinmarketcap.com/public-api/v1/cryptocurrency/listings/latest";
    const CMC_LISTINGS_LIMIT: u32 = 500;
    const PRICE_MAX_ATTEMPTS: u32 = 3;

    /// Binance balance-endpoint host. TESTNET for now
    /// (`https://testnet.binance.vision`) so the vault can be exercised with
    /// a worthless testnet key. PRODUCTION is a one-constant switch:
    /// `https://api.binance.com` — flip this and re-register as a new
    /// version when the deployment moves to real funds (never seed a
    /// production key into a testnet build, or vice versa).
    const BINANCE_API_BASE: &str = "https://testnet.binance.vision";

    fn vault_map() -> String {
        format!("z:{}:{}", hex::encode(tenant_context::tenant_did()), logic::VAULT_MAP_TAIL)
    }

    fn secrets_map() -> String {
        format!("z:{}:{}", hex::encode(tenant_context::tenant_did()), logic::SECRETS_MAP_TAIL)
    }

    fn input(req: &GenericInput) -> Result<&[u8], String> {
        req.input.as_deref().ok_or_else(|| VaultError::InvalidInput("missing input".to_string()).to_string())
    }

    fn reply(value: serde_json::Value) -> Result<Vec<u8>, String> {
        serde_json::to_vec(&value).map_err(|e| e.to_string())
    }

    fn http_error(e: hwp::HttpError) -> String {
        // The typed error never carries a resolved value — safe to surface.
        format!("upstream request failed: {e:?}")
    }

    /// Read one secrets-map entry. The bytes live in enclave memory only;
    /// this function never logs or returns them.
    fn read_secret(key: &str) -> Result<Vec<u8>, String> {
        kv_store::get(&secrets_map(), key.as_bytes())?
            .ok_or_else(|| VaultError::Upstream(format!("secrets map has no entry for {key}")).to_string())
    }

    /// GET the exchange's balances endpoint, HMAC-signed inside the enclave.
    ///
    /// Binance scheme (only supported exchange): the key goes in the
    /// `X-MBX-APIKEY` header; the query `timestamp=<ms>&recvWindow=60000`
    /// is signed with HMAC-SHA256 under the secret, and the hex signature
    /// is appended as `&signature=<hex>`. The timestamp is deterministic
    /// cluster time (`cluster_timestamp_secs() * 1000`), never wall-clock.
    /// The secret is read from `z:<tid>:secrets` and never leaves the
    /// enclave except as the signature on the wire to Binance over TLS.
    /// Outbound HTTP is authorized by the CALLING USER, not the contract:
    /// egress is resolved from the caller's grant — a direct self-call
    /// needs a self-grant (grantee = the member's own DID) listing the
    /// balance host (`testnet.binance.vision`, see `BINANCE_API_BASE`
    /// above) in `allowed_hosts`, or the host denies the call with
    /// `host/http.egress_denied` (see `grantSelfEgress` in src/t3n.js).
    fn fetch_balances(seal: &KeySeal) -> Result<Vec<logic::Balance>, String> {
        if seal.exchange.as_str() != "binance" {
            return Err(VaultError::InvalidSeal(format!("unsupported exchange: {}", seal.exchange)).to_string());
        }
        let api_key = read_secret(&logic::key_entry_name(&seal.exchange, &seal.key_fingerprint))?;
        let api_secret = read_secret(&logic::secret_entry_name(&seal.exchange, &seal.key_fingerprint))?;
        let timestamp_ms = tenant_context::cluster_timestamp_secs() * 1000;
        let query = format!("timestamp={timestamp_ms}&recvWindow=60000");
        let signature = logic::hmac_sha256_hex(&api_secret, query.as_bytes());
        let url = format!("{BINANCE_API_BASE}/api/v3/account?{query}&signature={signature}");
        let resp = hwp::call(&hwp::Request {
            method: hwp::Verb::Get,
            url,
            headers: Some(alloc::vec![(
                "X-MBX-APIKEY".to_string(),
                String::from_utf8(api_key).map_err(|_| VaultError::Upstream("stored api key is not valid UTF-8".to_string()).to_string())?,
            )]),
            payload: None,
        })
        .map_err(http_error)?;
        if resp.code != 200 {
            return Err(VaultError::Upstream(format!("exchange returned HTTP {}", resp.code)).to_string());
        }
        // Binance shape: { "balances": [{ "asset": "BTC", "free": "0.05", "locked": "0" }] }.
        // Parse defensively and keep only positive balances; anything else
        // fails closed with an error that names no values.
        parse_balances(&resp.payload).ok_or_else(|| VaultError::Upstream("could not read exchange balances".to_string()).to_string())
    }

    fn parse_balances(payload: &[u8]) -> Option<Vec<logic::Balance>> {
        let v: serde_json::Value = serde_json::from_slice(payload).ok()?;
        let mut out = Vec::new();
        // Binance-style: { "balances": [{ "asset": "BTC", "free": "0.05", "locked": "0" }] }
        if let Some(arr) = v.get("balances").and_then(|b| b.as_array()) {
            for row in arr {
                let symbol = row.get("asset").and_then(|s| s.as_str())?;
                let free: f64 = row.get("free").and_then(|n| n.as_str()).and_then(|s| s.parse().ok()).unwrap_or(0.0);
                let locked: f64 = row.get("locked").and_then(|n| n.as_str()).and_then(|s| s.parse().ok()).unwrap_or(0.0);
                if free + locked > 0.0 {
                    out.push(logic::Balance { symbol: symbol.to_string(), amount: free + locked });
                }
            }
            return Some(out);
        }
        // Generic: { "BTC": 0.05, "ETH": 1.2 }
        if let Some(obj) = v.as_object() {
            for (symbol, amount) in obj {
                if let Some(n) = amount.as_f64() {
                    if n > 0.0 {
                        out.push(logic::Balance { symbol: symbol.clone(), amount: n });
                    }
                }
            }
            if !out.is_empty() {
                return Some(out);
            }
        }
        None
    }

    /// IDR prices from CMC Keyless listings (no secret needed, no placeholder).
    ///
    /// Retries up to 3 times on non-200, an error status, or an unparsable
    /// page — the keyless endpoint flakes per-request. A usable page that
    /// simply lacks a symbol leaves that symbol unpriced (handled downstream
    /// by `compute_aggregates`), not an error.
    fn fetch_prices(symbols: &[String]) -> Result<Vec<logic::Price>, String> {
        if symbols.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!("{CMC_LISTINGS_URL}?limit={CMC_LISTINGS_LIMIT}&convert=IDR");
        let mut last_err = VaultError::Upstream("price source unavailable".to_string()).to_string();
        for _ in 0..PRICE_MAX_ATTEMPTS {
            match hwp::call(&hwp::Request {
                method: hwp::Verb::Get,
                url: url.clone(),
                headers: None,
                payload: None,
            }) {
                Ok(resp) if resp.code == 200 => {
                    if let Some(prices) = logic::parse_listings_prices(&resp.payload, symbols) {
                        return Ok(prices);
                    }
                    last_err = VaultError::Upstream("could not read prices".to_string()).to_string();
                }
                Ok(resp) => {
                    last_err =
                        VaultError::Upstream(format!("price source returned HTTP {}", resp.code)).to_string();
                }
                Err(e) => {
                    last_err = http_error(e);
                }
            }
        }
        Err(last_err)
    }

    struct Component;

    impl Guest for Component {
        fn store(req: GenericInput) -> Result<Vec<u8>, String> {
            let key = logic::self_only_key(tenant_context::calling_user_did().as_deref(), tenant_context::is_delegated())
                .map_err(|e| e.to_string())?;
            let seal = logic::parse_seal(input(&req)?).map_err(|e| e.to_string())?;
            let bytes = serde_json::to_vec(&seal).map_err(|e| e.to_string())?;
            kv_store::put(&vault_map(), &key, &bytes)?;
            // Never log a value, only that something happened.
            logging::info("store: exchange key sealed")?;
            reply(json!({ "stored": true, "key_fingerprint": seal.key_fingerprint, "custom": { "vault_op": "store" } }))
        }

        fn portfolio(req: GenericInput) -> Result<Vec<u8>, String> {
            let _ = req;
            let key = logic::subject_key(tenant_context::calling_user_did().as_deref()).map_err(|e| e.to_string())?;
            let bytes = kv_store::get(&vault_map(), &key)?.ok_or_else(|| VaultError::NoRecord.to_string())?;
            let seal: KeySeal =
                serde_json::from_slice(&bytes).map_err(|_| VaultError::CorruptRecord.to_string())?;
            let balances = fetch_balances(&seal)?;
            let symbols: Vec<String> = balances.iter().map(|b| b.symbol.to_uppercase()).collect();
            let prices = fetch_prices(&symbols)?;
            let totals = logic::compute_aggregates(&balances, &prices);
            logging::info("portfolio: aggregates computed")?;
            reply(json!({
                "exchange": seal.exchange,
                "key_fingerprint": seal.key_fingerprint,
                "assets": totals.assets,
                "total_idr": totals.total_idr,
                "total_change_24h_pct": totals.total_change_24h_pct,
                "unpriced": totals.unpriced,
                "custom": { "vault_op": "portfolio" },
            }))
        }

        fn balances(req: GenericInput) -> Result<Vec<u8>, String> {
            let _ = req;
            let key = logic::subject_key(tenant_context::calling_user_did().as_deref()).map_err(|e| e.to_string())?;
            let bytes = kv_store::get(&vault_map(), &key)?.ok_or_else(|| VaultError::NoRecord.to_string())?;
            let seal: KeySeal =
                serde_json::from_slice(&bytes).map_err(|_| VaultError::CorruptRecord.to_string())?;
            let balances = fetch_balances(&seal)?;
            // NO price fetch, NO CMC call: the bot prices these holdings
            // itself (CMC Pro on Vercel). This is the path /portofolio uses,
            // so it keeps working when the keyless price source is
            // rate-limited (HTTP 429 -> retries -> fuel_exhausted on `portfolio`).
            logging::info("balances: holdings read (no prices)")?;
            reply(logic::balances_reply(&seal, &balances))
        }

        fn check(req: GenericInput) -> Result<Vec<u8>, String> {
            let key = logic::subject_key(tenant_context::calling_user_did().as_deref()).map_err(|e| e.to_string())?;
            let rules = logic::parse_rules(input(&req)?).map_err(|e| e.to_string())?;
            let has_seal = kv_store::get(&vault_map(), &key)?.is_some();
            // min_total_idr needs a portfolio; answer it from a fresh
            // computation when asked, otherwise from the seal alone.
            let totals = if rules.min_total_idr.is_some() {
                let bytes = kv_store::get(&vault_map(), &key)?.ok_or_else(|| VaultError::NoRecord.to_string())?;
                let seal: KeySeal =
                    serde_json::from_slice(&bytes).map_err(|_| VaultError::CorruptRecord.to_string())?;
                let balances = fetch_balances(&seal)?;
                let symbols: Vec<String> = balances.iter().map(|b| b.symbol.to_uppercase()).collect();
                let prices = fetch_prices(&symbols)?;
                logic::compute_aggregates(&balances, &prices)
            } else {
                logic::PortfolioAggregates { assets: Vec::new(), total_idr: 0, total_change_24h_pct: None, unpriced: Vec::new() }
            };
            let answers = logic::evaluate(has_seal, &totals, &rules);
            let all_passed = answers.values().all(|ok| *ok);
            reply(json!({
                "answers": answers,
                "custom": {
                    "vault_op": "check",
                    "rules_asked": answers.len().to_string(),
                    "all_passed": all_passed.to_string(),
                },
            }))
        }

        fn forget(_req: GenericInput) -> Result<Vec<u8>, String> {
            let key = logic::self_only_key(tenant_context::calling_user_did().as_deref(), tenant_context::is_delegated())
                .map_err(|e| e.to_string())?;
            let deleted = kv_store::delete(&vault_map(), &key)?;
            logging::info("forget: key seal deleted")?;
            reply(json!({ "deleted": deleted, "custom": { "vault_op": "forget" } }))
        }
    }

    export!(Component);
}
