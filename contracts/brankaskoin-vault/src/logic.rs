//! Pure logic for the BrankasKoin vault: seal validation, caller rules,
//! portfolio aggregation, HMAC signing, and the yes/no checks. Nothing here
//! touches the host, so it all runs under `cargo test`.
//!
//! Design rule, repeated everywhere: a raw API key NEVER appears in this
//! crate. The contract stores and returns only a seal — { exchange,
//! key_fingerprint, secret_ref } — and the key + secret live in the tenant
//! secrets map (`z:<tid>:secrets`), read back at call time with
//! kv_store::get and used to HMAC-sign the balance request INSIDE the
//! enclave (see lib.rs `fetch_balances`).
//!
//! HMAC — ANSWERED in stage 2 (docs + vendored host WIT, host:interfaces
//! @2.4.0): there are NO `{{secret.*}}` placeholders. `http-with-placeholders`
//! resolves ONLY `{{profile.<field>}}` markers; any other namespace is
//! rejected with `placeholder-denied` regardless of the manifest. The host
//! `signing` interface signs only with host-managed keys (cluster secp256k1,
//! user wallets, contract-derived P-256) — none of them is HMAC with an
//! arbitrary secret. So the contract computes HMAC-SHA256 itself, in Rust,
//! with the pure-Rust `hmac` + `sha2` crates (`hmac_sha256_hex` below,
//! verified against the RFC 4231 test vector in tests/logic.rs). The secret
//! never leaves the enclave; only the signature goes out on the wire.
//! Binance timestamp comes from `tenant_context::cluster_timestamp_secs()`
//! x 1000 — deterministic cluster time, never wall-clock.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt;

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

pub const VAULT_MAP_TAIL: &str = "vault";
pub const SECRETS_MAP_TAIL: &str = "secrets";

/// Only Binance. Its balance endpoint (`GET /api/v3/account`) authenticates
/// with HMAC-SHA256 over the secret, computed in-contract (see above).
/// Indodax (HMAC-SHA512) and Tokocrypto were dropped in stage 2: their exact
/// signing schemes were never verified from an authoritative source.
pub const SUPPORTED_EXCHANGES: [&str; 1] = ["binance"];

/// Secrets-map entry holding the exchange API key for a seal.
pub fn key_entry_name(exchange: &str, fingerprint: &str) -> String {
    format!("exchange-api-key:{exchange}:{fingerprint}")
}

/// Secrets-map entry holding the exchange API secret for a seal.
pub fn secret_entry_name(exchange: &str, fingerprint: &str) -> String {
    format!("exchange-api-secret:{exchange}:{fingerprint}")
}

/// HMAC-SHA256 of `message` under `secret`, lowercase hex. Pure function —
/// the secret is only ever the bytes the contract read from its own secrets
/// map inside the enclave.
pub fn hmac_sha256_hex(secret: &[u8], message: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).expect("HMAC accepts any key length");
    mac.update(message);
    hex::encode(mac.finalize().into_bytes())
}

/// The seal: everything the contract (and the world) may ever know about a
/// user's exchange key. No raw key field exists on purpose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct KeySeal {
    pub exchange: String,
    /// First 16 hex chars of sha256(key). Identifies the key, reveals nothing.
    pub key_fingerprint: String,
    /// Reference to the secrets-map entry, e.g.
    /// `secrets:exchange-api-key:binance:0123456789abcdef`.
    pub secret_ref: String,
    /// The key is read-only by policy: the agent may read balances, never trade.
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Balance {
    pub symbol: String,
    pub amount: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Price {
    pub symbol: String,
    /// Rupiah per 1 unit of the asset.
    pub price_idr: f64,
    /// 24h change in percent (e.g. 1.1 means +1.10%).
    pub change_24h: Option<f64>,
}

/// Reply shape for the `balances` function: raw holdings only (symbol +
/// amount), no prices. The caller (bot) prices these itself via CMC Pro.
/// Pure function — the guest `balances` in lib.rs just serialises this.
/// No `total_idr`, no `unpriced`, no price fields of any kind.
pub fn balances_reply(seal: &KeySeal, balances: &[Balance]) -> serde_json::Value {
    serde_json::json!({
        "exchange": seal.exchange,
        "key_fingerprint": seal.key_fingerprint,
        "assets": balances,
        "custom": { "vault_op": "balances" },
    })
}

/// Aggregates only. This is the entire `portfolio` return value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PortfolioAggregates {
    pub assets: Vec<AssetValue>,
    /// Whole rupiah.
    pub total_idr: i64,
    /// Weighted 24h change of the priced part, in percent. Null when unknown.
    pub total_change_24h_pct: Option<f64>,
    /// Symbols that had no price and were left out of the total.
    pub unpriced: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AssetValue {
    pub symbol: String,
    pub amount: f64,
    pub price_idr: f64,
    /// Whole rupiah.
    pub value_idr: i64,
    pub change_24h: Option<f64>,
}

/// Yes/no rules for `check`. Only the rules present are answered.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    /// True when the customer has a sealed key at all.
    pub has_key: Option<bool>,
    /// True when the portfolio total is at least this many rupiah.
    pub min_total_idr: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StoreInput {
    pub seal: KeySeal,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CheckInput {
    pub rules: Rules,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    NoCallingUser,
    DelegatedCallerNotAllowed,
    InvalidInput(String),
    InvalidSeal(String),
    InvalidRules(String),
    NoRecord,
    CorruptRecord,
    Upstream(String),
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            // None of these messages ever names a value — only a field.
            Self::NoCallingUser => f.write_str("no calling user: call this contract through an authenticated T3N session"),
            Self::DelegatedCallerNotAllowed => f.write_str("only the customer can do this for themselves; an agent cannot"),
            Self::InvalidInput(e) => write!(f, "invalid input: {e}"),
            Self::InvalidSeal(e) => write!(f, "invalid seal: {e}"),
            Self::InvalidRules(e) => write!(f, "invalid rules: {e}"),
            Self::NoRecord => f.write_str("no sealed key stored for this customer"),
            Self::CorruptRecord => f.write_str("stored seal could not be read"),
            Self::Upstream(e) => write!(f, "upstream request failed: {e}"),
        }
    }
}

/// `store` and `forget`: only the customer, acting for themselves.
pub fn self_only_key(calling_user: Option<&[u8]>, is_delegated: bool) -> Result<Vec<u8>, VaultError> {
    let user = calling_user.ok_or(VaultError::NoCallingUser)?;
    if is_delegated {
        return Err(VaultError::DelegatedCallerNotAllowed);
    }
    Ok(record_key(user))
}

/// `portfolio` and `check`: the customer, or an agent they granted. On a
/// delegated call the host sets `calling-user-did` to the customer, so the
/// agent can only ever reach the record of whoever granted it.
pub fn subject_key(calling_user: Option<&[u8]>) -> Result<Vec<u8>, VaultError> {
    calling_user.map(record_key).ok_or(VaultError::NoCallingUser)
}

pub fn record_key(did: &[u8]) -> Vec<u8> {
    hex::encode(did).into_bytes()
}

pub fn parse_seal(bytes: &[u8]) -> Result<KeySeal, VaultError> {
    // serde's message can quote the offending value, so it is not passed on.
    let input: StoreInput = serde_json::from_slice(bytes)
        .map_err(|e| VaultError::InvalidSeal(format!("not a seal (line {}, column {})", e.line(), e.column())))?;
    validate_seal(&input.seal)?;
    Ok(input.seal)
}

fn validate_seal(seal: &KeySeal) -> Result<(), VaultError> {
    let exchange = seal.exchange.to_lowercase();
    if !SUPPORTED_EXCHANGES.contains(&exchange.as_str()) {
        return Err(VaultError::InvalidSeal(format!(
            "exchange must be one of: {}",
            SUPPORTED_EXCHANGES.join(", ")
        )));
    }
    if seal.key_fingerprint.len() != 16
        || !seal.key_fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(VaultError::InvalidSeal(
            "key_fingerprint must be 16 hex characters".to_string(),
        ));
    }
    let want_ref = format!("secrets:{}", key_entry_name(&exchange, &seal.key_fingerprint));
    if seal.secret_ref != want_ref {
        return Err(VaultError::InvalidSeal(
            "secret_ref does not match the exchange and fingerprint".to_string(),
        ));
    }
    if !seal.read_only {
        return Err(VaultError::InvalidSeal(
            "read_only must be true: the sealed key may read balances, never trade".to_string(),
        ));
    }
    Ok(())
}

pub fn parse_rules(bytes: &[u8]) -> Result<Rules, VaultError> {
    let input: CheckInput = serde_json::from_slice(bytes)
        .map_err(|e| VaultError::InvalidInput(format!("not a check input (line {}, column {})", e.line(), e.column())))?;
    if input.rules.has_key == Some(false) {
        return Err(VaultError::InvalidRules(
            "has_key accepts only true; leave it out to skip it".to_string(),
        ));
    }
    if input.rules == Rules::default() {
        return Err(VaultError::InvalidRules("ask at least one rule".to_string()));
    }
    Ok(input.rules)
}

/// Parse a CMC Keyless `listings/latest` payload into IDR prices for the
/// requested symbols. Pure function — no I/O, runs under `cargo test`.
///
/// Listings shape: `{ "status": { "error_code": 0, ... }, "data": [
/// { "symbol": "BTC", "quote": { "IDR": { "price": ..., "percent_change_24h": ... } } }, ... ] }`,
/// sorted by market cap descending. Only the FIRST row per symbol is used
/// (same-symbol junk tokens sit further down the list), and only symbols
/// in `symbols` are returned. Returns `None` when the payload is not a
/// usable listings page (error status, missing `data`), so the caller can
/// retry; a usable page that simply lacks a symbol leaves that symbol
/// unpriced, not an error.
pub fn parse_listings_prices(payload: &[u8], symbols: &[String]) -> Option<Vec<Price>> {
    let v: serde_json::Value = serde_json::from_slice(payload).ok()?;
    if let Some(code) = v.get("status").and_then(|s| s.get("error_code")).and_then(|n| n.as_i64()) {
        if code != 0 {
            return None;
        }
    }
    let data = v.get("data")?.as_array()?;
    let mut out = Vec::new();
    for want in symbols {
        let want_up = want.to_uppercase();
        let Some(coin) = data.iter().find(|c| {
            c.get("symbol")
                .and_then(|s| s.as_str())
                .map(|s| s.eq_ignore_ascii_case(&want_up))
                .unwrap_or(false)
        }) else {
            continue;
        };
        if let Some(price) = coin_price(&want_up, coin) {
            out.push(price);
        }
    }
    Some(out)
}

/// One coin's IDR price from a CMC `quote` object (`{"IDR": {...}}`) or
/// array form (`[{"symbol": "IDR", ...}]`). Shared by the listings parser
/// and the legacy quotes parser.
pub fn coin_price(symbol: &str, coin: &serde_json::Value) -> Option<Price> {
    let quotes = coin.get("quote")?;
    let idr = if let Some(arr) = quotes.as_array() {
        arr.iter().find(|q| q.get("symbol").and_then(|s| s.as_str()) == Some("IDR"))?
    } else {
        quotes.get("IDR")?
    };
    let price_idr = idr.get("price")?.as_f64()?;
    let change_24h = idr.get("percent_change_24h").and_then(|n| n.as_f64());
    Some(Price { symbol: symbol.to_uppercase(), price_idr, change_24h })
}

/// Pure aggregation: balances + prices -> aggregates. No I/O, no secrets.
pub fn compute_aggregates(balances: &[Balance], prices: &[Price]) -> PortfolioAggregates {
    let price_of = |symbol: &str| prices.iter().find(|p| p.symbol.eq_ignore_ascii_case(symbol));
    let mut assets = Vec::new();
    let mut unpriced = Vec::new();
    let mut total_idr: i64 = 0;
    let mut prev_total: f64 = 0.0;

    for b in balances {
        if b.amount < 0.0 || !b.amount.is_finite() {
            continue;
        }
        let symbol = b.symbol.to_uppercase();
        let Some(price) = price_of(&symbol) else {
            unpriced.push(symbol);
            continue;
        };
        if !(price.price_idr > 0.0) || !price.price_idr.is_finite() {
            unpriced.push(symbol);
            continue;
        }
        let value_idr = (b.amount * price.price_idr).round() as i64;
        assets.push(AssetValue {
            symbol,
            amount: b.amount,
            price_idr: price.price_idr,
            value_idr,
            change_24h: price.change_24h,
        });
        total_idr += value_idr;
        if let Some(pct) = price.change_24h {
            prev_total += value_idr as f64 / (1.0 + pct / 100.0);
        }
    }

    assets.sort_by(|a, b| b.value_idr.cmp(&a.value_idr));
    let total_change_24h_pct = if prev_total > 0.0 && total_idr > 0 {
        Some((total_idr as f64 - prev_total) / prev_total * 100.0)
    } else {
        None
    };
    PortfolioAggregates { assets, total_idr, total_change_24h_pct, unpriced }
}

/// One boolean per rule asked, keyed by the rule's name. Never a value.
pub fn evaluate(
    has_seal: bool,
    totals: &PortfolioAggregates,
    rules: &Rules,
) -> BTreeMap<&'static str, bool> {
    let mut out = BTreeMap::new();
    if rules.has_key.is_some() {
        out.insert("has_key", has_seal);
    }
    if let Some(min) = rules.min_total_idr {
        out.insert("min_total_idr", totals.total_idr >= min);
    }
    out
}
