/**
 * BrankasKoin live-run against T3N testnet.
 *
 * Run ONLY via ~/workspace/custom-connectors/custom.terminal3/bin/t3n.py,
 * which supplies T3N_API_KEY as an hsurr: surrogate from the registered
 * connection. Never paste a real key here, in env files, or in logs.
 *
 * Steps: connectT3n (authenticate, record did:t3n:...) -> register the
 * compiled vault WASM + create the vault/secrets maps. It STOPS there:
 * no exchange key is seeded and no live portfolio call is made.
 *
 * Output is JSON on stdout. Anything that looks like key material is
 * redacted before printing.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { connectT3n, registerVaultContract, VAULT_TAIL, VAULT_MAP_TAIL, SECRETS_MAP_TAIL } from '../src/t3n.js';

const WASM_PATH =
  process.env.BRANKASKOIN_WASM_PATH ||
  new URL('../contracts/brankaskoin-vault/target/wasm32-wasip2/release/brankaskoin_vault.wasm', import.meta.url);

function redact(value) {
  const text = JSON.stringify(value);
  return text.replace(/hsurr:[A-Za-z0-9_-]+/g, 'hsurr:<redacted>').replace(/0x[0-9a-fA-F]{40,}/g, (m) => (m.length > 42 ? `${m.slice(0, 10)}…<redacted>` : m));
}

function main() {
  const apiKey = process.env.T3N_API_KEY || '';
  console.log(JSON.stringify({ step: 'start', keyPresent: Boolean(apiKey), keyPrefix: apiKey.slice(0, 6) }));
  return { apiKey };
}

const { apiKey } = main();
const wasmBytes = readFileSync(WASM_PATH);
console.log(JSON.stringify({ step: 'wasm', bytes: wasmBytes.length, path: String(WASM_PATH) }));

const { tenantDid, tenant, me } = await connectT3n({ apiKey });
console.log(JSON.stringify({ step: 'authenticated', tenantDid, me: JSON.parse(redact(me)) }));

const { contractId, name } = await registerVaultContract(tenant, { wasmBytes });
console.log(JSON.stringify({ step: 'registered', contractId, name, tail: VAULT_TAIL, maps: [VAULT_MAP_TAIL, SECRETS_MAP_TAIL] }));

writeFileSync(
  new URL('../out/live-run.json', import.meta.url),
  JSON.stringify({ tenantDid, contractId, name, tail: VAULT_TAIL, maps: [VAULT_MAP_TAIL, SECRETS_MAP_TAIL] }, null, 2),
);
console.log(JSON.stringify({ step: 'done', out: 'out/live-run.json' }));
