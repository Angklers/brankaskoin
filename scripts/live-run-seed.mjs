/**
 * BrankasKoin live-run part 2 — seed the Binance TESTNET key and call the
 * live `portfolio` function on T3N testnet (email-OTP login).
 *
 * Run: `node scripts/live-run-seed.mjs` (or in background; it waits for the
 * OTP code). Requires env:
 *   BINANCE_TEST_API_KEY     — Binance Spot Test Network API key (testnet only)
 *   BINANCE_TEST_API_SECRET  — matching testnet secret
 * The email is T3N_EMAIL (default angklers@gmail.com). The SDK sends the OTP
 * email, then getOtpCode polls OTP_CODE_FILE (default
 * ~/workspace/terminal-3/.otp-code) until the user writes the code there.
 * The file is DELETED the moment the code is read.
 *
 * Steps: connectT3nOtp -> register the rebuilt v0.2.0 WASM (testnet host) ->
 * store the KeySeal -> seed key+secret into z:<tid>:secrets -> call
 * `portfolio` (aggregates only) -> write out/live-run.json +
 * out/live-portfolio.json.
 *
 * The key/secret are NEVER printed or logged — only the 16-hex fingerprint
 * (which reveals nothing) appears in output. They live only in this
 * process's env and inside the T3N secrets map afterwards.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  connectT3nOtp,
  createFileOtpCodeReader,
  registerVaultContract,
  storeSeal,
  seedExchangeKey,
  callPortfolio,
  VAULT_TAIL,
  VAULT_MAP_TAIL,
  SECRETS_MAP_TAIL,
  VAULT_VERSION,
} from '../src/t3n.js';

const EMAIL = process.env.T3N_EMAIL || 'angklers@gmail.com';
const OTP_FILE =
  process.env.OTP_CODE_FILE ||
  new URL('../.otp-code', import.meta.url).pathname;
const WASM_PATH =
  process.env.BRANKASKOIN_WASM_PATH ||
  new URL('../contracts/brankaskoin-vault/target/wasm32-wasip2/release/brankaskoin_vault.wasm', import.meta.url);
const API_KEY = process.env.BINANCE_TEST_API_KEY || '';
const API_SECRET = process.env.BINANCE_TEST_API_SECRET || '';

if (!API_KEY || !API_SECRET) {
  console.error(
    JSON.stringify({
      step: 'error',
      error: 'BINANCE_TEST_API_KEY dan BINANCE_TEST_API_SECRET harus diset (env, testnet saja).',
    }),
  );
  process.exit(2);
}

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

const wasmBytes = readFileSync(WASM_PATH);
console.log(JSON.stringify({ step: 'wasm', bytes: wasmBytes.length, path: String(WASM_PATH) }));

const { tenantDid, tenant, me } = await connectT3nOtp({ email: EMAIL, getOtpCode });
console.log(JSON.stringify({ step: 'authenticated', tenantDid, me: JSON.parse(redact(me)) }));

const { contractId, name } = await registerVaultContract(tenant, { wasmBytes, version: VAULT_VERSION });
console.log(JSON.stringify({ step: 'registered', contractId, name, tail: VAULT_TAIL, version: VAULT_VERSION, maps: [VAULT_MAP_TAIL, SECRETS_MAP_TAIL] }));

const { seal } = await storeSeal(tenant, { version: VAULT_VERSION, exchange: 'binance', apiKey: API_KEY });
console.log(JSON.stringify({ step: 'seal-stored', keyFingerprint: seal.key_fingerprint, secretRef: seal.secret_ref }));

const { keyRef, secretRef } = await seedExchangeKey(tenant, {
  exchange: 'binance',
  apiKey: API_KEY,
  apiSecret: API_SECRET,
});
console.log(JSON.stringify({ step: 'seeded', keyRef, secretRef }));

const portfolioRaw = await callPortfolio(tenant, { version: VAULT_VERSION, userDid: tenantDid });
let portfolio = portfolioRaw;
if (typeof portfolioRaw === 'string') {
  try {
    portfolio = JSON.parse(portfolioRaw);
  } catch {
    portfolio = portfolioRaw;
  }
}
console.log(JSON.stringify({ step: 'portfolio', result: JSON.parse(redact(portfolio)) }));

writeFileSync(
  new URL('../out/live-run.json', import.meta.url),
  JSON.stringify(
    {
      tenantDid,
      contractId,
      name,
      tail: VAULT_TAIL,
      version: VAULT_VERSION,
      maps: [VAULT_MAP_TAIL, SECRETS_MAP_TAIL],
      previousVersion: { contractId: 1224, version: '0.1.0', note: 'production host, superseded by 0.2.0 testnet build' },
      seal: { exchange: seal.exchange, keyFingerprint: seal.key_fingerprint, secretRef: seal.secret_ref, readOnly: true },
    },
    null,
    2,
  ),
);
writeFileSync(
  new URL('../out/live-portfolio.json', import.meta.url),
  JSON.stringify(portfolio, null, 2),
);
console.log(JSON.stringify({ step: 'done', out: ['out/live-run.json', 'out/live-portfolio.json'] }));
