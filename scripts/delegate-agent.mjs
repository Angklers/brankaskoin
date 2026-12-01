/**
 * BrankasKoin delegasi member — beri grant ke agen org-owned (Terminal 3 T3N).
 * TULIS SCRIPT SAJA — skrip ini HANYA berjalan bila dipanggil eksplisit oleh Angga.
 *
 * Menjalankan skrip ini MENGUBAH STATE EKSTERNAL (member-delegation di T3N
 * testnet): data owner (Angga) memberi grant ke agen BrankasKoin atas kontrak
 * vault. Jangan jalankan tanpa keputusan Angga (docs/NEXT-STEPS.md §10).
 *
 * Urutan (docs/NEXT-STEPS.md §5, persis):
 *   login email-OTP (rute B) -> updateMemberDelegation(fanOutGrant(...))
 *   -> checkDelegation() -> invoke() balances percobaan (bila apiKey ada).
 *
 * Grant yang diberikan — HANYA ini, tidak lebih:
 *   grantee       DID agen (dari out/org-agent-setup.json)
 *   contract_id   z:<tid>:brankaskoin-vault (kanonis; "*" TIDAK mencakup
 *                 kontrak tenant, jadi harus nama persis)
 *   function      SATU baris per fungsi: `portfolio`, `check`, `balances` (tiga baris)
 *   scopes        read-only atas map `vault` + `secrets`
 *                 (readOnlyScopes — hanya "read" yang ditegakkan node)
 *   version_req   "0.4.0" (dikunci ke versi yang sudah terbukti live)
 *   allowed_hosts ["testnet.binance.vision", "pro-api.coinmarketcap.com"]
 *   window        90 hari dari sekarang (valid_from_secs / valid_until_secs);
 *                 grant kedaluwarsa setelah 90 hari secara default — perbarui
 *                 dengan cara yang sama sebelum lewat.
 *
 * JANGAN PERNAH grant `store` / `forget` (atau `*`, yang mencakup keduanya):
 *   - `store` hanya self-only; kontrak menolak delegated call apa pun
 *     untuknya (walkthrough: store via agen -> 403, sesuai harapan).
 *   - `forget` menghapus kunci tersegel — tidak ada alasan agen membutuhkannya.
 *   Guard di buildAgentGrantRows() + assertSafeGrantRows() menolak ketiganya
 *   dengan keras, sebelum ada panggilan ke node.
 *
 * updateMemberDelegation adalah read-merge-write (aman: grant yang sudah ada
 * untuk pihak lain dipertahankan). JANGAN PERNAH panggil raw
 * `member-delegation-update` — itu MENGGANTI SELURUH dokumen delegasi.
 *
 * Verifikasi (dua lapis, keduanya dicatat di out/delegate-agent.json):
 *   1. checkDelegation() sesi owner — DIAGNOSTIK saja: dari sesi owner,
 *      verdict bisa non-disclosive (authorised:false, disclosed:false)
 *      meski grant sudah benar (pola yang sama terlihat di
 *      scripts/live-run-grant.mjs: delegation-check authorised:false
 *      sementara panggilan portfolio tetap jalan). Bukan gate kegagalan.
 *   2. invoke() balances via apiKey agen — GROUND TRUTH: HTTP 200 +
 *      holdings berarti grant + egress jalan end-to-end. `balances`
 *      dipakai sebagai ground truth (bukan `portfolio`): ia tidak
 *      menyentuh sumber harga, jadi tidak terpengaruh rate limit CMC.
 *      403 di sini ambigu (tidak-didelegasi vs kredit agen habis) —
 *      bedakan dengan hasil checkDelegation().
 *
 * apiKey agen (t3n_key_...):
 *   - TIDAK ADA di file mana pun (hanya tampil sekali di stdout saat
 *     scripts/org-agent-setup.mjs jalan; simpan ke Secure Vault).
 *   - Skrip ini TIDAK membaca out/org-agent-setup-run2.log atau log apa pun.
 *   - apiKey HANYA dibaca dari env var T3N_AGENT_API_KEY saat jalan.
 *   - Bila env var tidak diset, langkah invoke-test DILEWATI dengan pesan
 *     jelas — grant tetap jalan. apiKey TIDAK PERNAH ditulis ke file hasil,
 *     log, atau repo (semua baris log JSON melewati redact()).
 *
 * Jalankan:
 *   node scripts/delegate-agent.mjs --dry-run
 *     (hanya mencetak rencana + baris grant persis yang akan dikirim;
 *      TIDAK memanggil SDK, TIDAK mengirim OTP, TIDAK mengubah apa pun)
 *   node scripts/delegate-agent.mjs [--setup out/org-agent-setup.json]
 *     [--agent-did did:t3n:...] [--org-did did:t3n:...]
 *     [--owner-did did:t3n:...] [--expiry-days 90]
 *     [--out out/delegate-agent.json] [--email angklers@gmail.com]
 *   T3N_AGENT_API_KEY=t3n_key_... node scripts/delegate-agent.mjs
 *     (bila mau sekaligus uji invoke() balances lewat agen)
 *
 * Login memakai pola yang sama dengan scripts/live-run-grant.mjs dan
 * scripts/org-agent-setup.mjs: connectT3nOtp + createFileOtpCodeReader
 * (file .otp-code, dihapus saat dibaca, kode OTP tidak pernah di-log).
 * Satu login OTP saat eksekusi — Angga merelay kode (TTL 1 menit).
 *
 * Langkah SETELAH skrip ini (bukan bagian skrip): set T3N_AGENT_API_KEY
 * di Vercel (secret, dari Secure Vault) + deploy bot, lalu uji /portofolio
 * di Telegram, repo + video + submit DoraHacks.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectT3nOtp, createFileOtpCodeReader } from '../src/t3n.js';
import { invokeBalances, T3N_NODE_URL } from '../src/t3n-agent.js';

/** Fungsi yang BOLEH di-grant ke agen — dan hanya ini (NEXT-STEPS §5). */
export const ALLOWED_FUNCTIONS = ['portfolio', 'check', 'balances'];
/** Fungsi yang JANGAN PERNAH di-grant (store self-only, forget berbahaya; '*' mencakup keduanya). */
export const FORBIDDEN_FUNCTIONS = ['store', 'forget', '*'];
/** Host egress yang dibutuhkan kontrak vault (saldo Binance + harga CMC). */
export const DEFAULT_ALLOWED_HOSTS = ['testnet.binance.vision', 'pro-api.coinmarketcap.com'];
/** Map yang boleh dibaca agen lewat fungsi yang di-grant (read-only). */
export const DEFAULT_SCOPE_PATHS = ['vault', 'secrets'];
/** Versi kontrak yang dikunci grant-nya (versi yang sudah terbukti live). */
export const VAULT_VERSION = '0.4.0';
export const VAULT_TAIL = 'brankaskoin-vault';
/** Masa berlaku grant default 90 hari (NEXT-STEPS §5: default node). */
export const DEFAULT_EXPIRY_DAYS = 90;
export const MAX_EXPIRY_DAYS = 90;
export const SECONDS_PER_DAY = 86_400;
export const DEFAULT_SETUP_PATH = 'out/org-agent-setup.json';
export const DEFAULT_OUT_PATH = 'out/delegate-agent.json';
export const DEFAULT_EMAIL = 'angklers@gmail.com';

const OTP_FILE = process.env.OTP_CODE_FILE || new URL('../.otp-code', import.meta.url).pathname;
const DID_RE = /^did:t3n:[0-9a-f]{40}$/i;

/** Sembunyikan materi rahasia dari baris log JSON (apiKey agen, surrogate, alamat panjang). */
export function redact(value) {
  const text = JSON.stringify(value);
  return text
    .replace(/t3n_key_[A-Za-z0-9_.-]+/g, 't3n_key:<redacted>')
    .replace(/hsurr:[A-Za-z0-9_-]+/g, 'hsurr:<redacted>')
    .replace(/0x[0-9a-fA-F]{40,}/g, (m) => (m.length > 42 ? `${m.slice(0, 10)}…<redacted>` : m));
}

/**
 * Hitung window grant (detik Unix + ISO) untuk `days` hari dari `nowMs`.
 * Pure function — bisa diuji tanpa SDK.
 */
export function grantWindow(days, nowMs = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
    throw new Error(`--expiry-days harus bilangan bulat 1–${MAX_EXPIRY_DAYS}.`);
  }
  const validFromSecs = Math.floor(nowMs / 1000);
  const validUntilSecs = validFromSecs + days * SECONDS_PER_DAY;
  return {
    days,
    validFromSecs,
    validUntilSecs,
    validFrom: new Date(validFromSecs * 1000).toISOString(),
    validUntil: new Date(validUntilSecs * 1000).toISOString(),
  };
}

/**
 * Bangun baris grant agen (BoundGrant) — satu baris per fungsi, base sama
 * persis untuk semua baris (semantik identik dengan SDK fanOutGrant).
 * Pure function — tidak import SDK, bisa diuji penuh.
 *
 * Menolak keras bila:
 *   - functions kosong, mengandung duplikat, atau mengandung fungsi di luar
 *     ALLOWED_FUNCTIONS (termasuk 'store', 'forget', '*');
 *   - grantee bukan DID did:t3n:<40 hex> atau contractId bukan z:<tid>:<tail>;
 *   - hosts / scopePaths kosong; window tidak valid (until <= from).
 */
export function buildAgentGrantRows({
  grantee,
  contractId,
  functions = ALLOWED_FUNCTIONS,
  hosts = DEFAULT_ALLOWED_HOSTS,
  scopePaths = DEFAULT_SCOPE_PATHS,
  versionReq = VAULT_VERSION,
  validFromSecs,
  validUntilSecs,
}) {
  if (!grantee || !DID_RE.test(grantee)) {
    throw new Error(`buildAgentGrantRows butuh grantee did:t3n:<40 hex>: ${grantee}`);
  }
  if (!contractId || !/^z:[0-9a-f]{40}:[A-Za-z0-9_-]+$/i.test(contractId)) {
    throw new Error(`buildAgentGrantRows butuh contractId z:<tid>:<tail>: ${contractId}`);
  }
  if (!Array.isArray(functions) || functions.length === 0) {
    throw new Error('buildAgentGrantRows butuh functions (minimal satu).');
  }
  if (new Set(functions).size !== functions.length) {
    throw new Error(`buildAgentGrantRows: functions duplikat: ${functions.join(', ')}.`);
  }
  for (const fn of functions) {
    if (FORBIDDEN_FUNCTIONS.includes(fn)) {
      throw new Error(
        `Fungsi "${fn}" JANGAN PERNAH di-grant ke agen (store self-only, forget berbahaya, '*' mencakup keduanya).`,
      );
    }
    if (!ALLOWED_FUNCTIONS.includes(fn)) {
      throw new Error(
        `Fungsi "${fn}" tidak ada di daftar yang diizinkan (${ALLOWED_FUNCTIONS.join(', ')}).`,
      );
    }
  }
  if (!Array.isArray(hosts) || hosts.length === 0) {
    throw new Error('buildAgentGrantRows butuh hosts (tanpa hosts = egress ditolak).');
  }
  if (!Array.isArray(scopePaths) || scopePaths.length === 0) {
    throw new Error('buildAgentGrantRows butuh scopePaths (mis. vault + secrets).');
  }
  if (!Number.isInteger(validFromSecs) || !Number.isInteger(validUntilSecs) || validUntilSecs <= validFromSecs) {
    throw new Error('buildAgentGrantRows butuh window yang valid (valid_until_secs > valid_from_secs).');
  }
  const scopes = scopePaths.map((path) => ({ path, access: ['read'] }));
  return functions.map((functionName) => ({
    grantee,
    contract_id: contractId,
    function: functionName,
    scopes,
    ...(versionReq ? { version_req: versionReq } : {}),
    allowed_hosts: [...hosts],
    window: { valid_from_secs: validFromSecs, valid_until_secs: validUntilSecs },
  }));
}

/**
 * Guard terakhir sebelum baris grant dikirim ke node: baris HARUS persis
 * yang diizinkan (fungsi portfolio/check saja, kontrak vault, window ada).
 * Dipakai di run() atas hasil fanOutGrant SDK, dan diuji langsung.
 */
export function assertSafeGrantRows(rows, { grantee, contractId } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('assertSafeGrantRows: tidak ada baris grant untuk dikirim.');
  }
  for (const row of rows) {
    if (FORBIDDEN_FUNCTIONS.includes(row?.function) || !ALLOWED_FUNCTIONS.includes(row?.function)) {
      throw new Error(`assertSafeGrantRows: fungsi "${row?.function}" tidak boleh di-grant — dibatalkan sebelum ke node.`);
    }
    if (grantee && row.grantee !== grantee) {
      throw new Error(`assertSafeGrantRows: grantee baris (${row.grantee}) bukan agen yang dimaksud (${grantee}).`);
    }
    if (contractId && row.contract_id !== contractId) {
      throw new Error(`assertSafeGrantRows: contract_id baris (${row.contract_id}) bukan kontrak vault (${contractId}).`);
    }
    if (!Array.isArray(row.scopes) || row.scopes.some((s) => s?.access?.includes('write') || s?.access?.includes('delete'))) {
      throw new Error('assertSafeGrantRows: scopes grant harus read-only.');
    }
    if (!row.window || !Number.isInteger(row.window.valid_until_secs)) {
      throw new Error('assertSafeGrantRows: baris grant tanpa window kedaluwarsa — dibatalkan.');
    }
  }
  return true;
}

/** Parse argumen CLI. Melempar bila nilai tidak valid. */
export function parseArgs(argv) {
  const args = {
    dryRun: false,
    help: false,
    setupPath: process.env.ORG_AGENT_SETUP || DEFAULT_SETUP_PATH,
    orgDid: process.env.ORG_DID || '',
    agentDid: process.env.AGENT_DID || '',
    ownerDid: process.env.T3N_TENANT_DID || '',
    expiryDays: Number(process.env.DELEGATE_EXPIRY_DAYS || DEFAULT_EXPIRY_DAYS),
    outPath: process.env.DELEGATE_OUT || DEFAULT_OUT_PATH,
    email: process.env.T3N_EMAIL || DEFAULT_EMAIL,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`Flag ${a} butuh nilai.`);
      i += 1;
      return v;
    };
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--setup') args.setupPath = next();
    else if (a === '--org-did') args.orgDid = next();
    else if (a === '--agent-did') args.agentDid = next();
    else if (a === '--owner-did') args.ownerDid = next();
    else if (a === '--expiry-days') args.expiryDays = Number(next());
    else if (a === '--out') args.outPath = next();
    else if (a === '--email') args.email = next();
    else throw new Error(`Flag tidak dikenal: ${a} (lihat --help).`);
  }
  if (!Number.isInteger(args.expiryDays) || args.expiryDays < 1 || args.expiryDays > MAX_EXPIRY_DAYS) {
    throw new Error(`--expiry-days harus bilangan bulat 1–${MAX_EXPIRY_DAYS}.`);
  }
  for (const [flag, did] of [['--org-did', args.orgDid], ['--agent-did', args.agentDid], ['--owner-did', args.ownerDid]]) {
    if (did && !DID_RE.test(did)) throw new Error(`${flag} harus berbentuk did:t3n:<40 hex>: ${did}`);
  }
  return args;
}

export const USAGE = `BrankasKoin delegasi member (T3N testnet) — MENGUBAH STATE EKSTERNAL.
Data owner memberi grant portfolio + check ke agen atas kontrak vault.
Jalankan hanya setelah keputusan Angga (docs/NEXT-STEPS.md §10).

Penggunaan:
  node scripts/delegate-agent.mjs --dry-run
  node scripts/delegate-agent.mjs [--setup out/org-agent-setup.json]
    [--agent-did did:t3n:...] [--org-did did:t3n:...]
    [--owner-did did:t3n:...] [--expiry-days 90]
    [--out out/delegate-agent.json] [--email EMAIL]
  T3N_AGENT_API_KEY=t3n_key_... node scripts/delegate-agent.mjs
    (bila mau sekaligus uji invoke() portfolio lewat agen)

Flag:
  --dry-run        Hanya cetak rencana + baris grant. TIDAK memanggil SDK.
  --setup          File hasil org-agent-setup (default: out/org-agent-setup.json).
  --org-did        Timpa DID org dari file setup.
  --agent-did      Timpa DID agen dari file setup.
  --owner-did      Timpa DID data owner dari file setup.
  --expiry-days    Masa berlaku grant dalam hari (default: 90, maks: 90).
  --out            Path file hasil (default: out/delegate-agent.json).
  --email          Email login OTP (default: angklers@gmail.com).
  --help, -h       Pesan ini.

Catatan:
  - Grant HANYA portfolio + check. store/forget/'*' DITOLAK oleh guard.
  - invoke-test butuh T3N_AGENT_API_KEY (env). Bila tidak diset, langkah
    itu dilewati — grant tetap jalan. apiKey tidak pernah ditulis ke file.
`;

/** Baca + validasi file hasil org-agent-setup (sumber DID org/agen/owner). */
export function loadSetup(setupPath) {
  let setup;
  try {
    setup = JSON.parse(readFileSync(setupPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `Tidak bisa membaca ${setupPath}: ${err.message}. ` +
        'Jalankan scripts/org-agent-setup.mjs dulu, atau timpa dengan --org-did/--agent-did/--owner-did.',
    );
  }
  for (const [field, did] of [['orgDid', setup.orgDid], ['agentDid', setup.agentDid], ['tenantDid', setup.tenantDid]]) {
    if (!did || !DID_RE.test(did)) {
      throw new Error(`File setup ${setupPath} kehilangan ${field} yang valid (did:t3n:<40 hex>).`);
    }
  }
  return setup;
}

function logStep(step, data = {}) {
  console.log(JSON.stringify({ step, ...JSON.parse(redact(data)) }));
}

async function run(args) {
  const setup = loadSetup(args.setupPath);
  const orgDid = args.orgDid || setup.orgDid;
  const agentDid = args.agentDid || setup.agentDid;
  const ownerDid = args.ownerDid || setup.tenantDid;
  const window = grantWindow(args.expiryDays);
  const agentApiKey = process.env.T3N_AGENT_API_KEY || '';

  // Baris grant persis yang akan dikirim (pure builder — bisa ditinjau di --dry-run).
  const plannedRows = buildAgentGrantRows({
    grantee: agentDid,
    contractId: `z:${ownerDid.slice('did:t3n:'.length)}:${VAULT_TAIL}`,
    functions: ALLOWED_FUNCTIONS,
    hosts: DEFAULT_ALLOWED_HOSTS,
    scopePaths: DEFAULT_SCOPE_PATHS,
    versionReq: VAULT_VERSION,
    validFromSecs: window.validFromSecs,
    validUntilSecs: window.validUntilSecs,
  });

  if (args.dryRun) {
    console.log('DRY-RUN — tidak ada yang diubah, tidak ada OTP yang dikirim.');
    console.log('Rencana:');
    console.log(`  1. Login email-OTP ke ${args.email} (kode 1 menit, file .otp-code).`);
    console.log(`  2. updateMemberDelegation(fanOutGrant(...)) — read-merge-write, 3 baris:`);
    console.log(`     grantee ${agentDid} (agen BrankasKoin, org ${orgDid})`);
    console.log(`     contract z:${ownerDid.slice('did:t3n:'.length)}:${VAULT_TAIL} v${VAULT_VERSION}`);
    console.log(`     fungsi portfolio + check + balances — store/forget/'*' TIDAK PERNAH di-grant.`);
    console.log(`     scopes read-only: vault, secrets; hosts: ${DEFAULT_ALLOWED_HOSTS.join(', ')}`);
    console.log(`     window ${window.validFrom} → ${window.validUntil} (${window.days} hari).`);
    console.log('  3. checkDelegation() sesi owner (diagnostik — verdict non-disclosive bukan kegagalan).');
    console.log(
      agentApiKey
        ? '  4. invoke() balances percobaan via apiKey agen (T3N_AGENT_API_KEY diset).'
        : '  4. invoke-test DILEWATI — T3N_AGENT_API_KEY tidak diset (grant tetap jalan).',
    );
    console.log(`  5. Tulis ${args.outPath} (DID, fungsi, expiry, hasil check + invoke-test — TANPA apiKey).`);
    console.log('Baris grant yang akan dikirim (snake_case, sama persis dengan fanOutGrant SDK):');
    console.log(JSON.stringify(plannedRows, null, 2));
    return;
  }

  logStep('start', {
    email: args.email,
    orgDid,
    agentDid,
    ownerDid,
    contractId: plannedRows[0].contract_id,
    functions: ALLOWED_FUNCTIONS,
    expiryDays: window.days,
    validUntil: window.validUntil,
    outPath: args.outPath,
    invokeTest: agentApiKey ? 'apiKey diset (dari env)' : 'dilewati (T3N_AGENT_API_KEY tidak diset)',
  });

  const getOtpCode = createFileOtpCodeReader({
    path: OTP_FILE,
    timeoutMs: 10 * 60 * 1000,
    pollMs: 5_000,
    onWaiting: () => logStep('otp-email-sent', { email: args.email, note: 'InitEmailOtp ack diterima — kode OTP sedang dikirim ke email' }),
  });
  const { t3n, tenantDid } = await connectT3nOtp({ email: args.email, getOtpCode });
  logStep('authenticated', { tenantDid });

  // Grant HARUS diberikan oleh data owner sendiri — sesi login harus cocok
  // dengan ownerDid dari file setup, kalau tidak grant-nya salah pemberi.
  if (tenantDid !== ownerDid) {
    throw new Error(
      `Sesi login (${tenantDid}) bukan data owner (${ownerDid}) — grant harus diberikan oleh pemilik kontrak sendiri. ` +
        'Login dengan email pemilik kontrak, atau periksa --owner-did.',
    );
  }

  // SDK dipakai dari sini (lazy import, setelah sesi terautentikasi).
  const sdk = await import('@terminal3/t3n-sdk');
  const contractName = sdk.canonicalTenantName(tenantDid, VAULT_TAIL);
  if (contractName !== plannedRows[0].contract_id) {
    throw new Error(`Nama kontrak kanonis (${contractName}) tidak cocok dengan rencana (${plannedRows[0].contract_id}).`);
  }

  // Fan-out lewat helper SDK (persis contoh NEXT-STEPS §5), lalu guard
  // terakhir sebelum ke node — guard ini yang menjamin store/forget/'*'
  // tidak pernah lolos meski ada yang mengubah input di atas.
  const rows = sdk.fanOutGrant(
    {
      grantee: agentDid,
      contract_id: contractName,
      scopes: sdk.readOnlyScopes(DEFAULT_SCOPE_PATHS),
      version_req: VAULT_VERSION,
      allowed_hosts: [...DEFAULT_ALLOWED_HOSTS],
      window: { valid_from_secs: window.validFromSecs, valid_until_secs: window.validUntilSecs },
    },
    [...ALLOWED_FUNCTIONS],
  );
  assertSafeGrantRows(rows, { grantee: agentDid, contractId: contractName });
  const { preservedRows } = await t3n.updateMemberDelegation(rows);
  logStep('grant-set', {
    grantee: agentDid,
    contractId: contractName,
    functions: ALLOWED_FUNCTIONS,
    validUntil: window.validUntil,
    preservedRows,
  });

  // Verifikasi lapis 1 — checkDelegation sesi owner (DIAGNOSTIK).
  // Verdict bisa non-disclosive (authorised:false, disclosed:false) dari
  // sesi owner meski grant sudah benar — BUKAN gate kegagalan (pola yang
  // sama di scripts/live-run-grant.mjs). Ground truth adalah invoke-test.
  let delegationCheck = null;
  try {
    delegationCheck = await t3n.checkDelegation({
      contract: contractName,
      pii_did: ownerDid,
      functions: [...ALLOWED_FUNCTIONS],
      scopes: [...DEFAULT_SCOPE_PATHS],
    });
    logStep('delegation-check', { result: JSON.parse(redact(delegationCheck)) });
  } catch (err) {
    logStep('delegation-check-failed', {
      error: String(err?.message ?? err).slice(0, 300),
      note: 'check sesi owner gagal dibaca — lanjut ke invoke-test sebagai ground truth',
    });
  }

  // Verifikasi lapis 2 — invoke() balances lewat agen (GROUND TRUTH).
  // Dilewati bila T3N_AGENT_API_KEY tidak diset; grant tetap jalan.
  let invokeTest;
  if (!agentApiKey) {
    invokeTest = {
      ran: false,
      skipped: true,
      reason:
        'T3N_AGENT_API_KEY tidak diset — ambil apiKey agen dari Secure Vault, ' +
        'lalu jalankan ulang dengan env var itu (atau uji /portofolio di bot setelah deploy).',
    };
    logStep('invoke-test-skipped', { reason: invokeTest.reason });
  } else {
    try {
      const balances = await invokeBalances({
        apiKey: agentApiKey,
        baseUrl: T3N_NODE_URL,
        contractId: contractName,
        contractVersion: VAULT_VERSION,
        piiDid: ownerDid,
      });
      invokeTest = {
        ran: true,
        ok: true,
        assetCount: Array.isArray(balances.assets) ? balances.assets.length : null,
        exchange: balances.exchange ?? null,
        keyFingerprint: balances.key_fingerprint ?? null,
        note: 'invoke() balances via agen berhasil — grant + egress jalan end-to-end.',
      };
      logStep('invoke-test-ok', { result: invokeTest });
    } catch (err) {
      invokeTest = {
        ran: true,
        ok: false,
        error: String(err?.message ?? err).slice(0, 300),
        note: 'invoke() gagal — bila HTTP 403, bedakan tidak-didelegasi vs kredit agen habis via checkDelegation() + cek dana agen.',
      };
      logStep('invoke-test-failed', { result: invokeTest });
    }
  }

  // File hasil — DID, fungsi, expiry, hasil check + invoke-test. TANPA apiKey.
  const result = {
    orgDid,
    agentDid,
    ownerDid,
    contractId: contractName,
    contractVersion: VAULT_VERSION,
    functions: [...ALLOWED_FUNCTIONS],
    allowedHosts: [...DEFAULT_ALLOWED_HOSTS],
    scopes: [...DEFAULT_SCOPE_PATHS],
    window,
    preservedRows: preservedRows ?? [],
    delegationCheck,
    invokeTest,
    grantedAt: new Date().toISOString(),
    note: 'Grant kedaluwarsa 90 hari — perbarui dengan skrip ini sebelum validUntil. apiKey agen TIDAK disimpan di file ini.',
  };
  mkdirSync(dirname(args.outPath), { recursive: true });
  writeFileSync(args.outPath, JSON.stringify(result, null, 2));
  logStep('done', { out: args.outPath, agentDid, contractId: contractName, validUntil: window.validUntil });
  console.log('LANGKAH BERIKUTNYA (di luar skrip ini):');
  console.log('  1. Set T3N_AGENT_API_KEY di Vercel (secret, dari Secure Vault) + deploy bot.');
  console.log('  2. Uji /portofolio di Telegram, lalu repo + video + submit DoraHacks.');
  if (!agentApiKey) {
    console.log('  3. Bila invoke-test tadi dilewati: uji ulang dengan T3N_AGENT_API_KEY diset.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log(USAGE);
    } else {
      await run(args);
    }
  } catch (err) {
    console.error(JSON.stringify({ step: 'failed', error: String(err?.message ?? err).slice(0, 500) }));
    process.exit(1);
  }
}
