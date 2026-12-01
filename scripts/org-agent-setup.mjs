/**
 * BrankasKoin org + agent setup (Terminal 3 T3N) — PERSIAPAN, BUKAN EKSEKUSI
 * OTOMATIS. Skrip ini HANYA berjalan bila dipanggil eksplisit oleh Angga.
 *
 * Menjalankan skrip ini MENGUBAH STATE EKSTERNAL (membuat organisation,
 * agen, pendanaan, dan kartu publik di T3N testnet). Jangan jalankan tanpa
 * keputusan Angga atas docs/NEXT-STEPS.md §10:
 *   #1 nama organisation, #2 nama agen, #3 deskripsi kartu,
 *   #5 x402Support, #6 jumlah dana awal, #7 rute eksekusi (skrip ini = rute B,
 *   SDK via login email-OTP), #8 penyimpanan apiKey agen.
 *
 * Urutan (docs/NEXT-STEPS.md §9 butir 2, §2–§4):
 *   login email-OTP -> guard myOrgs() -> createOrganisation ->
 *   createAgent (TANPA initialCredits) -> fundAgent dari saldo pribadi ->
 *   agentCardSet -> agentCardPublish -> verifikasi GET /api/agent-card/<did>.
 *
 * Keamanan apiKey agen (`t3n_key_...`):
 *   - Dikembalikan TEPAT SEKALI oleh createAgent, tidak pernah disimpan
 *     atau bisa dipulihkan. Skrip ini mencetaknya SEKALI ke stdout di blok
 *     bertanda, dengan peringatan: simpan SEGERA ke Secure Vault
 *     (seperti konektor custom.terminal3). Hilang = buat agen baru.
 *   - apiKey TIDAK PERNAH ditulis ke file hasil, log, atau repo. File
 *     out/org-agent-setup.json hanya berisi DID org, DID agen, keyId,
 *     nama, URL kartu, dan jumlah dana. Semua baris log JSON lain
 *     melewati redact() (menyembunyikan t3n_key_... dan surrogate).
 *
 * Guard org (org TIDAK idempotent — satu call = satu org baru):
 *   - t3n.myOrgs() dicek DULU. Bila sudah ada org, skrip BERHENTI dan
 *     menampilkan DID org yang ada; jalankan ulang dengan --org-did <did>
 *     untuk memakai org yang sudah ada. Jangan buat org baru karena lupa DID.
 *
 * Jalankan:
 *   node scripts/org-agent-setup.mjs --dry-run
 *     (hanya mencetak rencana + memvalidasi agent-card.json; TIDAK
 *      memanggil SDK, TIDAK mengirim OTP, TIDAK mengubah apa pun)
 *   node scripts/org-agent-setup.mjs [--org-name BrankasKoin]
 *     [--agent-name BrankasKoin] [--fund-credits 50] [--org-did did:t3n:...]
 *     [--card agent-card.json] [--out out/org-agent-setup.json]
 *     [--email angklers@gmail.com]
 *
 * Login memakai pola yang sama dengan scripts/live-run-grant.mjs:
 * connectT3nOtp + createFileOtpCodeReader (file .otp-code, dihapus saat
 * dibaca, kode OTP tidak pernah di-log). Satu login OTP saat eksekusi —
 * Angga merelay kode (TTL 1 menit).
 *
 * Langkah SETELAH skrip ini (bukan bagian skrip): delegasi member
 * (member edge) — beri grant `portfolio` + `check` ke agen atas kontrak
 * vault (docs/NEXT-STEPS.md §5). Tanpa grant, invoke() agen ditolak
 * `Forbidden (function_not_delegated)` sebelum kontrak jalan. Kartu ≠ izin.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectT3nOtp, createFileOtpCodeReader } from '../src/t3n.js';

/** Nama default — PLACEHOLDER menunggu konfirmasi Angga (NEXT-STEPS §10 #1-#2). */
export const DEFAULT_ORG_NAME = 'BrankasKoin';
export const DEFAULT_AGENT_NAME = 'BrankasKoin';
/** Dana awal default 50 kredit (NEXT-STEPS §10 #6, usulan; butuh persetujuan Angga). */
export const DEFAULT_FUND_CREDITS = 50;
export const DEFAULT_CARD_PATH = 'agent-card.json';
export const DEFAULT_OUT_PATH = 'out/org-agent-setup.json';
export const DEFAULT_EMAIL = 'angklers@gmail.com';
export const PENDING_AGENT_DID = 'did:t3n:PENDING_AGENT_DID';
/** Batas ukuran kartu ERC-8004: < 16 KiB (divalidasi SDK + kontrak). */
export const MAX_CARD_BYTES = 16 * 1024;

const OTP_FILE = process.env.OTP_CODE_FILE || new URL('../.otp-code', import.meta.url).pathname;

/** Sembunyikan materi rahasia dari baris log JSON (apiKey agen, surrogate, alamat panjang). */
export function redact(value) {
  const text = JSON.stringify(value);
  return text
    .replace(/t3n_key_[A-Za-z0-9_.-]+/g, 't3n_key:<redacted>')
    .replace(/hsurr:[A-Za-z0-9_-]+/g, 'hsurr:<redacted>')
    .replace(/0x[0-9a-fA-F]{40,}/g, (m) => (m.length > 42 ? `${m.slice(0, 10)}…<redacted>` : m));
}

/** Parse argumen CLI. Melempar bila nilai tidak valid. */
export function parseArgs(argv) {
  const args = {
    dryRun: false,
    help: false,
    orgName: process.env.ORG_NAME || DEFAULT_ORG_NAME,
    agentName: process.env.AGENT_NAME || DEFAULT_AGENT_NAME,
    orgDid: process.env.ORG_DID || '',
    fundCredits: Number(process.env.FUND_CREDITS || DEFAULT_FUND_CREDITS),
    cardPath: process.env.AGENT_CARD_PATH || DEFAULT_CARD_PATH,
    outPath: process.env.ORG_AGENT_OUT || DEFAULT_OUT_PATH,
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
    else if (a === '--org-name') args.orgName = next();
    else if (a === '--agent-name') args.agentName = next();
    else if (a === '--org-did') args.orgDid = next();
    else if (a === '--fund-credits') args.fundCredits = Number(next());
    else if (a === '--card') args.cardPath = next();
    else if (a === '--out') args.outPath = next();
    else if (a === '--email') args.email = next();
    else throw new Error(`Flag tidak dikenal: ${a} (lihat --help).`);
  }
  if (!args.orgName || Buffer.byteLength(args.orgName, 'utf8') > 128) {
    throw new Error('Nama organisation harus 1–128 byte.');
  }
  if (!args.agentName || Buffer.byteLength(args.agentName, 'utf8') > 128) {
    throw new Error('Nama agen harus 1–128 byte.');
  }
  if (!Number.isFinite(args.fundCredits) || args.fundCredits <= 0) {
    throw new Error('--fund-credits harus angka lebih dari 0.');
  }
  if (args.orgDid && !/^did:t3n:[0-9a-f]{40}$/i.test(args.orgDid)) {
    throw new Error('--org-did harus berbentuk did:t3n:<40 hex>.');
  }
  return args;
}

export const USAGE = `BrankasKoin org + agent setup (T3N testnet) — MENGUBAH STATE EKSTERNAL.
Jalankan hanya setelah keputusan Angga (docs/NEXT-STEPS.md §10).

Penggunaan:
  node scripts/org-agent-setup.mjs --dry-run
  node scripts/org-agent-setup.mjs [--org-name NAMA] [--agent-name NAMA]
    [--fund-credits N] [--org-did did:t3n:...] [--card FILE] [--out FILE]
    [--email EMAIL]

Flag:
  --dry-run        Hanya cetak rencana + validasi kartu. TIDAK memanggil SDK.
  --org-name       Nama organisation (default: BrankasKoin — PLACEHOLDER).
  --agent-name     Nama agen (default: BrankasKoin — PLACEHOLDER).
  --org-did        Pakai organisation yang sudah ada (lewati createOrganisation).
  --fund-credits   Dana awal agen dari saldo pribadi, dalam kredit
                   (default: 50; 1 kredit = 1.000.000 base units).
  --card           Path agent-card.json (default: agent-card.json).
  --out            Path file hasil tanpa apiKey (default: out/org-agent-setup.json).
  --email          Email login OTP (default: angklers@gmail.com).
  --help, -h       Pesan ini.
`;

/**
 * Finalisasi kartu agen untuk card-set: hapus semua key draf berawalan '_'
 * (mis. `_draft` di agent-card.json — penanda placeholder, BUKAN bagian
 * kartu ERC-8004), ganti endpoint DID placeholder dengan DID agen asli,
 * lalu validasi (field wajib + ukuran < 16 KiB). Mengembalikan string JSON.
 * `allowPlaceholder: true` hanya untuk --dry-run (belum ada DID agen).
 */
export function finalizeAgentCard(card, agentDid, { allowPlaceholder = false } = {}) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    throw new Error('Kartu agen harus berupa objek JSON.');
  }
  const stripDraftKeys = (value) => {
    if (Array.isArray(value)) return value.map(stripDraftKeys);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([k]) => !k.startsWith('_'))
          .map(([k, v]) => [k, stripDraftKeys(v)]),
      );
    }
    return value;
  };
  const clean = stripDraftKeys(card);
  const required = ['type', 'name', 'description', 'services', 'x402Support', 'active', 'registrations', 'supportedTrust'];
  for (const field of required) {
    if (clean[field] === undefined) throw new Error(`Kartu agen kehilangan field wajib: ${field}.`);
  }
  if (!Array.isArray(clean.services) || clean.services.length === 0) {
    throw new Error('Kartu agen butuh minimal satu service.');
  }
  if (typeof clean.name !== 'string' || !clean.name) {
    throw new Error('Kartu agen butuh name yang tidak kosong.');
  }
  if (!agentDid || typeof agentDid !== 'string') {
    throw new Error('finalizeAgentCard butuh agentDid.');
  }
  const isPlaceholder = agentDid === PENDING_AGENT_DID;
  if (isPlaceholder && !allowPlaceholder) {
    throw new Error('DID agen masih placeholder — kartu tidak boleh di-publish sebelum agen dibuat.');
  }
  if (!isPlaceholder && !/^did:t3n:[0-9a-f]{40}$/i.test(agentDid)) {
    throw new Error(`agentDid tidak berbentuk did:t3n:<40 hex>: ${agentDid}`);
  }
  let replaced = false;
  clean.services = clean.services.map((service) => {
    if (service && service.endpoint === PENDING_AGENT_DID) {
      replaced = true;
      return { ...service, endpoint: agentDid };
    }
    return service;
  });
  if (!isPlaceholder && !replaced) {
    throw new Error('Kartu agen tidak punya service DID dengan endpoint placeholder — periksa agent-card.json.');
  }
  const json = JSON.stringify(clean, null, 2);
  if (Buffer.byteLength(json, 'utf8') >= MAX_CARD_BYTES) {
    throw new Error(`Kartu agen ${Buffer.byteLength(json, 'utf8')} byte — melebihi batas 16 KiB.`);
  }
  return json;
}

function loadCard(cardPath) {
  try {
    return JSON.parse(readFileSync(cardPath, 'utf8'));
  } catch (err) {
    throw new Error(`Tidak bisa membaca kartu ${cardPath}: ${err.message}`);
  }
}

function logStep(step, data = {}) {
  console.log(JSON.stringify({ step, ...JSON.parse(redact(data)) }));
}

async function run(args) {
  // --dry-run: TIDAK ada import SDK, TIDAK ada OTP, TIDAK ada perubahan state.
  if (args.dryRun) {
    const card = loadCard(args.cardPath);
    const finalized = finalizeAgentCard(card, PENDING_AGENT_DID, { allowPlaceholder: true });
    console.log('DRY-RUN — tidak ada yang diubah, tidak ada OTP yang dikirim.');
    console.log('Rencana:');
    console.log(`  1. Login email-OTP ke ${args.email} (kode 1 menit, file .otp-code).`);
    console.log(`  2. Guard: t3n.myOrgs() — bila sudah ada org, BERHENTI (pakai --org-did).`);
    console.log(`     ${args.orgDid ? `Org dipakai: ${args.orgDid} (createOrganisation dilewati).` : `Org dibuat: "${args.orgName}" (1–128 byte, tidak idempotent).`}`);
    console.log(`  3. Cek saldo pribadi (t3n.getBalance) — butuh ≥ ${args.fundCredits} kredit untuk dana awal.`);
    console.log(`  4. createAgent("${args.agentName}") — TANPA initialCredits (saldo org nol).`);
    console.log(`     apiKey agen dicetak SEKALI ke stdout — simpan ke Secure Vault.`);
    console.log(`  5. fundAgent ${args.fundCredits} kredit dari saldo pribadi (toBaseUnits).`);
    console.log('  6. agentCardSet + agentCardPublish (owner = org, kartu dari agent-card.json).');
    console.log('  7. Verifikasi publik: GET /api/agent-card/<agent-did> (tanpa auth).');
    console.log(`  8. Tulis ${args.outPath} (DID org, DID agen, keyId — TANPA apiKey).`);
    console.log(`Kartu final (placeholder DID, ${Buffer.byteLength(finalized, 'utf8')} byte, batas 16 KiB):`);
    console.log(finalized);
    console.log('Langkah SETELAH skrip: delegasi member — grant portfolio + check ke agen (docs/NEXT-STEPS.md §5).');
    return;
  }

  logStep('start', { email: args.email, orgName: args.orgName, agentName: args.agentName, fundCredits: args.fundCredits, orgDid: args.orgDid || null, cardPath: args.cardPath, outPath: args.outPath });

  const getOtpCode = createFileOtpCodeReader({
    path: OTP_FILE,
    timeoutMs: 10 * 60 * 1000,
    pollMs: 5_000,
    onWaiting: () => logStep('otp-email-sent', { email: args.email, note: 'InitEmailOtp ack diterima — kode OTP sedang dikirim ke email' }),
  });
  const { t3n, tenantDid } = await connectT3nOtp({ email: args.email, getOtpCode });
  logStep('authenticated', { tenantDid });

  // Guard org — org TIDAK idempotent. Bila sudah ada org dan --org-did tidak
  // diberikan, BERHENTI (jangan buat org kedua karena lupa DID).
  const myOrgs = (await t3n.myOrgs()).map((d) => (typeof d === 'string' ? d : d.value));
  logStep('my-orgs', { orgs: myOrgs });
  let orgDid = args.orgDid;
  if (orgDid) {
    if (!myOrgs.includes(orgDid)) {
      throw new Error(
        `Org ${orgDid} tidak ada di myOrgs() — periksa DID-nya (mungkin salah ketik, atau org itu milik identitas lain).`,
      );
    }
    logStep('org-reused', { orgDid, note: 'createOrganisation dilewati' });
  } else if (myOrgs.length > 0) {
    throw new Error(
      `Sudah ada ${myOrgs.length} organisation: ${myOrgs.join(', ')}. ` +
        'Jalankan ulang dengan --org-did <did> untuk memakai salah satunya — jangan buat org baru.',
    );
  } else {
    const created = await t3n.createOrganisation(args.orgName);
    orgDid = typeof created === 'string' ? created : created.value;
    logStep('org-created', { orgDid, name: args.orgName });
  }

  // SDK dipakai dari sini (lazy import, setelah sesi terautentikasi).
  const sdk = await import('@terminal3/t3n-sdk');
  const nodeUrl = sdk.getNodeUrl();

  // Cek saldo pribadi sebelum mendanai agen (walkthrough: 5 kredit; kami 50).
  let balance = null;
  try {
    balance = await t3n.getBalance();
    logStep('balance', { balance: JSON.parse(redact(balance)) });
    const available = typeof balance?.available === 'number' ? balance.available : null;
    if (available !== null && available < sdk.toBaseUnits(args.fundCredits)) {
      throw new Error(
        `Saldo pribadi ${sdk.formatTokens(available)} kurang dari dana awal ${args.fundCredits} kredit. ` +
          'Top-up / kurangi --fund-credits, lalu ulangi (org + agen tetap ada, dana bisa ditambah nanti).',
      );
    }
  } catch (err) {
    if (err.message.includes('Saldo pribadi')) throw err;
    logStep('balance-check-failed', { error: String(err?.message ?? err).slice(0, 300), note: 'lanjut tanpa cek saldo — fundAgent akan gagal sendiri bila saldo kurang' });
  }

  // Buat agen — TANPA initialCredits (dana diambil dari saldo org yang nol,
  // sehingga pembuatan GAGAL bila diisi). apiKey dikembalikan tepat sekali.
  const agent = await t3n.createAgent(orgDid, args.agentName);
  const agentDid = agent.agentDid?.value ?? agent.agentDid;
  const apiKey = agent.apiKey;
  const keyId = agent.keyId;
  if (!agentDid || !apiKey || !keyId) {
    throw new Error('createAgent tidak mengembalikan agentDid/apiKey/keyId — periksa respons SDK.');
  }
  logStep('agent-created', { agentDid, keyId, organisationDid: orgDid });

  // apiKey dicetak SEKALI — blok ini satu-satunya tempat apiKey muncul.
  // Simpan SEGERA ke Secure Vault (seperti konektor custom.terminal3).
  // JANGAN ke repo, log, atau chat. Hilang = buat agen baru.
  console.log('='.repeat(64));
  console.log('API KEY AGEN — HANYA DITAMPILKAN SEKALI, SIMPAN SEKARANG');
  console.log('Simpan ke Secure Vault sebagai T3N_AGENT_API_KEY.');
  console.log('JANGAN tulis ke repo, log, atau chat. Hilang = buat agen baru.');
  console.log(`AGENT_API_KEY=${apiKey}`);
  console.log('='.repeat(64));

  // Danai agen dari saldo pribadi pemanggil (default: TANPA fromOrg —
  // saldo org nol). Agen baru mulai dari nol kredit.
  const { seqNo } = await t3n.fundAgent(agentDid, sdk.toBaseUnits(args.fundCredits), {
    note: 'BrankasKoin initial funding',
  });
  logStep('agent-funded', { agentDid, credits: args.fundCredits, seqNo });

  // Kartu: finalisasi (hapus key draf, ganti DID placeholder) lalu set + publish.
  const cardJson = finalizeAgentCard(loadCard(args.cardPath), agentDid);
  const orgData = sdk.createOrgDataClientFromSession(t3n, nodeUrl);
  try {
    await orgData.agentCardSet({ ownerDid: orgDid, agentDid, card: cardJson });
  } catch (err) {
    // Pada tee:org-data/contracts < 2.10.0, hanya scope writer yang boleh
    // menulis kartu (admin org belum cukup). Beri akses sekali lalu coba lagi.
    logStep('card-set-retry-writers', { error: String(err?.message ?? err).slice(0, 300), note: 'menambah diri sendiri sebagai writer scope agent-cards, lalu coba card-set sekali lagi' });
    await orgData.setWriters({ orgDid, scope: 'agent-cards', writers: [tenantDid] });
    await orgData.agentCardSet({ ownerDid: orgDid, agentDid, card: cardJson });
  }
  logStep('card-set', { ownerDid: orgDid, agentDid, bytes: Buffer.byteLength(cardJson, 'utf8') });
  await orgData.agentCardPublish({ ownerDid: orgDid, agentDid });
  const cardUrl = `${nodeUrl.replace(/\/$/, '')}/api/agent-card/${agentDid}`;
  logStep('card-published', { cardUrl });

  // Verifikasi publik tanpa auth: kartu harus tersaji verbatim.
  const verifyRes = await fetch(cardUrl, { signal: AbortSignal.timeout(15000) });
  if (!verifyRes.ok) {
    throw new Error(`Verifikasi kartu gagal: GET ${cardUrl} -> HTTP ${verifyRes.status}. Kartu ter-publish tapi belum tersaji.`);
  }
  const servedCard = await verifyRes.json();
  if (servedCard?.name !== JSON.parse(cardJson).name) {
    throw new Error('Kartu tersaji tapi namanya tidak cocok dengan yang di-publish — periksa manual.');
  }
  logStep('card-verified', { cardUrl, name: servedCard.name });

  // File hasil — DID + keyId SAJA, TANPA apiKey (itu hanya di stdout + Secure Vault).
  const result = {
    orgDid,
    orgName: args.orgName,
    agentDid,
    agentName: args.agentName,
    keyId,
    cardUrl,
    fundedCredits: args.fundCredits,
    fundSeqNo: seqNo,
    tenantDid,
    createdAt: new Date().toISOString(),
    note: 'apiKey agen TIDAK disimpan di file ini — hanya tampil sekali di stdout saat setup; simpan ke Secure Vault.',
  };
  mkdirSync(dirname(args.outPath), { recursive: true });
  writeFileSync(args.outPath, JSON.stringify(result, null, 2));
  logStep('done', { out: args.outPath, orgDid, agentDid, cardUrl });
  console.log('LANGKAH BERIKUTNYA (di luar skrip ini):');
  console.log('  1. Delegasi member — grant portfolio + check ke agen atas kontrak vault');
  console.log('     (docs/NEXT-STEPS.md §5; tanpa grant, invoke() agen ditolak function_not_delegated).');
  console.log('  2. Set T3N_AGENT_API_KEY di Vercel (secret, dari Secure Vault) + deploy bot.');
  console.log('  3. Uji /portofolio di Telegram, lalu repo + video + submit DoraHacks.');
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
