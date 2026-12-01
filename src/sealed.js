/**
 * Sealed exchange keys — BrankasKoin.
 *
 * THE RULE (enforced by this module and tested in test/run-tests.mjs):
 * a raw exchange API key is NEVER stored, logged, returned, or sent by
 * this codebase. What moves around is only a *seal*: a fingerprint plus a
 * reference to where the key lives.
 *
 * Production flow (T3N, per the official ADK docs):
 *   1. The user seeds their exchange API key into their tenant secrets map
 *      `z:<tid>:secrets` from their own device
 *      (`tenant.maps.entrySet`, see src/t3n.js `seedExchangeKey`).
 *   2. The BrankasKoin contract stores only a seal record in
 *      `z:<tid>:vault`: { exchange, key_fingerprint, secret_ref }.
 *   3. When the portfolio is computed, the contract reads the key AND the
 *      secret back from `z:<tid>:secrets` with kv_store::get and HMAC-SHA256
 *      signs the Binance balance request INSIDE the enclave (see
 *      contracts/brankaskoin-vault/src/lib.rs). There are NO {{secret.*}}
 *      placeholders — http-with-placeholders resolves only {{profile.*}}
 *      markers; any other namespace is rejected with placeholder-denied.
 *      Only Binance is supported: its balance endpoint needs HMAC-SHA256
 *      over the secret, which the contract computes with pure-Rust hmac +
 *      sha2 crates. Indodax (HMAC-SHA512) and Tokocrypto were dropped in
 *      stage 2 — their exact signing schemes were never verified from an
 *      authoritative source, and one verified venue beats three guessed ones.
 *   4. Only aggregates (total value, per-asset values, alerts) leave the
 *      enclave. The model never sees the key.
 *
 * Local demo flow (this VM has no TEE and no T3N API key):
 *   `createLocalVault()` is an in-memory stand-in with the SAME interface
 *   and the SAME rule (it stores fingerprints + refs only). It is clearly
 *   labelled NOT A TEE and must never be mistaken for one. It exists so the
 *   agent logic, the bot, and the demo can be tested end-to-end.
 */

import { createHash } from 'node:crypto';

export class SealedKeyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SealedKeyError';
  }
}

export class T3nNotConfigured extends Error {
  constructor(message) {
    super(message);
    this.name = 'T3nNotConfigured';
  }
}

/** First 16 hex chars of sha256(key) — identifies a key without revealing it. */
export function fingerprintKey(rawKey) {
  if (typeof rawKey !== 'string' || rawKey.length === 0) {
    throw new SealedKeyError('Kunci API kosong.');
  }
  return createHash('sha256').update(rawKey, 'utf8').digest('hex').slice(0, 16);
}

/** Replace every occurrence of a secret value with [RAHASIA]. */
export function scrubSecrets(text, secrets) {
  let out = String(text ?? '');
  for (const s of secrets ?? []) {
    if (typeof s === 'string' && s.length >= 8) out = out.split(s).join('[RAHASIA]');
  }
  return out;
}

/** True when the value looks like it could be a pasted API key. Used to refuse it. */
export function looksLikeApiKey(text) {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  // Long opaque token, or an explicit key= assignment.
  return t.length >= 32 && /^[A-Za-z0-9_\-+/=]+$/.test(t);
}

/**
 * Only Binance. Its balance endpoint is HMAC-SHA256-signed in-contract
 * (see contracts/brankaskoin-vault/src/lib.rs). Indodax / Tokocrypto were
 * dropped in stage 2: their signing schemes were never verified from an
 * authoritative source.
 */
export const SUPPORTED_EXCHANGES = ['binance'];

export function validateExchange(exchange) {
  const e = String(exchange ?? '').toLowerCase();
  if (!SUPPORTED_EXCHANGES.includes(e)) {
    throw new SealedKeyError(
      `Exchange "${exchange}" belum didukung. Yang didukung: ${SUPPORTED_EXCHANGES.join(', ')}.`,
    );
  }
  return e;
}

/**
 * A seal record — the ONLY thing about a key that this codebase ever stores
 * or returns: which exchange, the fingerprint, and where the secret lives.
 * No raw key, ever.
 */
export function makeSeal({ userDid, exchange, fingerprint }) {
  const ex = validateExchange(exchange);
  if (!/^[0-9a-f]{16}$/.test(fingerprint ?? '')) {
    throw new SealedKeyError('Fingerprint kunci tidak valid.');
  }
  return {
    userDid,
    exchange: ex,
    keyFingerprint: fingerprint,
    // Reference to the secrets-map entry. The value lives in T3N, not here.
    secretRef: `secrets:exchange-api-key:${ex}:${fingerprint}`,
    readOnly: true,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Local TEST-ONLY vault. In-memory, same interface as the T3N vault, same
 * rule (fingerprints + refs only). NOT A TEE. For the local demo and tests.
 */
export function createLocalVault() {
  const seals = new Map(); // userDid -> seal
  return {
    kind: 'local-test-only-NOT-A-TEE',
    async storeSeal(seal) {
      if (!seal || typeof seal !== 'object' || !seal.userDid || !seal.keyFingerprint) {
        throw new SealedKeyError('Seal tidak valid.');
      }
      seals.set(seal.userDid, { ...seal });
      return { stored: true, keyFingerprint: seal.keyFingerprint };
    },
    async getSeal(userDid) {
      return seals.get(userDid) ?? null;
    },
    async forgetSeal(userDid) {
      return seals.delete(userDid);
    },
  };
}

/**
 * T3N vault wrapper. Every method throws T3nNotConfigured until a live T3N
 * client is attached via attach(). This module never imports
 * @terminal3/t3n-sdk at the top level — the SDK is loaded lazily inside
 * src/t3n.js `connectT3n()`, which is never called by the demo or the tests.
 */
export function createT3nVault() {
  let client = null;
  return {
    kind: 't3n',
    attach(liveClient) {
      client = liveClient;
    },
    _requireClient() {
      if (!client) {
        throw new T3nNotConfigured(
          'Vault T3N belum terhubung. Butuh T3N_API_KEY dari halaman claim Terminal 3 ' +
            '(https://www.terminal3.io/claim-page) dan koneksi ke testnet T3N — lihat src/t3n.js.',
        );
      }
      return client;
    },
    async storeSeal(seal) {
      const c = this._requireClient();
      return c.storeSeal(seal);
    },
    async getSeal(userDid) {
      const c = this._requireClient();
      return c.getSeal(userDid);
    },
    async forgetSeal(userDid) {
      const c = this._requireClient();
      return c.forgetSeal(userDid);
    },
  };
}
