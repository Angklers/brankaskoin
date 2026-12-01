/**
 * BrankasKoin live-run against T3N testnet — email-OTP login.
 *
 * Run: `node scripts/live-run-otp.mjs` (or in background; it waits for the
 * OTP code). The email is T3N_EMAIL (default angklers@gmail.com). The SDK
 * sends the OTP email, then getOtpCode polls OTP_CODE_FILE (default
 * ~/workspace/terminal-3/.otp-code) until the user writes the code there.
 * The file is DELETED the moment the code is read.
 *
 * Steps: connectT3nOtp (authenticate, record did:t3n:...) -> register the
 * compiled vault WASM + create the vault/secrets maps. It STOPS there:
 * no exchange key is seeded and no live portfolio call is made.
 *
 * Output is JSON on stdout. The OTP code is NEVER printed or logged.
 * The OTP email itself is the only proof the run reached the node: the
 * "otp-email-sent" line appears exactly when the SDK invoked getOtpCode,
 * i.e. after InitEmailOtp returned its OtpSent ack.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { connectT3nOtp, createFileOtpCodeReader, registerVaultContract, VAULT_TAIL, VAULT_MAP_TAIL, SECRETS_MAP_TAIL } from '../src/t3n.js';

const EMAIL = process.env.T3N_EMAIL || 'angklers@gmail.com';
const OTP_FILE =
  process.env.OTP_CODE_FILE ||
  new URL('../.otp-code', import.meta.url).pathname;
const WASM_PATH =
  process.env.BRANKASKOIN_WASM_PATH ||
  new URL('../contracts/brankaskoin-vault/target/wasm32-wasip2/release/brankaskoin_vault.wasm', import.meta.url);

function redact(value) {
  const text = JSON.stringify(value);
  return text.replace(/hsurr:[A-Za-z0-9_-]+/g, 'hsurr:<redacted>').replace(/0x[0-9a-fA-F]{40,}/g, (m) => (m.length > 42 ? `${m.slice(0, 10)}…<redacted>` : m));
}

console.log(JSON.stringify({ step: 'start', email: EMAIL, otpFile: OTP_FILE }));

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

const { contractId, name } = await registerVaultContract(tenant, { wasmBytes });
console.log(JSON.stringify({ step: 'registered', contractId, name, tail: VAULT_TAIL, maps: [VAULT_MAP_TAIL, SECRETS_MAP_TAIL] }));

writeFileSync(
  new URL('../out/live-run.json', import.meta.url),
  JSON.stringify({ tenantDid, contractId, name, tail: VAULT_TAIL, maps: [VAULT_MAP_TAIL, SECRETS_MAP_TAIL] }, null, 2),
);
console.log(JSON.stringify({ step: 'done', out: 'out/live-run.json' }));
