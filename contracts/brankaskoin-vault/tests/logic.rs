//! Tests for the pure vault logic. Run with `cargo test` on a machine with a
//! Rust toolchain — NOT run on the stage-1 VM (no Rust toolchain there).
//! These mirror the JavaScript tests in ~/workspace/terminal-3/test/.

use brankaskoin_vault::logic::*;

fn seal() -> KeySeal {
    KeySeal {
        exchange: "binance".to_string(),
        key_fingerprint: "0123456789abcdef".to_string(),
        secret_ref: "secrets:exchange-api-key:binance:0123456789abcdef".to_string(),
        read_only: true,
    }
}

#[test]
fn seal_round_trips_through_json() {
    let s = seal();
    let bytes = serde_json::to_vec(&s).unwrap();
    let back: KeySeal = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(s, back);
    // The serialised seal contains no raw key field by construction.
    let text = String::from_utf8(bytes).unwrap();
    assert!(!text.contains("apiKey"));
    assert!(!text.contains("rawKey"));
}

#[test]
fn parse_seal_rejects_unknown_exchange() {
    let bad = br#"{"seal":{"exchange":"kraken","key_fingerprint":"0123456789abcdef","secret_ref":"secrets:exchange-api-key:kraken:0123456789abcdef","read_only":true}}"#;
    assert!(parse_seal(bad).is_err());
}

#[test]
fn parse_seal_rejects_mismatched_secret_ref() {
    let bad = br#"{"seal":{"exchange":"binance","key_fingerprint":"0123456789abcdef","secret_ref":"secrets:something-else","read_only":true}}"#;
    assert!(parse_seal(bad).is_err());
}

#[test]
fn parse_seal_rejects_writable_keys() {
    let bad = br#"{"seal":{"exchange":"binance","key_fingerprint":"0123456789abcdef","secret_ref":"secrets:exchange-api-key:binance:0123456789abcdef","read_only":false}}"#;
    assert!(parse_seal(bad).is_err());
}

#[test]
fn self_only_key_refuses_delegated_calls() {
    let did = b"did:t3n:alice";
    assert!(self_only_key(Some(did), true).is_err());
    assert!(self_only_key(Some(did), false).is_ok());
    assert!(self_only_key(None, false).is_err());
}

#[test]
fn aggregates_match_the_js_reference_numbers() {
    let balances = vec![
        Balance { symbol: "BTC".to_string(), amount: 0.05 },
        Balance { symbol: "ETH".to_string(), amount: 1.2 },
        Balance { symbol: "SOL".to_string(), amount: 25.0 },
        Balance { symbol: "USDT".to_string(), amount: 500.0 },
    ];
    let prices = vec![
        Price { symbol: "BTC".to_string(), price_idr: 1_095_072_561.0, change_24h: Some(1.1) },
        Price { symbol: "ETH".to_string(), price_idr: 36_500_000.0, change_24h: Some(-0.8) },
        Price { symbol: "SOL".to_string(), price_idr: 2_850_000.0, change_24h: Some(3.2) },
        Price { symbol: "USDT".to_string(), price_idr: 16_450.0, change_24h: Some(0.0) },
    ];
    let totals = compute_aggregates(&balances, &prices);
    assert_eq!(totals.total_idr, 178_028_628);
    assert_eq!(totals.assets[0].symbol, "SOL"); // biggest first
    assert!(totals.unpriced.is_empty());
    let pct = totals.total_change_24h_pct.unwrap();
    assert!((pct - 1.40).abs() < 0.05);
}

#[test]
fn aggregates_skip_unpriced_and_negative_amounts() {
    let balances = vec![
        Balance { symbol: "BTC".to_string(), amount: 1.0 },
        Balance { symbol: "XYZ".to_string(), amount: 10.0 },
        Balance { symbol: "ETH".to_string(), amount: -1.0 },
    ];
    let prices = vec![Price { symbol: "BTC".to_string(), price_idr: 1_095_072_561.0, change_24h: None }];
    let totals = compute_aggregates(&balances, &prices);
    assert_eq!(totals.total_idr, 1_095_072_561);
    assert_eq!(totals.unpriced, vec!["XYZ".to_string()]);
    assert_eq!(totals.total_change_24h_pct, None);
}

#[test]
fn listings_parse_filters_by_symbol_and_takes_first_match() {
    // Listings are market-cap sorted: the first BTC row is the real one,
    // the second is a same-symbol junk token further down the list.
    let page = br#"{"status":{"error_code":0},"data":[
        {"symbol":"BTC","quote":{"IDR":{"price":1084194483.0,"percent_change_24h":-1.5}}},
        {"symbol":"BTC","quote":{"IDR":{"price":1.0,"percent_change_24h":0.0}}},
        {"symbol":"ETH","quote":{"IDR":{"price":36500000.0,"percent_change_24h":-0.8}}},
        {"symbol":"DOGE","quote":{"IDR":{"price":2400.0,"percent_change_24h":2.0}}}
    ]}"#;
    let symbols = vec!["BTC".to_string(), "DOGE".to_string()];
    let prices = parse_listings_prices(page, &symbols).unwrap();
    assert_eq!(prices.len(), 2);
    assert_eq!(prices[0].symbol, "BTC");
    assert_eq!(prices[0].price_idr, 1_084_194_483.0); // largest-cap BTC, not the junk row
    assert_eq!(prices[0].change_24h, Some(-1.5));
    assert_eq!(prices[1].symbol, "DOGE");
    // A symbol absent from the page is left unpriced, not an error.
    let symbols = vec!["BTC".to_string(), "XYZ".to_string()];
    let prices = parse_listings_prices(page, &symbols).unwrap();
    assert_eq!(prices.len(), 1);
}

#[test]
fn listings_parse_rejects_error_status_and_missing_data() {
    // The flaky keyless endpoint sometimes answers with a status-only
    // error body — the caller retries on None.
    let err = br#"{"status":{"error_code":1005,"error_message":"An API Key is required for this call"},"data":null}"#;
    assert!(parse_listings_prices(err, &["BTC".to_string()]).is_none());
    let empty = br#"{"status":{"error_code":0}}"#;
    assert!(parse_listings_prices(empty, &["BTC".to_string()]).is_none());
    let garbage = b"not json at all";
    assert!(parse_listings_prices(garbage, &["BTC".to_string()]).is_none());
}

#[test]
fn hmac_sha256_matches_rfc_4231_test_case_2() {
    // RFC 4231 Test Case 2: key = 0x0b * 20, data = "Hi There".
    let key = [0x0bu8; 20];
    let got = hmac_sha256_hex(&key, b"Hi There");
    assert_eq!(got, "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
}

#[test]
fn secret_entry_names_derive_from_seal_fields() {
    assert_eq!(key_entry_name("binance", "0123456789abcdef"), "exchange-api-key:binance:0123456789abcdef");
    assert_eq!(secret_entry_name("binance", "0123456789abcdef"), "exchange-api-secret:binance:0123456789abcdef");
    // The seal's secret_ref is exactly the key entry under `secrets:`.
    let s = seal();
    assert_eq!(s.secret_ref, format!("secrets:{}", key_entry_name(&s.exchange, &s.key_fingerprint)));
}

#[test]
fn balances_reply_shape_has_no_prices() {
    let balances = vec![
        Balance { symbol: "BTC".to_string(), amount: 0.05 },
        Balance { symbol: "ETH".to_string(), amount: 1.2 },
    ];
    let reply = balances_reply(&seal(), &balances);
    assert_eq!(reply["exchange"], "binance");
    assert_eq!(reply["key_fingerprint"], "0123456789abcdef");
    assert_eq!(reply["custom"]["vault_op"], "balances");
    // No price or aggregate fields of any kind on this path.
    assert!(reply.get("total_idr").is_none());
    assert!(reply.get("total_change_24h_pct").is_none());
    assert!(reply.get("unpriced").is_none());
    let assets = reply["assets"].as_array().unwrap();
    assert_eq!(assets.len(), 2);
    assert_eq!(assets[0]["symbol"], "BTC");
    assert_eq!(assets[0]["amount"], 0.05);
    assert!(assets[0].get("price_idr").is_none());
    assert!(assets[0].get("value_idr").is_none());
    assert_eq!(assets[1]["symbol"], "ETH");
    assert_eq!(assets[1]["amount"], 1.2);
}

#[test]
fn check_rules_answer_booleans_only() {
    let totals = PortfolioAggregates {
        assets: vec![],
        total_idr: 178_028_628,
        total_change_24h_pct: None,
        unpriced: vec![],
    };
    let rules = Rules { has_key: Some(true), min_total_idr: Some(180_000_000) };
    let answers = evaluate(true, &totals, &rules);
    assert_eq!(answers["has_key"], true);
    assert_eq!(answers["min_total_idr"], false);
}
