/**
 * Jalur panggil agen T3N (stateless invoke) — BrankasKoin.
 *
 * Bot Telegram memanggil kontrak vault LEWAT agen publik org-owned, bukan
 * lewat sesi tenant langsung: satu POST ke `/api/invoke` dengan header
 * `X-T3N-Api-Key` (apiKey agen, `t3n_key_...`), tanpa handshake/session.
 * Cocok untuk webhook/serverless. Modul ini memakai `fetch` mentah (bukan
 * SDK) supaya bisa diuji tanpa import @terminal3/t3n-sdk — bentuk
 * request-nya sama persis dengan `invoke()` SDK (InvokeRequest):
 *   { contract_id, contract_version, function_name, pii_did, input }
 *
 * `pii_did` = DATA OWNER yang diwakili call ini (target delegasi).
 *   - v1 (demo, satu pengguna): DID tenant Angga
 *     (did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063) — pemilik kunci
 *     yang memberi grant `portfolio` + `check` ke agen. BUKAN id Telegram
 *     (`tg:<id>` bukan DID T3N dan tidak punya grant apa pun).
 *   - Multi-user (produksi): setiap pengguna punya tenant sendiri +
 *     memberi grant sendiri (docs/NEXT-STEPS.md §10 keputusan #9).
 *     `ownerDid` di bawah harus diisi per pengguna saat model itu dibangun.
 *
 * Fungsi `portfolio` kontrak mengabaikan `input`-nya (lib.rs: `let _ = req`)
 * dan membaca seal dari `calling_user_did()` — jadi `pii_did` di request
 * inilah yang memilih seal mana yang dipakai. Input dikirim `{}`.
 *
 * Keamanan: apiKey TIDAK PERNAH di-log atau dimasukkan ke pesan error.
 * Respons kontrak adalah agregat (sudah terbukti live 1 Des 2026,
 * out/live-portfolio.json: 244 aset, total Rp3.291.687.580).
 *
 * Env:
 *   T3N_AGENT_API_KEY — apiKey agen org-owned (dari Secure Vault; WAJIB
 *     untuk jalur ini; tanpa ini server memakai holdings mock seperti dulu).
 *   T3N_TENANT_DID   — DID data owner (default: tenant Angga di atas).
 *   T3N_NODE_URL     — node T3N (default: testnet SG).
 */

import { T3nNotConfigured } from './t3n.js';

export const T3N_NODE_URL = 'https://cn-api.sg.testnet.t3n.terminal3.io';
/** DID tenant Angga — data owner untuk demo v1 (bukan rahasia; sudah di README + out/live-run.json). */
export const DEFAULT_OWNER_DID = 'did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063';
export const VAULT_TAIL = 'brankaskoin-vault';
export const VAULT_VERSION = '0.4.0';

/** Nama kontrak kanonis z:<tid>:brankaskoin-vault dari DID tenant. */
export function contractNameFor(tenantDid) {
  if (!tenantDid || typeof tenantDid !== 'string' || !tenantDid.startsWith('did:t3n:')) {
    throw new Error('contractNameFor butuh tenantDid did:t3n:...');
  }
  return `z:${tenantDid.slice('did:t3n:'.length)}:${VAULT_TAIL}`;
}

/**
 * Panggil fungsi `portfolio` kontrak vault lewat agen (stateless invoke).
 * Mengembalikan objek agregat kontrak apa adanya:
 * { exchange, key_fingerprint, assets: [{symbol, amount, price_idr,
 *   value_idr, change_24h}], total_idr, total_change_24h_pct, unpriced }.
 * Melempar bila HTTP bukan 2xx (tanpa menyertakan body — mengikuti
 * InvokeError SDK yang menyembunyikan body) atau bila responsnya bukan
 * objek portfolio yang valid. apiKey tidak pernah muncul di error.
 */
export async function invokePortfolio({
  apiKey,
  baseUrl = T3N_NODE_URL,
  contractId,
  contractVersion = VAULT_VERSION,
  piiDid,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  if (!apiKey) {
    throw new T3nNotConfigured(
      'invokePortfolio butuh apiKey agen (T3N_AGENT_API_KEY). ' +
        'Jalankan scripts/org-agent-setup.mjs dulu, lalu simpan apiKey ke Secure Vault.',
    );
  }
  if (!contractId) throw new Error('invokePortfolio butuh contractId (z:<tid>:brankaskoin-vault).');
  if (!piiDid) throw new Error('invokePortfolio butuh piiDid (DID data owner).');
  const url = `${String(baseUrl).replace(/\/$/, '')}/api/invoke`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-T3N-Api-Key': apiKey },
      body: JSON.stringify({
        contract_id: contractId,
        contract_version: contractVersion,
        function_name: 'portfolio',
        pii_did: piiDid,
        input: {},
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`invoke() portfolio gagal di transport: ${err?.message ?? err} (apiKey tidak disertakan)`);
  }
  if (!res.ok) {
    // 403 di sini ambigu: "tidak didelegasi" dan "kredit agen habis" terlihat
    // sama — diagnosis dengan checkDelegation() + cek dana agen (NEXT-STEPS §5).
    throw new Error(
      `invoke() portfolio ditolak: HTTP ${res.status} (apiKey tidak disertakan; ` +
        'bila 403, bedakan tidak-didelegasi vs kredit-habis via checkDelegation)',
    );
  }
  let body = await res.json().catch(() => null);
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      throw new Error('invoke() portfolio: respons bukan JSON yang valid.');
    }
  }
  if (!body || typeof body !== 'object' || !Array.isArray(body.assets)) {
    throw new Error('invoke() portfolio: respons bukan objek portfolio (tanpa assets).');
  }
  return body;
}

/**
 * Panggil fungsi `balances` kontrak vault lewat agen (stateless invoke).
 * Mengembalikan holdings mentah kontrak apa adanya:
 * { exchange, key_fingerprint, assets: [{symbol, amount}] }.
 * TANPA harga dan TANPA panggilan CMC — inilah jalur yang dipakai bot
 * /portofolio, jadi ia jalan walau sumber harga keyless dibatasi.
 * Melempar bila HTTP bukan 2xx (tanpa menyertakan body — mengikuti
 * InvokeError SDK yang menyembunyikan body) atau bila responsnya bukan
 * objek balances yang valid. apiKey tidak pernah muncul di error.
 */
export async function invokeBalances({
  apiKey,
  baseUrl = T3N_NODE_URL,
  contractId,
  contractVersion = VAULT_VERSION,
  piiDid,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  if (!apiKey) {
    throw new T3nNotConfigured(
      'invokeBalances butuh apiKey agen (T3N_AGENT_API_KEY). ' +
        'Jalankan scripts/org-agent-setup.mjs dulu, lalu simpan apiKey ke Secure Vault.',
    );
  }
  if (!contractId) throw new Error('invokeBalances butuh contractId (z:<tid>:brankaskoin-vault).');
  if (!piiDid) throw new Error('invokeBalances butuh piiDid (DID data owner).');
  const url = `${String(baseUrl).replace(/\/$/, '')}/api/invoke`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-T3N-Api-Key': apiKey },
      body: JSON.stringify({
        contract_id: contractId,
        contract_version: contractVersion,
        function_name: 'balances',
        pii_did: piiDid,
        input: {},
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`invoke() balances gagal di transport: ${err?.message ?? err} (apiKey tidak disertakan)`);
  }
  if (!res.ok) {
    // 403 di sini ambigu: "tidak didelegasi" dan "kredit agen habis" terlihat
    // sama — diagnosis dengan checkDelegation() + cek dana agen (NEXT-STEPS §5).
    throw new Error(
      `invoke() balances ditolak: HTTP ${res.status} (apiKey tidak disertakan; ` +
        'bila 403, bedakan tidak-didelegasi vs kredit-habis via checkDelegation)',
    );
  }
  let body = await res.json().catch(() => null);
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      throw new Error('invoke() balances: respons bukan JSON yang valid.');
    }
  }
  if (!body || typeof body !== 'object' || !Array.isArray(body.assets)) {
    throw new Error('invoke() balances: respons bukan objek balances (tanpa assets).');
  }
  for (const a of body.assets) {
    if (!a || typeof a.symbol !== 'string' || typeof a.amount !== 'number') {
      throw new Error('invoke() balances: aset tanpa symbol/amount.');
    }
  }
  return body;
}

/**
 * Panggil fungsi `check` kontrak vault lewat agen (stateless invoke).
 * Menanyakan satu rule, `has_key`, dan mengembalikan boolean: apakah ada
 * kunci tersegel untuk data owner (`pii_did`) ini. Kontrak hanya
 * mengembalikan `answers`, bukan seal-nya — exchange + fingerprint diambil
 * dari hasil invoke `portfolio` oleh holdingsSource (lihat bawah).
 * Bentuk respons diterima dalam tiga bungkus: `{ answers: {...} }` langsung,
 * `{ result: { answers: {...} } }`, atau `{ result: { has_key } }` / flat.
 * Melempar bila HTTP bukan 2xx (tanpa menyertakan body — apiKey tidak pernah
 * muncul di error).
 */
export async function invokeCheck({
  apiKey,
  baseUrl = T3N_NODE_URL,
  contractId,
  contractVersion = VAULT_VERSION,
  piiDid,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
} = {}) {
  if (!apiKey) {
    throw new T3nNotConfigured(
      'invokeCheck butuh apiKey agen (T3N_AGENT_API_KEY). ' +
        'Jalankan scripts/org-agent-setup.mjs dulu, lalu simpan apiKey ke Secure Vault.',
    );
  }
  if (!contractId) throw new Error('invokeCheck butuh contractId (z:<tid>:brankaskoin-vault).');
  if (!piiDid) throw new Error('invokeCheck butuh piiDid (DID data owner).');
  const url = `${String(baseUrl).replace(/\/$/, '')}/api/invoke`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-T3N-Api-Key': apiKey },
      body: JSON.stringify({
        contract_id: contractId,
        contract_version: contractVersion,
        function_name: 'check',
        pii_did: piiDid,
        input: { rules: { has_key: true } },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new Error(`invoke() check gagal di transport: ${err?.message ?? err} (apiKey tidak disertakan)`);
  }
  if (!res.ok) {
    throw new Error(
      `invoke() check ditolak: HTTP ${res.status} (apiKey tidak disertakan; ` +
        'bila 403, bedakan tidak-didelegasi vs kredit-habis via checkDelegation)',
    );
  }
  let body = await res.json().catch(() => null);
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      throw new Error('invoke() check: respons bukan JSON yang valid.');
    }
  }
  const answers =
    body?.answers ?? body?.result?.answers ?? body?.result ?? body ?? null;
  if (!answers || typeof answers !== 'object' || typeof answers.has_key !== 'boolean') {
    throw new Error('invoke() check: respons tanpa jawaban has_key.');
  }
  return answers.has_key;
}

/**
 * Vault untuk jalur agen T3N: `getSeal` menanyakan `check` lewat agen
 * (stateless invoke) dan mengembalikan seal penanda bila kunci pemilik sudah
 * tersegel di TEE. `exchange` + `keyFingerprint` sengaja null di sini —
 * `check` tidak mengembalikannya — dan diisi holdingsSource dari hasil
 * invoke (`balances`/`portfolio`) sebelum agent membacanya (lihat
 * createAgentHoldingsSource).
 * `storeSeal` / `forgetSeal` melempar: agen hanya didelegasi `portfolio` +
 * `check`; menyegel/menghapus kunci hanya bisa lewat sesi pemilik.
 */
export function createAgentVault({
  apiKey,
  ownerDid = DEFAULT_OWNER_DID,
  baseUrl = T3N_NODE_URL,
  contractVersion = VAULT_VERSION,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!apiKey) {
    throw new T3nNotConfigured(
      'Jalur agen T3N butuh T3N_AGENT_API_KEY. Tanpa ini, server memakai holdings mock seperti dulu.',
    );
  }
  const contractId = contractNameFor(ownerDid);
  return {
    kind: 't3n-agent',
    async getSeal(userDid) {
      const hasKey = await invokeCheck({
        apiKey,
        baseUrl,
        contractId,
        contractVersion,
        piiDid: ownerDid,
        fetchImpl,
      });
      if (!hasKey) return null;
      return { userDid, exchange: null, keyFingerprint: null };
    },
    async storeSeal() {
      throw new Error(
        'Kunci tidak bisa disegel dari bot — kunci pemilik sudah tersegel di TEE. /kunci hanya untuk demo lokal.',
      );
    },
    async forgetSeal() {
      throw new Error(
        'Segel kunci tidak bisa dihapus dari bot — agen hanya didelegasi portfolio + check. Hapus lewat sesi pemilik bila perlu.',
      );
    },
  };
}

/**
 * Bangun vault agen dari env — dipakai src/server.js. Mengembalikan `null`
 * bila T3N_AGENT_API_KEY tidak diset (server lalu memakai vault lokal).
 * TIDAK PERNAH melempar karena env kosong.
 */
export function createAgentVaultFromEnv(env = process.env, deps = {}) {
  const apiKey = env.T3N_AGENT_API_KEY || '';
  if (!apiKey) return null;
  return createAgentVault({
    apiKey,
    ownerDid: env.T3N_TENANT_DID || DEFAULT_OWNER_DID,
    baseUrl: env.T3N_NODE_URL || T3N_NODE_URL,
    ...deps,
  });
}

/**
 * holdingsSource untuk BrankasKoinAgent yang memanggil kontrak LEWAT agen:
 * `async (userDid, seal) => [{ symbol, amount }]`.
 *
 * `functionName` (default `'balances'`, v0.4.0+): jalur bot — holdings
 * mentah tanpa harga, tanpa panggilan CMC, jadi /portofolio jalan walau
 * sumber harga keyless dibatasi. `'portfolio'` tetap tersedia (agregat
 * dari enclave, butuh sumber harga hidup); agent tetap menghitung ulang
 * harga IDR lewat CMC di kedua jalur (perilaku bot tidak berubah:
 * /portofolio tetap dirender dari computePortfolio lokal).
 * `seal.exchange` dicocokkan dengan `exchange` hasil invoke — bila beda,
 * ada yang salah dengan seal/kunci, jadi gagal saja.
 *
 * `userDid` (id Telegram `tg:<id>`) TIDAK dipakai sebagai pii_did — lihat
 * catatan di atas: pii_did selalu `ownerDid` (data owner yang memberi grant).
 */
export function createAgentHoldingsSource({
  apiKey,
  ownerDid = DEFAULT_OWNER_DID,
  baseUrl = T3N_NODE_URL,
  contractVersion = VAULT_VERSION,
  functionName = 'balances',
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!apiKey) {
    throw new T3nNotConfigured(
      'Jalur agen T3N butuh T3N_AGENT_API_KEY. Tanpa ini, server memakai holdings mock seperti dulu.',
    );
  }
  if (functionName !== 'balances' && functionName !== 'portfolio') {
    throw new Error(`createAgentHoldingsSource: functionName harus 'balances' atau 'portfolio', bukan '${functionName}'.`);
  }
  const contractId = contractNameFor(ownerDid);
  const invoke = functionName === 'balances' ? invokeBalances : invokePortfolio;
  return async (userDid, seal) => {
    const result = await invoke({
      apiKey,
      baseUrl,
      contractId,
      contractVersion,
      piiDid: ownerDid,
      fetchImpl,
    });
    if (seal?.exchange && result.exchange && seal.exchange !== result.exchange) {
      throw new Error(
        `Hasil invoke exchange-nya ${result.exchange}, seal-nya ${seal.exchange} — tidak cocok, batal.`,
      );
    }
    // Isi seal dari hasil invoke: `check` hanya mengembalikan has_key, jadi
    // exchange + fingerprint seal datang dari sini (agent membacanya setelah
    // holdingsSource dipanggil). Seal diteruskan by-reference, jadi mutasi
    // ini terlihat oleh agent.getPortfolio.
    if (seal && typeof seal === 'object') {
      if (!seal.exchange) seal.exchange = result.exchange ?? null;
      if (!seal.keyFingerprint) seal.keyFingerprint = result.key_fingerprint ?? null;
    }
    return result.assets.map((a) => ({ symbol: String(a.symbol).toUpperCase(), amount: Number(a.amount) }));
  };
}

/**
 * Bangun holdingsSource agen dari env — dipakai src/server.js. Mengembalikan
 * `null` bila T3N_AGENT_API_KEY tidak diset (server lalu memakai perilaku
 * lama: holdings mock kosong). TIDAK PERNAH melempar karena env kosong.
 */
export function createHoldingsSourceFromEnv(env = process.env, deps = {}) {
  const apiKey = env.T3N_AGENT_API_KEY || '';
  if (!apiKey) return null;
  return createAgentHoldingsSource({
    apiKey,
    ownerDid: env.T3N_TENANT_DID || DEFAULT_OWNER_DID,
    baseUrl: env.T3N_NODE_URL || T3N_NODE_URL,
    ...deps,
  });
}
