/**
 * BrankasKoin diagnosa fuel agen + top-up (Terminal 3 T3N).
 * TULIS SCRIPT SAJA — skrip ini HANYA berjalan bila dipanggil eksplisit.
 *
 * Konteks (terverifikasi 1 Des 2026):
 *   - Org did:t3n:23e9ee6a457456177db61f7f23586a58a96bd6e3,
 *     agen did:t3n:3475b63e79228ef0f8f48a974f05fc74726f84d9 (keyId a758fd33a32354e2),
 *     kontrak z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault v0.3.0,
 *     owner did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063.
 *   - Grant portfolio + check SUDAH set (valid s.d. 2027-03-01, out/delegate-agent.json).
 *   - Agen didanai 50 kredit (seqNo 25994, out/org-agent-setup.json).
 *   - invoke() portfolio via agen GAGAL HTTP 400 reason "fuel_exhausted"
 *     (out/delegate-agent.json invokeTest + scripts/diag-invoke.mjs):
 *     request shape sudah BENAR (SDK invoke() sendiri juga 400), apiKey
 *     benar (format t3n_key_<16hex>.<hex>, len 73). Saldo pribadi ~14.010 kredit.
 *   - Saldo agen TIDAK BISA dibaca stateless — getUsage()/getBalance()
 *     adalah self-only (saldo pemanggil, bukan agen). Saldo agen hanya bisa
 *     DIINFERENSI: 50 kredit awal − total charge agen dari org usage report.
 *
 * Urutan skrip ini (docs/NEXT-STEPS.md §7 soal biaya/kredit):
 *   1. Login email-OTP rute B (owner) -> verifikasi sesi = ownerDid.
 *   2. Baca pemakaian:
 *      a. t3n.getBalance() — saldo pribadi (owner) saat ini.
 *      b. t3n.getUsage({ kinds: ['charge','transfer'] }) — feed owner:
 *         transfer pendanaan 50 kredit ke agen (seqNo 25994) + charge
 *         panggilan LANGSUNG owner (bukan agen — dicatat terpisah).
 *      c. Org usage report (admin org): createUsageReportClientFromSession
 *         -> getOrgUsageReport({ orgDid, fromMs, toMs }) + hitung
 *         getOrgWorkflowExecutionsForWindow + getOrgActivityCountForWindow.
 *         report_b64 di-decode defensif (skema dalamnya tidak didokumentasi
 *         publik — summarizeUsageReport() hanya mengambil angka/fuel yang
 *         dikenali, tanpa asumsi bentuk).
 *      d. getActivityLog({ did: agentDid, outcome: 'denied' }) — best-effort:
 *         baris invoke agen yang ditolak (bukan angka fuel).
 *   3. Estimasi saldo agen = 50 kredit − total charge agen (bila ketahuan
 *      dari report). Keputusan top-up (decideTopUp(), pure + teruji):
 *      - saldo agen diketahui ≥ ambang (default 50 kredit) -> JANGAN top-up,
 *        laporkan temuan, BERHENTI sebelum retry.
 *      - saldo agen diketahui < ambang -> top-up (default +500 kredit).
 *      - saldo agen TIDAK diketahui + bukti fuel_exhausted ada -> top-up
 *        sebagai remediasi (dicatat eksplisit sebagai inferensi); retry
 *        adalah diagnostiknya — bila retry tetap fuel_exhausted, penyebabnya
 *        BUKAN saldo melainkan batas fuel per panggilan.
 *      - saldo pribadi < jumlah top-up -> TOLAK top-up, berhenti dengan error.
 *   4. Retry invoke() portfolio via SDK invoke() (BUKAN raw fetch —
 *      bentuk request sama, tapi error-nya InvokeError { status, reason }).
 *      Laporkan status + reason SAJA (bukan body mentah). Charge-on-attempt:
 *      SATU retry saja, tanpa loop — percobaan gagal tetap ditagih fuel.
 *   5. Tulis out/fund-agent-diagnose.json (saldo/pemakaian, keputusan,
 *      top-up, hasil retry — TANPA apiKey).
 *
 * Keamanan apiKey agen (t3n_key_...):
 *   - TIDAK ADA di file mana pun (hanya tampil sekali di stdout saat
 *     scripts/org-agent-setup.mjs jalan; simpan ke Secure Vault).
 *   - Skrip ini TIDAK membaca out/org-agent-setup-run2.log atau log apa pun.
 *   - apiKey HANYA dibaca dari env var T3N_AGENT_API_KEY saat jalan.
 *   - Bila env var tidak diset, langkah retry DILEWATI dengan pesan jelas —
 *     diagnosa + top-up tetap jalan. apiKey TIDAK PERNAH ditulis ke file
 *     hasil, log, atau repo (semua baris log JSON melewati redact()).
 *
 * Jalankan:
 *   node scripts/fund-agent-diagnose.mjs --dry-run
 *     (hanya mencetak rencana; TIDAK memanggil SDK, TIDAK mengirim OTP,
 *      TIDAK mengubah apa pun)
 *   node scripts/fund-agent-diagnose.mjs [--setup out/org-agent-setup.json]
 *     [--agent-did did:t3n:...] [--org-did did:t3n:...]
 *     [--owner-did did:t3n:...] [--topup-credits 500]
 *     [--threshold-credits 50] [--window-days 7]
 *     [--out out/fund-agent-diagnose.json] [--email angklers@gmail.com]
 *   T3N_AGENT_API_KEY=t3n_key_... node scripts/fund-agent-diagnose.mjs
 *     (bila mau sekaligus retry invoke() portfolio lewat agen)
 *
 * Login memakai pola yang sama dengan scripts/delegate-agent.mjs dan
 * scripts/org-agent-setup.mjs: connectT3nOtp + createFileOtpCodeReader
 * (file .otp-code, dihapus saat dibaca, kode OTP tidak pernah di-log).
 * Satu login OTP saat eksekusi — Angga merelay kode (TTL 1 menit).
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connectT3nOtp, createFileOtpCodeReader } from '../src/t3n.js';
import { T3N_NODE_URL } from '../src/t3n-agent.js';

/** 1 kredit = 1.000.000 base units (SDK BASE_UNITS_PER_TOKEN, t3n-client). */
export const BASE_UNITS_PER_CREDIT = 1_000_000;
/** Dana awal agen saat dibuat (out/org-agent-setup.json, seqNo 25994). */
export const INITIAL_AGENT_FUND_CREDITS = 50;
/** Ambang "saldo agen cukup" — di atas ini JANGAN top-up. */
export const DEFAULT_THRESHOLD_CREDITS = 50;
/** Top-up default bila saldo agen kurang/tidak diketahui. */
export const DEFAULT_TOPUP_CREDITS = 500;
/** Batas atas --topup-credits (pengaman typo; saldo pribadi ~14.010 kredit). */
export const MAX_TOPUP_CREDITS = 10_000;
/** Jendela laporan pemakaian org (hari ke belakang, batas UTC). */
export const DEFAULT_WINDOW_DAYS = 7;
export const MAX_WINDOW_DAYS = 30;
export const MS_PER_DAY = 86_400_000;
export const VAULT_TAIL = 'brankaskoin-vault';
export const VAULT_VERSION = '0.3.0';
export const DEFAULT_SETUP_PATH = 'out/org-agent-setup.json';
export const DEFAULT_OUT_PATH = 'out/fund-agent-diagnose.json';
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

/** Kredit -> base units (sama dengan SDK toBaseUnits). Pure. */
export function creditsToBaseUnits(credits) {
  if (!Number.isFinite(credits) || credits < 0) {
    throw new Error(`creditsToBaseUnits butuh angka >= 0: ${credits}`);
  }
  return Math.round(credits * BASE_UNITS_PER_CREDIT);
}

/** Base units -> kredit (pecahan). Pure. */
export function baseUnitsToCredits(baseUnits) {
  if (!Number.isFinite(baseUnits) || baseUnits < 0) {
    throw new Error(`baseUnitsToCredits butuh angka >= 0: ${baseUnits}`);
  }
  return baseUnits / BASE_UNITS_PER_CREDIT;
}

/** Format kredit untuk dibaca manusia ("50", "0.5", "14.010,559859" -> "14010.559859"). Pure. */
export function formatCredits(baseUnits) {
  const credits = baseUnitsToCredits(baseUnits);
  return String(Number(credits.toFixed(6)));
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
    topupCredits: Number(process.env.FUND_TOPUP_CREDITS || DEFAULT_TOPUP_CREDITS),
    thresholdCredits: Number(process.env.FUND_THRESHOLD_CREDITS || DEFAULT_THRESHOLD_CREDITS),
    windowDays: Number(process.env.FUND_WINDOW_DAYS || DEFAULT_WINDOW_DAYS),
    outPath: process.env.FUND_DIAGNOSE_OUT || DEFAULT_OUT_PATH,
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
    else if (a === '--topup-credits') args.topupCredits = Number(next());
    else if (a === '--threshold-credits') args.thresholdCredits = Number(next());
    else if (a === '--window-days') args.windowDays = Number(next());
    else if (a === '--out') args.outPath = next();
    else if (a === '--email') args.email = next();
    else throw new Error(`Flag tidak dikenal: ${a} (lihat --help).`);
  }
  if (!Number.isInteger(args.topupCredits) || args.topupCredits < 1 || args.topupCredits > MAX_TOPUP_CREDITS) {
    throw new Error(`--topup-credits harus bilangan bulat 1–${MAX_TOPUP_CREDITS}.`);
  }
  if (!Number.isFinite(args.thresholdCredits) || args.thresholdCredits < 0) {
    throw new Error('--threshold-credits harus angka >= 0.');
  }
  if (!Number.isInteger(args.windowDays) || args.windowDays < 1 || args.windowDays > MAX_WINDOW_DAYS) {
    throw new Error(`--window-days harus bilangan bulat 1–${MAX_WINDOW_DAYS}.`);
  }
  for (const [flag, did] of [['--org-did', args.orgDid], ['--agent-did', args.agentDid], ['--owner-did', args.ownerDid]]) {
    if (did && !DID_RE.test(did)) throw new Error(`${flag} harus berbentuk did:t3n:<40 hex>: ${did}`);
  }
  return args;
}

export const USAGE = `BrankasKoin diagnosa fuel agen + top-up (T3N testnet) — MENGUBAH STATE EKSTERNAL.
Mendiagnosa kenapa invoke() portfolio agen gagal HTTP 400 fuel_exhausted,
lalu top-up agen bila saldonya memang kurang. Jalankan hanya setelah
keputusan Angga (invoke agen gagal fuel_exhausted, grant sudah benar).

Penggunaan:
  node scripts/fund-agent-diagnose.mjs --dry-run
  node scripts/fund-agent-diagnose.mjs [--setup out/org-agent-setup.json]
    [--agent-did did:t3n:...] [--org-did did:t3n:...]
    [--owner-did did:t3n:...] [--topup-credits 500]
    [--threshold-credits 50] [--window-days 7]
    [--out out/fund-agent-diagnose.json] [--email EMAIL]
  T3N_AGENT_API_KEY=t3n_key_... node scripts/fund-agent-diagnose.mjs
    (bila mau sekaligus retry invoke() portfolio lewat agen)

Flag:
  --dry-run            Hanya cetak rencana. TIDAK memanggil SDK.
  --setup              File hasil org-agent-setup (default: out/org-agent-setup.json).
  --org-did            Timpa DID org dari file setup.
  --agent-did          Timpa DID agen dari file setup.
  --owner-did          Timpa DID data owner dari file setup.
  --topup-credits      Kredit yang ditambahkan bila top-up (default: 500, maks: 10000).
  --threshold-credits  Saldo agen di atas ini = cukup, JANGAN top-up (default: 50).
  --window-days        Jendela laporan pemakaian org, hari ke belakang (default: 7, maks: 30).
  --out                Path file hasil (default: out/fund-agent-diagnose.json).
  --email              Email login OTP (default: angklers@gmail.com).
  --help, -h           Pesan ini.

Catatan:
  - Saldo agen tidak bisa dibaca langsung — diestimasi dari 50 kredit awal
    dikurangi total charge agen dari org usage report. Bila tidak ketahuan,
    top-up jalan sebagai remediasi dan retry adalah diagnostiknya.
  - Retry SATU kali saja (charge-on-attempt: percobaan gagal tetap ditagih).
  - Retry butuh T3N_AGENT_API_KEY (env). Bila tidak diset, retry dilewati.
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

/**
 * Decode org usage report (base64 JCS-canonical JSON) secara defensif.
 * Skema dalam report TIDAK didokumentasi publik — fungsi ini tidak berasumsi
 * bentuk apa pun: berhasil -> { ok: true, decoded }, gagal -> { ok: false, error }.
 * Pure (tidak import SDK, tidak menyentuh jaringan).
 */
export function decodeUsageReportB64(reportB64) {
  if (typeof reportB64 !== 'string' || reportB64.length === 0) {
    return { ok: false, error: 'report_b64 kosong/bukan string.' };
  }
  try {
    const text = Buffer.from(reportB64, 'base64').toString('utf8');
    return { ok: true, decoded: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: `report_b64 tidak bisa di-decode sebagai JSON: ${String(err?.message ?? err).slice(0, 120)}` };
  }
}

/**
 * Ringkas org usage report yang sudah di-decode — hanya mengambil yang
 * dikenali, tanpa asumsi skema:
 *   - topKeys: key tingkat atas (untuk melihat bentuk report sebenarnya).
 *   - invocationCharges: baris charge kind 'invocation' (fuel_consumed,
 *     fuel_tokens, host_call_count, host_call_tokens, script_name, function).
 *   - numericTotals: angka yang key-nya menyebut fuel/charge/token/credit/
 *     balance/total/count/amount (dibatasi 50, kedalaman maks 4).
 *   - agentRows: sub-objek/array yang menyebut DID agen (path + ringkasan key).
 * Mengembalikan null bila decoded bukan objek/array. Pure.
 */
export function summarizeUsageReport(decoded, agentDid) {
  if (!decoded || typeof decoded !== 'object') return null;
  const summary = { topKeys: [], invocationCharges: [], numericTotals: [], agentRows: [] };
  if (Array.isArray(decoded)) {
    summary.topKeys = [`<array len=${decoded.length}>`];
  } else {
    summary.topKeys = Object.keys(decoded);
  }
  const NUMERIC_KEY_RE = /fuel|charge|token|credit|balance|total|count|amount|spent|used/i;
  const walk = (node, path, depth) => {
    if (depth > 4 || summary.numericTotals.length >= 50 || summary.agentRows.length >= 20) return;
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${path}[${i}]`, depth + 1));
      return;
    }
    if (!node || typeof node !== 'object') return;
    // Baris charge invocation (bentuk ChargeReason wire): ambil angka fuel-nya.
    // Bila objek yang sama membawa identitas pemanggil (caller/actor/did),
    // simpan juga — itu yang membedakan charge agen vs charge langsung owner.
    if (node.kind === 'invocation' && typeof node === 'object') {
      summary.invocationCharges.push({
        script_name: typeof node.script_name === 'string' ? node.script_name : null,
        function: typeof node.function === 'string' ? node.function : null,
        fuel_consumed: typeof node.fuel_consumed === 'number' ? node.fuel_consumed : null,
        fuel_tokens: typeof node.fuel_tokens === 'number' ? node.fuel_tokens : null,
        host_call_count: typeof node.host_call_count === 'number' ? node.host_call_count : null,
        host_call_tokens: typeof node.host_call_tokens === 'number' ? node.host_call_tokens : null,
        actor:
          typeof node.caller === 'string'
            ? node.caller
            : typeof node.actor === 'string'
              ? node.actor
              : typeof node.did === 'string'
                ? node.did
                : null,
      });
    }
    for (const [key, value] of Object.entries(node)) {
      const childPath = path ? `${path}.${key}` : key;
      if (typeof value === 'number' && NUMERIC_KEY_RE.test(key)) {
        summary.numericTotals.push({ path: childPath, value });
      }
      if (typeof value === 'string' && agentDid && value.includes(agentDid)) {
        summary.agentRows.push({ path: childPath, keys: Object.keys(node).slice(0, 12) });
      }
      if (value && typeof value === 'object') walk(value, childPath, depth + 1);
    }
  };
  walk(decoded, '', 0);
  // Dedup baris invocation yang identik (report bisa mengulang baris yang sama).
  const seen = new Set();
  summary.invocationCharges = summary.invocationCharges.filter((row) => {
    const k = JSON.stringify(row);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return summary;
}

/**
 * Ringkas halaman usage feed MILIK OWNER (t3n.getUsage) — feed ini TIDAK
 * berisi saldo/charge agen (self-only), jadi hasilnya dipisah tegas:
 *   - ownerBalance: saldo pribadi (kredit).
 *   - fundingTransfers: transfer keluar ke agen (counterparty = agentDid),
 *     termasuk transfer 50 kredit awal (seqNo 25994) bila ada di halaman.
 *   - ownerInvocationCharges: charge invocation MILIK OWNER (panggilan
 *     langsung owner ke kontraknya sendiri) — BUKAN charge agen.
 *   - totals: jumlah charge/transfer di halaman + total keluar (kredit).
 * Pure — menerima bentuk UsagePage apa adanya, toleran terhadap field hilang.
 */
export function summarizeUsagePage(page, agentDid) {
  const entries = Array.isArray(page?.entries) ? page.entries : [];
  const balance = page?.balance ?? null;
  const summary = {
    ownerBalanceCredits:
      typeof balance?.available === 'number' ? baseUnitsToCredits(balance.available) : null,
    ownerBalanceAvailableBaseUnits: typeof balance?.available === 'number' ? balance.available : null,
    ownerReservedBaseUnits: typeof balance?.reserved === 'number' ? balance.reserved : null,
    ownerCreditExhausted: typeof balance?.credit_exhausted === 'boolean' ? balance.credit_exhausted : null,
    lastSettledSeqNo: typeof balance?.last_settled_seq_no === 'number' ? balance.last_settled_seq_no : null,
    entriesSeen: entries.length,
    nextCursor: page?.next_cursor ?? null,
    fundingTransfers: [],
    ownerInvocationCharges: [],
    totals: { chargeOutCredits: 0, transferOutCredits: 0, transferInCredits: 0 },
  };
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const amountCredits = typeof e.amount === 'number' ? baseUnitsToCredits(e.amount) : 0;
    if (e.kind === 'charge' && e.direction === 'out') summary.totals.chargeOutCredits += amountCredits;
    if (e.kind === 'transfer' && e.direction === 'out') summary.totals.transferOutCredits += amountCredits;
    if (e.kind === 'transfer' && e.direction === 'in') summary.totals.transferInCredits += amountCredits;
    if (e.kind === 'transfer' && e.direction === 'out' && e.counterparty === agentDid) {
      summary.fundingTransfers.push({
        seq_no: e.seq_no ?? null,
        amountCredits,
        timestamp_ms: e.timestamp_ms ?? null,
        note: typeof e.note === 'string' ? e.note : null,
      });
    }
    if (e.kind === 'charge' && e.reason?.kind === 'invocation') {
      summary.ownerInvocationCharges.push({
        seq_no: e.seq_no ?? null,
        script_name: e.reason.script_name ?? null,
        function: e.reason.function ?? null,
        fuel_consumed: e.reason.fuel_consumed ?? null,
        fuel_tokens: e.reason.fuel_tokens ?? null,
        host_call_count: e.reason.host_call_count ?? null,
        host_call_tokens: e.reason.host_call_tokens ?? null,
        timestamp_ms: e.timestamp_ms ?? null,
      });
    }
  }
  return summary;
}

/**
 * Ringkas halaman activity log org (getActivityLog) — best-effort: bentuk
 * entri tidak dijamin, jadi hanya hitung outcome + ambil baris yang
 * menyebut agen/kontrak. Pure.
 */
export function summarizeActivityLog(page, agentDid, contractId) {
  const entries = Array.isArray(page?.entries) ? page.entries : [];
  const summary = { entriesSeen: entries.length, byOutcome: {}, deniedAgentRows: [] };
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue;
    const outcome = typeof e.outcome === 'string' ? e.outcome : 'unknown';
    summary.byOutcome[outcome] = (summary.byOutcome[outcome] || 0) + 1;
    const text = JSON.stringify(e);
    if (
      outcome === 'denied' &&
      summary.deniedAgentRows.length < 5 &&
      ((agentDid && text.includes(agentDid)) || (contractId && text.includes(contractId)))
    ) {
      summary.deniedAgentRows.push({
        seq: e.seq_no ?? e.seq ?? null,
        outcome,
        contract: e.contract ?? null,
        function: e.function ?? null,
        caller_type: e.caller_type ?? null,
        timestamp_ms: e.timestamp_ms ?? null,
      });
    }
  }
  return summary;
}

/**
 * Keputusan top-up — pure, teruji. `agentBalanceCredits` null = tidak
 * diketahui dari sumber mana pun.
 *
 *   - Diketahui >= threshold -> JANGAN top-up (alasan: agent-balance-sufficient).
 *   - Diketahui < threshold -> top-up (alasan: agent-balance-low).
 *   - Tidak diketahui + ada bukti fuel_exhausted -> top-up sebagai remediasi
 *     (alasan: agent-balance-unknown-fuel-exhausted); retry adalah
 *     diagnostiknya — bila retry tetap fuel_exhausted, penyebabnya batas
 *     fuel per panggilan, bukan saldo.
 *   - Saldo pribadi < jumlah top-up -> TOLAK (alasan: owner-balance-insufficient).
 *
 * Mengembalikan { topUp: boolean, reason, detail } — run() yang mengeksekusi.
 */
export function decideTopUp({
  agentBalanceCredits = null,
  thresholdCredits = DEFAULT_THRESHOLD_CREDITS,
  topupCredits = DEFAULT_TOPUP_CREDITS,
  ownerAvailableCredits = null,
  fuelExhaustedEvidence = false,
}) {
  if (typeof agentBalanceCredits === 'number' && agentBalanceCredits >= thresholdCredits) {
    return {
      topUp: false,
      reason: 'agent-balance-sufficient',
      detail:
        `Saldo agen ~${agentBalanceCredits} kredit (>= ambang ${thresholdCredits}) — ` +
        'JANGAN top-up. fuel_exhausted kemungkinan batas fuel per panggilan, bukan saldo.',
    };
  }
  if (typeof ownerAvailableCredits === 'number' && ownerAvailableCredits < topupCredits) {
    return {
      topUp: false,
      reason: 'owner-balance-insufficient',
      detail:
        `Saldo pribadi ~${ownerAvailableCredits} kredit < top-up ${topupCredits} kredit — ` +
        'top-up DITOLAK. Isi saldo dulu atau turunkan --topup-credits.',
    };
  }
  if (typeof agentBalanceCredits === 'number') {
    return {
      topUp: true,
      reason: 'agent-balance-low',
      detail:
        `Saldo agen ~${agentBalanceCredits} kredit (< ambang ${thresholdCredits}) — ` +
        `top-up ${topupCredits} kredit dari saldo pribadi.`,
    };
  }
  if (fuelExhaustedEvidence) {
    return {
      topUp: true,
      reason: 'agent-balance-unknown-fuel-exhausted',
      detail:
        'Saldo agen TIDAK ketahuan dari sumber mana pun, tapi invoke gagal ' +
        `fuel_exhausted dan agen hanya pernah didanai ${INITIAL_AGENT_FUND_CREDITS} kredit — ` +
        `top-up ${topupCredits} kredit sebagai remediasi. Bila retry tetap fuel_exhausted, ` +
        'penyebabnya batas fuel per panggilan, bukan saldo.',
    };
  }
  return {
    topUp: false,
    reason: 'agent-balance-unknown-no-evidence',
    detail:
      'Saldo agen tidak ketahuan DAN tidak ada bukti fuel_exhausted — ' +
      'tidak ada dasar top-up. Jalankan ulang setelah ada percobaan invoke yang gagal.',
  };
}

/**
 * Ekstrak status + reason dari error invoke SDK (InvokeError { status, reason })
 * — HANYA itu yang dilaporkan, bukan body mentah (body bisa mengandung
 * gema kredensial). Pesan dipotong 200 karakter + lewat redact(). Pure.
 */
export function extractInvokeFailure(err) {
  const raw = err ?? {};
  const status =
    typeof raw.status === 'number' ? raw.status : typeof raw.httpStatus === 'number' ? raw.httpStatus : null;
  const reason = typeof raw.reason === 'string' && raw.reason ? raw.reason : null;
  const message = String(raw.message ?? raw).slice(0, 200);
  return {
    name: typeof raw.name === 'string' ? raw.name : null,
    status,
    reason,
    message: JSON.parse(redact({ message })).message,
  };
}

/**
 * Estimasi saldo agen dari sumber yang ada — pure, teruji.
 *
 *   Tier 1 (actor-attributed): baris charge invocation yang actor-nya =
 *   agen -> total charge (fuel_tokens + host_call_tokens, base units).
 *   Tier 2 (difference): tidak ada atribusi actor; total fuel report untuk
 *   kontrak vault/fungsi portfolio dikurangi total fuel yang sama dari feed
 *   owner (panggilan langsung owner) -> selisihnya dianggap charge agen.
 *   Tier 3: tidak ada data -> null (tidak diketahui).
 *
 * Mengembalikan { balanceCredits, basis, chargesCredits, rowsUsed }.
 * balanceCredits null = tidak diketahui (bukan nol).
 */
export function estimateAgentBalance({
  fundedCredits = INITIAL_AGENT_FUND_CREDITS,
  actorRows = [],
  reportVaultRows = [],
  ownerVaultRows = [],
}) {
  const rowFuelBaseUnits = (row) =>
    (typeof row?.fuel_tokens === 'number' ? row.fuel_tokens : 0) +
    (typeof row?.host_call_tokens === 'number' ? row.host_call_tokens : 0);
  if (Array.isArray(actorRows) && actorRows.length > 0) {
    const chargesBaseUnits = actorRows.reduce((sum, r) => sum + rowFuelBaseUnits(r), 0);
    const chargesCredits = baseUnitsToCredits(chargesBaseUnits);
    return {
      balanceCredits: fundedCredits - chargesCredits,
      basis: 'actor-attributed',
      chargesCredits,
      rowsUsed: actorRows.length,
    };
  }
  const reportFuel = reportVaultRows.reduce((sum, r) => sum + rowFuelBaseUnits(r), 0);
  const ownerFuel = ownerVaultRows.reduce((sum, r) => sum + rowFuelBaseUnits(r), 0);
  if (reportVaultRows.length > 0 && ownerVaultRows.length > 0) {
    const excessBaseUnits = Math.max(0, reportFuel - ownerFuel);
    const chargesCredits = baseUnitsToCredits(excessBaseUnits);
    return {
      balanceCredits: fundedCredits - chargesCredits,
      basis: 'inferred-by-difference',
      chargesCredits,
      rowsUsed: reportVaultRows.length,
    };
  }
  if (reportVaultRows.length > 0) {
    // Hanya total report, tanpa pembanding owner — tidak bisa memisahkan
    // charge agen dari panggilan langsung owner: laporkan sebagai tidak diketahui.
    return {
      balanceCredits: null,
      basis: 'report-only-no-owner-baseline',
      chargesCredits: null,
      rowsUsed: reportVaultRows.length,
    };
  }
  return { balanceCredits: null, basis: 'no-data', chargesCredits: null, rowsUsed: 0 };
}

function logStep(step, data = {}) {
  console.log(JSON.stringify({ step, ...JSON.parse(redact(data)) }));
}

async function run(args) {
  const setup = loadSetup(args.setupPath);
  const orgDid = args.orgDid || setup.orgDid;
  const agentDid = args.agentDid || setup.agentDid;
  const ownerDid = args.ownerDid || setup.tenantDid;
  const fundedCredits =
    typeof setup.fundedCredits === 'number' ? setup.fundedCredits : INITIAL_AGENT_FUND_CREDITS;
  const agentApiKey = process.env.T3N_AGENT_API_KEY || '';
  const toMs = Date.now();
  const fromMs = Math.floor((toMs - args.windowDays * MS_PER_DAY) / MS_PER_DAY) * MS_PER_DAY;

  if (args.dryRun) {
    console.log('DRY-RUN — tidak ada yang diubah, tidak ada OTP yang dikirim.');
    console.log('Rencana:');
    console.log(`  1. Login email-OTP ke ${args.email} (kode 1 menit, file .otp-code).`);
    console.log(`  2. Baca pemakaian (jendela ${new Date(fromMs).toISOString()} → ${new Date(toMs).toISOString()}):`);
    console.log('     - t3n.getBalance() + t3n.getUsage({ kinds: charge, transfer }) — saldo + feed MILIK OWNER.');
    console.log(`     - Org usage report (admin org ${orgDid}) + workflow/activity counts.`);
    console.log(`     - getActivityLog({ did: agen, outcome: denied }) — best-effort.`);
    console.log(
      `  3. Estimasi saldo agen = ${fundedCredits} kredit awal − total charge agen (bila ketahuan).`,
    );
    console.log(
      `     Ambang cukup: ${args.thresholdCredits} kredit. Top-up bila kurang: +${args.topupCredits} kredit via fundAgent.`,
    );
    console.log(
      agentApiKey
        ? '  4. Retry invoke() portfolio via SDK invoke() (SATU kali; charge-on-attempt).'
        : '  4. Retry DILEWATI — T3N_AGENT_API_KEY tidak diset (diagnosa + top-up tetap jalan).',
    );
    console.log(`  5. Tulis ${args.outPath} (saldo/pemakaian, keputusan, top-up, hasil retry — TANPA apiKey).`);
    return;
  }

  logStep('start', {
    email: args.email,
    orgDid,
    agentDid,
    ownerDid,
    fundedCredits,
    thresholdCredits: args.thresholdCredits,
    topupCredits: args.topupCredits,
    windowDays: args.windowDays,
    windowFrom: new Date(fromMs).toISOString(),
    windowTo: new Date(toMs).toISOString(),
    outPath: args.outPath,
    retry: agentApiKey ? 'apiKey diset (dari env)' : 'dilewati (T3N_AGENT_API_KEY tidak diset)',
  });

  const getOtpCode = createFileOtpCodeReader({
    path: OTP_FILE,
    timeoutMs: 10 * 60 * 1000,
    pollMs: 5_000,
    onWaiting: () => logStep('otp-email-sent', { email: args.email, note: 'InitEmailOtp ack diterima — kode OTP sedang dikirim ke email' }),
  });
  const { t3n, tenantDid } = await connectT3nOtp({ email: args.email, getOtpCode });
  logStep('authenticated', { tenantDid });

  // Diagnosa + top-up HARUS dari sesi owner sendiri (org admin + pemberi grant).
  if (tenantDid !== ownerDid) {
    throw new Error(
      `Sesi login (${tenantDid}) bukan data owner (${ownerDid}) — diagnosa org + top-up harus dari pemilik org.`,
    );
  }

  // SDK dipakai dari sini (lazy import, setelah sesi terautentikasi).
  const sdk = await import('@terminal3/t3n-sdk');
  const contractName = sdk.canonicalTenantName(tenantDid, VAULT_TAIL);
  const isVaultPortfolio = (row) =>
    typeof row?.script_name === 'string' &&
    row.script_name.includes(VAULT_TAIL) &&
    row.function === 'portfolio';

  // --- Langkah 2a: saldo pribadi (owner). ---
  let ownerBalance = null;
  try {
    ownerBalance = await t3n.getBalance();
    logStep('owner-balance', {
      availableCredits: baseUnitsToCredits(ownerBalance.available),
      reservedCredits: baseUnitsToCredits(ownerBalance.reserved),
      creditExhausted: ownerBalance.credit_exhausted,
      lastSettledSeqNo: ownerBalance.last_settled_seq_no,
    });
  } catch (err) {
    logStep('owner-balance-failed', { error: String(err?.message ?? err).slice(0, 300) });
  }

  // --- Langkah 2b: feed usage MILIK OWNER (2 halaman maks). ---
  let ownerUsage = { ownerBalanceCredits: null, fundingTransfers: [], ownerInvocationCharges: [], entriesSeen: 0, totals: {} };
  try {
    let cursor;
    let pages = 0;
    const merged = { entries: [], balance: null, next_cursor: null };
    do {
      const page = await t3n.getUsage({ limit: 50, kinds: ['charge', 'transfer'], ...(cursor ? { after_seq: cursor } : {}) });
      merged.entries.push(...(page.entries ?? []));
      merged.balance = page.balance ?? merged.balance;
      cursor = page.next_cursor ?? null;
      pages += 1;
    } while (cursor && pages < 2);
    ownerUsage = summarizeUsagePage(merged, agentDid);
    logStep('owner-usage', { result: ownerUsage });
  } catch (err) {
    logStep('owner-usage-failed', { error: String(err?.message ?? err).slice(0, 300) });
  }

  // --- Langkah 2c: org usage report (admin org) + hitung workflow/activity. ---
  let orgReport = { available: false, error: null, summary: null, reportId: null, truncated: null };
  let orgCounts = { workflowExecutions: null, activityCount: null };
  try {
    const usageClient = sdk.createUsageReportClientFromSession(t3n, T3N_NODE_URL);
    const report = await usageClient.getOrgUsageReport({ orgDid, fromMs, toMs, maxScan: 1000 });
    orgReport.reportId = report.report_id ?? null;
    orgReport.truncated = report.truncated ?? null;
    const decoded = decodeUsageReportB64(report.report_b64);
    if (!decoded.ok) {
      orgReport.available = false;
      orgReport.error = decoded.error;
      logStep('org-report-decode-failed', { error: decoded.error });
    } else {
      orgReport.available = true;
      orgReport.summary = summarizeUsageReport(decoded.decoded, agentDid);
      logStep('org-report', { reportId: orgReport.reportId, truncated: orgReport.truncated, summary: orgReport.summary });
    }
  } catch (err) {
    orgReport.error = String(err?.message ?? err).slice(0, 300);
    logStep('org-report-failed', { error: orgReport.error, note: 'Lanjut dengan feed owner — report org bukan gate.' });
  }
  try {
    const usageClient = sdk.createUsageReportClientFromSession(t3n, T3N_NODE_URL);
    orgCounts.workflowExecutions = await usageClient.getOrgWorkflowExecutionsForWindow(orgDid, fromMs, toMs);
    orgCounts.activityCount = await usageClient.getOrgActivityCountForWindow(orgDid, fromMs, toMs);
    logStep('org-counts', { result: orgCounts });
  } catch (err) {
    logStep('org-counts-failed', { error: String(err?.message ?? err).slice(0, 300) });
  }

  // --- Langkah 2d: activity log agen yang ditolak (best-effort). ---
  let activityLog = { entriesSeen: 0, byOutcome: {}, deniedAgentRows: [] };
  try {
    const page = await t3n.getActivityLog({ did: agentDid, outcome: 'denied', limit: 50 });
    activityLog = summarizeActivityLog(page, agentDid, contractName);
    logStep('activity-log', { result: activityLog });
  } catch (err) {
    logStep('activity-log-failed', { error: String(err?.message ?? err).slice(0, 300) });
  }

  // --- Estimasi saldo agen + keputusan top-up. ---
  const reportRows = orgReport.summary?.invocationCharges ?? [];
  const actorRows = reportRows.filter((r) => r.actor === agentDid);
  const reportVaultRows = reportRows.filter(isVaultPortfolio);
  const ownerVaultRows = (ownerUsage.ownerInvocationCharges ?? []).filter(isVaultPortfolio);
  const estimate = estimateAgentBalance({
    fundedCredits,
    actorRows,
    reportVaultRows,
    ownerVaultRows,
  });
  // Fuel percobaan invoke yang gagal: baris invocation vault/portfolio terbaru
  // dari report (bila ada) — ini yang menghabiskan fuel saat 400 terjadi.
  const failedInvokeFuel = reportVaultRows.length > 0 ? reportVaultRows[reportVaultRows.length - 1] : null;
  logStep('agent-balance-estimate', {
    estimate,
    failedInvokeFuel,
    note:
      'Saldo agen tidak bisa dibaca langsung (self-only). Estimasi = dana awal − charge agen. ' +
      'Bila basis "no-data", keputusan top-up memakai bukti fuel_exhausted.',
  });

  const ownerAvailableCredits =
    ownerBalance && typeof ownerBalance.available === 'number'
      ? baseUnitsToCredits(ownerBalance.available)
      : typeof ownerUsage.ownerBalanceCredits === 'number'
        ? ownerUsage.ownerBalanceCredits
        : null;
  const decision = decideTopUp({
    agentBalanceCredits: estimate.balanceCredits,
    thresholdCredits: args.thresholdCredits,
    topupCredits: args.topupCredits,
    ownerAvailableCredits,
    fuelExhaustedEvidence: true, // invoke portfolio gagal HTTP 400 fuel_exhausted (delegate-agent.json)
  });
  logStep('topup-decision', { decision });

  let topUp = { ran: false, skipped: true, reason: decision.reason, detail: decision.detail };
  if (!decision.topUp) {
    // Saldo cukup (atau tidak ada dasar top-up): laporkan temuan, BERHENTI
    // sebelum retry — sesuai tugas. Tulis file hasil lalu selesai (exit 0).
    const result = buildResult({
      orgDid, agentDid, ownerDid, contractName, fundedCredits,
      ownerBalance, ownerUsage, orgReport, orgCounts, activityLog,
      estimate, failedInvokeFuel, decision, topUp,
      retry: { ran: false, skipped: true, reason: decision.reason, detail: decision.detail },
    });
    mkdirSync(dirname(args.outPath), { recursive: true });
    writeFileSync(args.outPath, JSON.stringify(result, null, 2));
    logStep('done', { out: args.outPath, topUp: 'skipped', retry: 'skipped', reason: decision.reason });
    console.log('TIDAK ADA TOP-UP / RETRY — lihat alasan di atas + file hasil.');
    return;
  }

  // --- Langkah 3: top-up agen dari saldo pribadi. ---
  const topupBaseUnits = sdk.toBaseUnits(args.topupCredits);
  if (ownerAvailableCredits !== null && ownerAvailableCredits < args.topupCredits) {
    // decideTopUp sudah menolak ini; guard ganda sebelum dana bergerak.
    throw new Error(decision.detail);
  }
  const { seqNo } = await t3n.fundAgent(agentDid, topupBaseUnits, { note: 'top-up diagnosa fuel_exhausted' });
  topUp = { ran: true, skipped: false, credits: args.topupCredits, seqNo, reason: decision.reason };
  logStep('agent-funded', { agentDid, credits: args.topupCredits, seqNo });
  try {
    const after = await t3n.getBalance();
    topUp.ownerBalanceAfterCredits = baseUnitsToCredits(after.available);
    logStep('owner-balance-after', { availableCredits: topUp.ownerBalanceAfterCredits });
  } catch {
    // Saldo sesudah top-up informatif saja — bukan gate.
  }

  // --- Langkah 4: retry invoke() portfolio via SDK invoke() — SATU kali. ---
  let retry;
  if (!agentApiKey) {
    retry = {
      ran: false,
      skipped: true,
      reason: 'T3N_AGENT_API_KEY tidak diset — ambil apiKey agen dari Secure Vault, lalu jalankan ulang dengan env var itu (atau uji /portofolio di bot setelah deploy).',
    };
    logStep('retry-skipped', { reason: retry.reason });
  } else {
    try {
      const portfolio = await sdk.invoke({
        baseUrl: T3N_NODE_URL,
        apiKey: agentApiKey,
        request: {
          contract_id: contractName,
          contract_version: VAULT_VERSION,
          function_name: 'portfolio',
          pii_did: ownerDid,
          input: {},
        },
      });
      retry = {
        ran: true,
        ok: true,
        status: 200,
        reason: null,
        totalIdr: portfolio?.total_idr ?? null,
        assetCount: Array.isArray(portfolio?.assets) ? portfolio.assets.length : null,
        totalChange24hPct: portfolio?.total_change_24h_pct ?? null,
        exchange: portfolio?.exchange ?? null,
        note: 'invoke() portfolio via agen BERHASIL — grant + fuel jalan end-to-end.',
      };
      logStep('retry-ok', { result: retry });
    } catch (err) {
      const failure = extractInvokeFailure(err);
      retry = {
        ran: true,
        ok: false,
        ...failure,
        note:
          failure.reason === 'fuel_exhausted'
            ? 'Retry TETAP fuel_exhausted setelah top-up — penyebabnya BUKAN (hanya) saldo: kemungkinan batas fuel per panggilan. Perlu investigasi tarif/batas fuel per invoke, bukan top-up lagi.'
            : 'invoke() gagal — lihat status + reason (bukan body mentah).',
      };
      logStep('retry-failed', { result: retry });
    }
  }

  // --- Langkah 5: file hasil (TANPA apiKey). ---
  const result = buildResult({
    orgDid, agentDid, ownerDid, contractName, fundedCredits,
    ownerBalance, ownerUsage, orgReport, orgCounts, activityLog,
    estimate, failedInvokeFuel, decision, topUp, retry,
  });
  mkdirSync(dirname(args.outPath), { recursive: true });
  writeFileSync(args.outPath, JSON.stringify(result, null, 2));
  logStep('done', {
    out: args.outPath,
    agentDid,
    contractId: contractName,
    topUp: topUp.ran ? `${topUp.credits} kredit (seqNo ${topUp.seqNo})` : 'skipped',
    retry: retry.ran ? (retry.ok ? 'ok' : `gagal (${retry.status ?? '?'} ${retry.reason ?? ''})`) : 'skipped',
  });
  console.log('LANGKAH BERIKUTNYA (di luar skrip ini):');
  console.log('  1. Bila retry berhasil: set T3N_AGENT_API_KEY di Vercel + deploy bot, uji /portofolio di Telegram.');
  console.log('  2. Bila retry tetap fuel_exhausted: JANGAN top-up lagi — investigasi batas fuel per invoke dulu.');
  console.log('  3. Repo + video + submit DoraHacks (deadline 24 Des 22.59 WIB).');
}

function buildResult({
  orgDid, agentDid, ownerDid, contractName, fundedCredits,
  ownerBalance, ownerUsage, orgReport, orgCounts, activityLog,
  estimate, failedInvokeFuel, decision, topUp, retry,
}) {
  return {
    orgDid,
    agentDid,
    ownerDid,
    contractId: contractName,
    contractVersion: VAULT_VERSION,
    fundedCredits,
    ownerBalance: ownerBalance
      ? {
          availableCredits: baseUnitsToCredits(ownerBalance.available),
          reservedCredits: baseUnitsToCredits(ownerBalance.reserved),
          creditExhausted: ownerBalance.credit_exhausted,
          lastSettledSeqNo: ownerBalance.last_settled_seq_no,
        }
      : null,
    ownerUsage,
    orgReport: {
      available: orgReport.available,
      reportId: orgReport.reportId,
      truncated: orgReport.truncated,
      error: orgReport.error,
      summary: orgReport.summary,
    },
    orgCounts,
    activityLog,
    agentBalanceEstimate: estimate,
    failedInvokeFuel,
    topUpDecision: decision,
    topUp,
    retry,
    diagnosedAt: new Date().toISOString(),
    note:
      'Saldo agen adalah ESTIMASI (tidak bisa dibaca langsung). ' +
      'fuel_exhausted sebelumnya: HTTP 400 saat invoke portfolio (delegate-agent.json). ' +
      'apiKey agen TIDAK disimpan di file ini.',
  };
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
