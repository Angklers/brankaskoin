/**
 * BrankasKoin live-run part 3 — register the rebuilt WASM, set the
 * self-grant for egress, then run the live `portfolio` call (email-OTP
 * login).
 *
 * Why this exists: the v0.2.0 seed run (scripts/live-run-seed.mjs) got
 * `HttpError::EgressDenied("testnet.binance.vision")` on the portfolio
 * call. Per the official docs ("Outbound HTTP calls are authorized by the
 * user, not the contract"), a contract declares NO hosts — egress is
 * resolved from the calling user's grant, and a direct self-call's
 * `allowed_hosts` come from a self-grant (grantee = the member's own DID).
 * No self-grant existed, so the contract ran but could not dial out.
 *
 * v0.4.0 (this run): kontrak menambah fungsi `balances` — holdings
 * mentah (symbol + amount), tanpa harga dan tanpa panggilan CMC, supaya
 * /portofolio bot jalan walau sumber harga keyless dibatasi (HTTP 429 ->
 * retry -> fuel_exhausted pada `portfolio`). Skrip ini mendaftarkan
 * v0.4.0, memberi self-grant untuk portfolio + check + balances, lalu
 * memverifikasi `balances` (wajib) dan `portfolio` (best-effort — boleh
 * gagal bila CMC masih dibatasi; bukan gate). Seal + kunci testnet yang
 * sudah tersegel ada di map per-tenant dan terbawa ke versi baru.
 * If the balances call answers NoRecord anyway, the script re-seeds from
 * BINANCE_TEST_API_KEY / BINANCE_TEST_API_SECRET (env only, never logged)
 * and retries once.
 *
 * Run: `node scripts/live-run-grant.mjs` (or in background; it waits for
 * the OTP code). The email is T3N_EMAIL (default angklers@gmail.com). The
 * SDK sends the OTP email, then getOtpCode polls OTP_CODE_FILE (default
 * ~/workspace/terminal-3/.otp-code) until the user writes the code there.
 * The file is DELETED the moment the code is read.
 *
 * Steps: connectT3nOtp -> register v0.4.0 WASM -> set self-grant
 * (portfolio + check + balances; testnet.binance.vision + pro-api.coinmarketcap.com)
 * -> checkDelegation -> call `balances` (holdings only) -> call `portfolio`
 * (best-effort) -> write out/live-balances.json and update out/live-run.json.
 *
 * The OTP code is NEVER printed or logged. The Binance key/secret are NOT
 * needed here (already seeded in part 2) unless the NoRecord contingency
 * fires, in which case they come from env vars only.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  connectT3nOtp,
  createFileOtpCodeReader,
  grantSelfEgress,
  registerVaultContract,
  seedExchangeKey,
  storeSeal,
  callPortfolio,
  callBalances,
  VAULT_TAIL,
  VAULT_VERSION,
} from '../src/t3n.js';

const EMAIL = process.env.T3N_EMAIL || 'angklers@gmail.com';
const OTP_FILE =
  process.env.OTP_CODE_FILE ||
  new URL('../.otp-code', import.meta.url).pathname;

function redact(value) {
  const text = JSON.stringify(value);
  return text
    .replace(/hsurr:[A-Za-z0-9_-]+/g, 'hsurr:<redacted>')
    .replace(/0x[0-9a-fA-F]{40,}/g, (m) => (m.length > 42 ? `${m.slice(0, 10)}…<redacted>` : m));
}

console.log(JSON.stringify({ step: 'start', email: EMAIL, otpFile: OTP_FILE, version: VAULT_VERSION }));

const getOtpCode = createFileOtpCodeReader({
  path: OTP_FILE,
  timeoutMs: 10 * 60 * 1000,
  pollMs: 5_000,
  onWaiting: () => console.log(JSON.stringify({ step: 'otp-email-sent', email: EMAIL, note: 'InitEmailOtp ack diterima — kode OTP sedang dikirim ke email' })),
});

const { t3n, tenantDid, tenant, me } = await connectT3nOtp({ email: EMAIL, getOtpCode });
console.log(JSON.stringify({ step: 'authenticated', tenantDid, me: JSON.parse(redact(me)) }));

// Register the rebuilt WASM first (new version -> new contract id; the
// vault/secrets maps are per-tenant, so the seal + seeded key from v0.2.0
// still apply to the new version). If this version is already registered
// (a previous run got that far), skip registration and use the existing
// contract — re-registering the same version fails the whole run.
const wasmPath = new URL(
  '../contracts/brankaskoin-vault/target/wasm32-wasip2/release/brankaskoin_vault.wasm',
  import.meta.url,
);
const wasmBytes = readFileSync(wasmPath);
console.log(JSON.stringify({ step: 'wasm', bytes: wasmBytes.length, path: wasmPath.pathname }));
let contractId;
let registeredName;
try {
  ({ contractId, name: registeredName } = await registerVaultContract(tenant, {
    wasmBytes,
    version: VAULT_VERSION,
  }));
  console.log(
    JSON.stringify({ step: 'registered', contractId, name: registeredName, version: VAULT_VERSION, maps: ['vault', 'secrets'] }),
  );
} catch (err) {
  const msg = String(err && err.message ? err.message : err);
  if (msg.includes('is not higher than current version')) {
    console.log(JSON.stringify({ step: 'already-registered', version: VAULT_VERSION, note: 'versi ini sudah terdaftar, lanjut pakai kontrak yang ada' }));
  } else {
    throw err;
  }
}

// Canonical contract name: z:<tid>:brankaskoin-vault (same for v0.1.0/v0.2.0/v0.3.0).
const sdk = await import('@terminal3/t3n-sdk');
const contractName = sdk.canonicalTenantName(tenantDid, VAULT_TAIL);
console.log(JSON.stringify({ step: 'contract', name: contractName, version: VAULT_VERSION }));

// The self-grant was already set in grant run 3; re-setting it is
// idempotent, but if it errors, log it and continue to the portfolio call
// instead of failing the whole run.
let grant = null;
try {
  grant = await grantSelfEgress(t3n, {
    tenantDid,
    contractName,
    functions: ['portfolio', 'check', 'balances'],
    hosts: ['testnet.binance.vision', 'pro-api.coinmarketcap.com'],
    scopePaths: ['vault', 'secrets'],
  });
  console.log(JSON.stringify({ step: 'self-grant-set', grant: JSON.parse(redact(grant)) }));
} catch (err) {
  console.log(
    JSON.stringify({
      step: 'self-grant-set-failed',
      error: String(err && err.message ? err.message : err).slice(0, 500),
      note: 'grant sudah diset di run 3; lanjut ke portfolio',
    }),
  );
}

// Ask the node for its verdict before spending the portfolio call.
let check = null;
try {
  check = await t3n.checkDelegation({
    contract: contractName,
    pii_did: tenantDid,
    functions: ['portfolio', 'check', 'balances'],
    scopes: ['vault', 'secrets'],
  });
  console.log(JSON.stringify({ step: 'delegation-check', result: JSON.parse(redact(check)) }));
} catch (err) {
  console.log(JSON.stringify({ step: 'delegation-check-failed', error: String(err && err.message ? err.message : err).slice(0, 500) }));
}

async function parseCall(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

async function runBalances() {
  return parseCall(await callBalances(tenant, { version: VAULT_VERSION, userDid: tenantDid }));
}

async function runPortfolio() {
  return parseCall(await callPortfolio(tenant, { version: VAULT_VERSION, userDid: tenantDid }));
}

// `balances` adalah verifikasi WAJIB v0.4.0 (jalur bot — tanpa harga).
let balances;
try {
  balances = await runBalances();
} catch (err) {
  const msg = String(err && err.message ? err.message : err);
  // NoRecord = the vault map has no seal for this customer. The seal +
  // seeded key from v0.2.0 live in per-tenant maps and should still apply,
  // but if they are gone, re-seed once from env vars (never logged) and
  // retry once. Without the env vars there is nothing to re-seed with.
  if (msg.includes('no sealed key stored')) {
    const apiKey = process.env.BINANCE_TEST_API_KEY || '';
    const apiSecret = process.env.BINANCE_TEST_API_SECRET || '';
    if (!apiKey || !apiSecret) {
      console.log(
        JSON.stringify({ step: 'balances-norecord', error: msg.slice(0, 500), note: 'BINANCE_TEST_API_KEY/SECRET tidak diset — tidak bisa re-seed' }),
      );
      throw err;
    }
    console.log(JSON.stringify({ step: 'reseed', note: 'balances NoRecord — seed ulang kunci testnet dari env, lalu coba sekali lagi' }));
    await seedExchangeKey(tenant, { exchange: 'binance', apiKey, apiSecret });
    await storeSeal(tenant, { version: VAULT_VERSION, exchange: 'binance', apiKey });
    console.log(JSON.stringify({ step: 'reseeded' }));
    balances = await runBalances();
  } else {
    throw err;
  }
}
console.log(JSON.stringify({ step: 'balances', result: JSON.parse(redact(balances)) }));

// `portfolio` best-effort saja: ia butuh sumber harga keyless, dan bila
// CMC masih dibatasi (HTTP 429 -> fuel_exhausted) itu BUKAN kegagalan run
// ini — jalur bot memakai `balances`. Catat hasilnya, jangan gagal.
let portfolio = null;
try {
  portfolio = await runPortfolio();
  console.log(JSON.stringify({ step: 'portfolio', result: JSON.parse(redact(portfolio)) }));
} catch (err) {
  console.log(
    JSON.stringify({
      step: 'portfolio-best-effort-failed',
      error: String(err && err.message ? err.message : err).slice(0, 500),
      note: 'portfolio gagal (kemungkinan CMC keyless dibatasi) — balances sudah terbukti, run tetap lanjut',
    }),
  );
}

// Merge into out/live-run.json (written by part 2's seed run; keep its fields).
let liveRun = {};
try {
  liveRun = JSON.parse(readFileSync(new URL('../out/live-run.json', import.meta.url), 'utf8'));
} catch {
  liveRun = { tenantDid, tail: VAULT_TAIL, version: VAULT_VERSION };
}
liveRun.selfGrant = {
  grantee: tenantDid,
  contract: contractName,
  functions: ['portfolio', 'check', 'balances'],
  allowedHosts: ['testnet.binance.vision', 'pro-api.coinmarketcap.com'],
  scopes: ['vault', 'secrets'],
};
liveRun.contractId = contractId;
liveRun.version = VAULT_VERSION;
liveRun.previousVersion = { contractId: 1226, version: '0.3.0', note: 'portfolio-only price source (listings keyless), superseded by 0.4.0 balances' };
liveRun.balances = balances;
liveRun.portfolio = portfolio;
writeFileSync(new URL('../out/live-run.json', import.meta.url), JSON.stringify(liveRun, null, 2));
writeFileSync(new URL('../out/live-balances.json', import.meta.url), JSON.stringify(balances, null, 2));
if (portfolio) {
  writeFileSync(new URL('../out/live-portfolio.json', import.meta.url), JSON.stringify(portfolio, null, 2));
}
console.log(JSON.stringify({ step: 'done', out: ['out/live-run.json', 'out/live-balances.json'] }));
