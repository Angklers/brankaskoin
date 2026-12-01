/**
 * T3N wiring — BrankasKoin. Written from the official ADK docs and verified
 * against the installed SDK (@terminal3/t3n-sdk@5.44.1, dist/index.d.ts).
 *
 * LIVE-RUN STATUS (30 Nov 2026, verified): the key IS connected
 * (custom.terminal3, 20,000 test credits) but connectT3n() CANNOT run with
 * its hsurr: surrogate — the claim-page key is the private key of the ETH
 * wallet registered with the account (SDK README: "The key never leaves
 * your machine; it's used locally to sign the login challenge"), and
 * eth_get_address() rejects the surrogate with "Invalid Ethereum private
 * key" before any network request. The X-T3N-Api-Key header is a different
 * credential (bearer key minted for an org-owned agent/service for
 * stateless POST /api/invoke). Live auth switched to email-OTP 30 Nov
 * 2026 (user-approved): connectT3nOtp() below — the node emails a code
 * to angklers@gmail.com, the user relays it in chat, and getOtpCode reads
 * it from a file the parent agent writes. No private key leaves the user.
 *
 * Why not executed here:
 *  - It needs a T3N API key from the Terminal 3 claim page
 *    (https://www.terminal3.io/claim-page) — the key is shown ONCE and comes
 *    from the user's email form. Claimed 30 Nov 2026 (see status above).
 *  - This VM has no TEE hardware (no SGX/TDX/SEV CPU flags) — real TEE
 *    execution only happens on T3N nodes (Intel TDX).
 *  - This module NEVER imports @terminal3/t3n-sdk at the top level. The SDK
 *    is loaded lazily inside connectT3n() only, after the API key presence
 *    is verified. Importing this module is side-effect free; calling
 *    connectT3n() without a key throws before any import.
 *
 * Documented flow (docs.terminal3.io + SDK types):
 *  quickstart.ts  — setEnvironment("testnet") -> loadWasmComponent() ->
 *                    T3nClient({ trustAnchor: await resolveTrustAnchor("testnet") })
 *                    -> handshake() -> authenticate(createEthAuthInput(address))
 *                    -> tenantDid (did:t3n:...)
 *  tenant client  — new TenantClient({ t3n, baseUrl: getNodeUrl(), tenantDid })
 *                    (there is NO t3n.tenant(did) method); confirm with
 *                    tenant.tenant.me().
 *  vault contract — tenant.contracts.register({ tail: "brankaskoin-vault",
 *                    version: "0.1.0" (STRING, semver), wasm }) ->
 *                    { name, contract_id }; create the maps
 *                    z:<tid>:vault and z:<tid>:secrets, private,
 *                    readers/writers = { only: [contractId] } (bare arrays
 *                    are rejected; omitting readers defaults to deny-all).
 *  secrets        — tenant.maps.entrySet(tail, key, value) — POSITIONAL
 *                    args — seeds the exchange API key AND secret into
 *                    z:<tid>:secrets (control-plane write, bypasses the
 *                    map's writers ACL). There are NO {{secret.*}}
 *                    placeholders: http-with-placeholders resolves ONLY
 *                    {{profile.<field>}} markers; any other namespace is
 *                    rejected with placeholder-denied. The contract reads
 *                    the key back at call time with kv_store::get on
 *                    z:<tid>:secrets and HMAC-signs inside the enclave.
 *  portfolio call — tenant.contracts.execute(tail, { version, functionName,
 *                    input }) for direct tenant execution; the production
 *                    agent-session path is tenant.executeBusinessContract(
 *                    session, { tenant, contract, functionName, input }).
 *  public agent   — `t3n agent create-card --did "$AGENT_DID"` scaffolds an
 *                    ERC-8004 agent card (JSON, < 16 KiB) for the public
 *                    registry. Registration itself is a stage-2 step.
 */

import { readFile, unlink } from 'node:fs/promises';
import { validateExchange, fingerprintKey } from './sealed.js';

export class T3nNotConfigured extends Error {
  constructor(message) {
    super(message);
    this.name = 'T3nNotConfigured';
  }
}

export const T3N_DOCS = {
  quickstart: 'https://docs.terminal3.io/developers/adk/get-started/quickstart',
  writeContract: 'https://docs.terminal3.io/developers/adk/get-started/walkthrough/write-contract',
  registerContract: 'https://docs.terminal3.io/developers/adk/get-started/walkthrough/register-contract',
  registerAgent: 'https://docs.terminal3.io/developers/agents/register-agent',
  claimPage: 'https://www.terminal3.io/claim-page',
};

/** The vault tail (local name) for the BrankasKoin contract inside the tenant namespace. */
export const VAULT_TAIL = 'brankaskoin-vault';
export const VAULT_MAP_TAIL = 'vault';
export const SECRETS_MAP_TAIL = 'secrets';
/** Contract version is a semver STRING (ContractPublishInput.version).
 * 0.4.0 = `balances` added (raw holdings only, no prices, no CMC call —
 * the bot prices holdings itself via CMC Pro, so /portofolio works when
 * the keyless price source is rate-limited); 0.3.0 = price source fix
 * (listings/latest keyless, quotes/latest is dead keyless); 0.2.0 =
 * testnet retarget (balance host testnet.binance.vision); 0.1.0
 * (production api.binance.com host) stays registered as id 1224. */
export const VAULT_VERSION = '0.4.0';

/**
 * Connect to T3N testnet. Throws T3nNotConfigured when T3N_API_KEY is absent
 * (checked BEFORE any SDK import). Requires a live network + a claimed key;
 * not runnable on this VM in stage 1/2.
 */
export async function connectT3n({ apiKey = process.env.T3N_API_KEY || '' } = {}) {
  if (!apiKey) {
    throw new T3nNotConfigured(
      'T3N_API_KEY belum diset. Klaim di https://www.terminal3.io/claim-page ' +
        '(email kamu, kunci + 20.000 test token dikirim ke email, kunci hanya ditampilkan sekali).',
    );
  }
  // Lazy import: the SDK is only loaded when a real connection is attempted.
  const sdk = await import('@terminal3/t3n-sdk');
  sdk.setEnvironment('testnet');
  const wasmComponent = await sdk.loadWasmComponent();
  const address = sdk.eth_get_address(apiKey);
  const t3n = new sdk.T3nClient({
    trustAnchor: await sdk.resolveTrustAnchor('testnet'),
    wasmComponent,
    handlers: { EthSign: sdk.metamask_sign(address, undefined, apiKey) },
  });
  await t3n.handshake();
  const did = await t3n.authenticate(sdk.createEthAuthInput(address));
  const tenantDid = did.value;
  const tenant = new sdk.TenantClient({ t3n, baseUrl: sdk.getNodeUrl(), tenantDid });
  const me = await tenant.tenant.me();
  return { t3n, tenantDid, tenant, me };
}

/**
 * Read a one-time code from a file, polling until it appears. The file is
 * DELETED as soon as a valid code is read, so the code never lingers on
 * disk. A valid code is 4–8 digits; any other file content is ignored and
 * polling continues (the writer may overwrite the file). Throws when
 * `timeoutMs` elapses without a valid code. The code itself is never
 * logged — only the fact that polling started / a code was found.
 *
 * Used as the `getOtpCode` callback for email-OTP login: the SDK invokes
 * it between its two round-trips (after `InitEmailOtp` sent the email),
 * so polling only starts once the email is already on its way.
 */
export function createFileOtpCodeReader({ path, timeoutMs = 600_000, pollMs = 5_000, onWaiting } = {}) {
  if (!path) throw new Error('createFileOtpCodeReader butuh path file kode OTP.');
  let waitingLogged = false;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  return async function readOtpCode() {
    if (!waitingLogged) {
      waitingLogged = true;
      if (typeof onWaiting === 'function') onWaiting();
    }
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const raw = (await readFile(path, 'utf8')).trim();
        if (/^\d{4,8}$/.test(raw)) {
          await unlink(path).catch(() => {});
          return raw;
        }
      } catch {
        // File belum ada / belum bisa dibaca — terus polling sampai timeout.
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Kode OTP tidak diterima dalam ${Math.round(timeoutMs / 1000)} detik ` +
            `(menunggu file ${path}). Minta kode baru lalu ulangi live run.`,
        );
      }
      await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())));
    }
  };
}

/**
 * Connect to T3N testnet with email-OTP login (no private key needed).
 * The node emails a one-time code to `email`; `getOtpCode` is invoked by
 * the SDK between its two round-trips (InitEmailOtp -> OtpSent ack, then
 * SubmitOtpCode) and must return the code the user received. The DID is
 * keyed on the (server-lowercased) email, so the same address via Google
 * OIDC resolves to the SAME DID. Throws T3nNotConfigured when the email
 * is absent/invalid (checked BEFORE any SDK import). No EthSign handler:
 * OTP login needs no wallet signature.
 */
export async function connectT3nOtp({ email = process.env.T3N_EMAIL || '', getOtpCode } = {}) {
  if (!email || !String(email).includes('@')) {
    throw new T3nNotConfigured(
      'connectT3nOtp butuh email yang valid (T3N_EMAIL). ' +
        'Kode OTP dikirim ke email itu — relay kodenya di chat.',
    );
  }
  if (typeof getOtpCode !== 'function') {
    throw new T3nNotConfigured('connectT3nOtp butuh getOtpCode: () => Promise<string>.');
  }
  // Lazy import: the SDK is only loaded when a real connection is attempted.
  const sdk = await import('@terminal3/t3n-sdk');
  sdk.setEnvironment('testnet');
  const wasmComponent = await sdk.loadWasmComponent();
  const t3n = new sdk.T3nClient({
    trustAnchor: await sdk.resolveTrustAnchor('testnet'),
    wasmComponent,
  });
  await t3n.handshake();
  const did = await t3n.authenticate(sdk.createEmailOtpAuthInput({ email, getOtpCode }));
  const tenantDid = did.value;
  const tenant = new sdk.TenantClient({ t3n, baseUrl: sdk.getNodeUrl(), tenantDid });
  const me = await tenant.tenant.me();
  return { t3n, tenantDid, tenant, me };
}

/**
 * Create a private map if absent, or tighten its ACLs in place if it already
 * exists. `getStatus` is the documented way to tell the two apart ("absent"
 * = free to create; "deleting" = the host sweeper is still draining it).
 */
async function ensurePrivateMap(tenant, tail, contractId) {
  const acl = {
    visibility: 'private',
    readers: { only: [contractId] },
    writers: { only: [contractId] },
  };
  const status = await tenant.maps.getStatus(tail);
  if (status === 'absent') {
    await tenant.maps.create({ tail, ...acl });
  } else if (status === 'active') {
    await tenant.maps.update(tail, { ...acl });
  } else {
    throw new Error(`Map ${tail} sedang ${status} — tunggu sampai absent lalu ulangi.`);
  }
  return { tail, status };
}

/**
 * Register the compiled BrankasKoin vault WASM component and create its two
 * private maps (vault + secrets), both readable/writable only by this
 * contract. `wasmBytes` is the compiled component from
 * contracts/brankaskoin-vault (cargo build --target wasm32-wasip2 --release).
 * Not executed in stage 2 (no T3N key yet).
 */
export async function registerVaultContract(tenant, { wasmBytes, version = VAULT_VERSION } = {}) {
  if (!tenant) throw new T3nNotConfigured('registerVaultContract butuh tenant yang sudah terautentikasi.');
  if (!wasmBytes) throw new Error('registerVaultContract butuh wasmBytes hasil kompilasi kontrak.');
  const { contract_id: contractId, name } = await tenant.contracts.register({
    tail: VAULT_TAIL,
    version,
    wasm: wasmBytes,
  });
  await ensurePrivateMap(tenant, VAULT_MAP_TAIL, contractId);
  await ensurePrivateMap(tenant, SECRETS_MAP_TAIL, contractId);
  return { contractId, name };
}

/**
 * Seed an exchange API key AND secret into the tenant secrets map. The raw
 * values are written ONLY to T3N (encrypted, inside the enclave boundary) —
 * never to a file, a log, or this codebase. The contract reads them back at
 * call time with kv_store::get and signs the balance request with HMAC
 * inside the enclave (see contracts/brankaskoin-vault/src/lib.rs).
 * Entry names carry the key fingerprint so they match the seal's secret_ref.
 * Not executed in stage 2.
 */
export async function seedExchangeKey(tenant, { exchange, apiKey, apiSecret }) {
  if (!tenant) throw new T3nNotConfigured('seedExchangeKey butuh tenant yang sudah terautentikasi.');
  const ex = validateExchange(exchange);
  if (!apiKey || !apiSecret) throw new Error('seedExchangeKey butuh apiKey dan apiSecret.');
  const fp = fingerprintKey(apiKey);
  const keyName = `exchange-api-key:${ex}:${fp}`;
  const secretName = `exchange-api-secret:${ex}:${fp}`;
  await tenant.maps.entrySet(SECRETS_MAP_TAIL, keyName, apiKey);
  await tenant.maps.entrySet(SECRETS_MAP_TAIL, secretName, apiSecret);
  return { keyRef: `secrets:${keyName}`, secretRef: `secrets:${secretName}` };
}

/**
 * Store the customer's KeySeal in the vault map via the contract's `store`
 * export (self-only: the customer, acting for themselves). The seal carries
 * only the fingerprint — never the raw key. The fingerprint is derived from
 * `apiKey` the same way `seedExchangeKey` derives it, so seal and secrets
 * entries always match. Must run BEFORE `callPortfolio` (portfolio reads
 * the seal first and fails with NoRecord without one).
 */
export async function storeSeal(tenant, { version = VAULT_VERSION, exchange, apiKey }) {
  if (!tenant) throw new T3nNotConfigured('storeSeal butuh tenant yang sudah terautentikasi.');
  const ex = validateExchange(exchange);
  if (!apiKey) throw new Error('storeSeal butuh apiKey untuk menghitung fingerprint.');
  const fp = fingerprintKey(apiKey);
  const seal = {
    exchange: ex,
    key_fingerprint: fp,
    secret_ref: `secrets:exchange-api-key:${ex}:${fp}`,
    read_only: true,
  };
  const out = await tenant.contracts.execute(VAULT_TAIL, {
    version,
    functionName: 'store',
    input: { seal },
  });
  return { seal, out };
}

/**
 * Build the self-grant rows that authorize a direct (self) call's outbound
 * HTTP. Per the official docs ("Outbound HTTP calls are authorized by the
 * user, not the contract"): a tenant contract declares NO hosts — egress is
 * resolved on every call from the calling user's grant. A direct self-call
 * needs no grant to RUN, but without a self-grant (grantee = the member's
 * own DID) the contract cannot make outbound calls at all: the host denies
 * them with `host/http.egress_denied`. One row per function (the node keeps
 * at most one grant per (grantee, contract_id, function)); all fields are
 * snake_case on the wire. Pure function — no SDK import, fully testable.
 */
export function buildSelfGrant({ tenantDid, contractName, functions, hosts, scopePaths }) {
  if (!tenantDid || !tenantDid.startsWith('did:t3n:')) {
    throw new Error('buildSelfGrant butuh tenantDid did:t3n:... (grantee = diri sendiri).');
  }
  if (!contractName || !contractName.startsWith('z:')) {
    throw new Error('buildSelfGrant butuh contractName kanonis z:<tid>:<tail>.');
  }
  if (!Array.isArray(functions) || functions.length === 0) {
    throw new Error('buildSelfGrant butuh functions (satu baris per fungsi).');
  }
  if (!Array.isArray(hosts) || hosts.length === 0) {
    throw new Error('buildSelfGrant butuh hosts (tanpa hosts = egress ditolak).');
  }
  if (!Array.isArray(scopePaths) || scopePaths.length === 0) {
    throw new Error('buildSelfGrant butuh scopePaths (mis. map vault + secrets).');
  }
  return functions.map((functionName) => ({
    grantee: tenantDid,
    contract_id: contractName,
    function: functionName,
    scopes: scopePaths.map((path) => ({ path, access: ['read'] })),
    allowed_hosts: [...hosts],
  }));
}

/**
 * Set the self-grant on the live node via `t3n.updateMemberDelegation`
 * (read-merge-write: grants already given to others survive). `t3n` is the
 * authenticated session client from connectT3nOtp/connectT3n. Returns the
 * node's preserved-rows reply.
 */
export async function grantSelfEgress(t3n, { tenantDid, contractName, functions, hosts, scopePaths }) {
  if (!t3n || typeof t3n.updateMemberDelegation !== 'function') {
    throw new T3nNotConfigured('grantSelfEgress butuh sesi t3n yang sudah terautentikasi.');
  }
  const rows = buildSelfGrant({ tenantDid, contractName, functions, hosts, scopePaths });
  return t3n.updateMemberDelegation(rows);
}

/**
 * Call the vault contract's `portfolio` function (aggregates only) via
 * direct tenant execution. The `input` shape (JSON object here) is
 * confirmed against the live node at first-run time — no key exists yet,
 * so this path is still unverified live. Production agent-session calls go
 * through tenant.executeBusinessContract(session, { tenant, contract,
 * functionName, input }) instead. Not executed in stage 2.
 */
export async function callPortfolio(tenant, { version = VAULT_VERSION, userDid } = {}) {
  if (!tenant) throw new T3nNotConfigured('callPortfolio butuh tenant yang sudah terautentikasi.');
  const out = await tenant.contracts.execute(VAULT_TAIL, {
    version,
    functionName: 'portfolio',
    input: { pii_did: userDid },
  });
  return out;
}

/**
 * Panggil fungsi `balances` kontrak vault lewat sesi tenant (v0.4.0+).
 * Mengembalikan holdings mentah { exchange, key_fingerprint, assets:
 * [{ symbol, amount }] } — tanpa harga, tanpa panggilan CMC. Dipakai
 * scripts/live-run-grant.mjs untuk memverifikasi jalur bot.
 */
export async function callBalances(tenant, { version = VAULT_VERSION, userDid } = {}) {
  if (!tenant) throw new T3nNotConfigured('callBalances butuh tenant yang sudah terautentikasi.');
  const out = await tenant.contracts.execute(VAULT_TAIL, {
    version,
    functionName: 'balances',
    input: { pii_did: userDid },
  });
  return out;
}
