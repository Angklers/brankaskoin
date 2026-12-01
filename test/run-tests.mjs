/**
 * BrankasKoin tests — node:test, no external test runner.
 * Run: `npm test`  (node --test test/run-tests.mjs)
 *
 * Coverage: portfolio math, CMC client (mocked fetch), sealed-key rules,
 * agent orchestration, bot commands, T3N guards, HTTP server, agent-card
 * draft + org-agent-setup helpers, stateless invoke() agent path,
 * delegate-agent helpers (grant rows, guard, window, parseArgs, loadSetup),
 * fund-agent-diagnose helpers (credit math, report decode/summary, usage
 * summary, balance estimate, top-up decision, invoke-failure extract).
 * NOTHING here imports @terminal3/t3n-sdk or touches T3N / a real key.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import {
  computePortfolio,
  evaluateAlert,
  formatIdr,
  formatPct,
  renderPortfolio,
} from '../src/portfolio.js';
import { CmcClient, dedupeBySymbol, normalizeCoin } from '../src/prices.js';
import {
  createLocalVault,
  createT3nVault,
  fingerprintKey,
  looksLikeApiKey,
  makeSeal,
  scrubSecrets,
} from '../src/sealed.js';
import { BrankasKoinAgent } from '../src/agent.js';
import { createBot } from '../src/bot.js';
import { createServer, createRequestHandler, buildAgent, buildBotFromEnv } from '../src/server.js';
import { connectT3n, connectT3nOtp, createFileOtpCodeReader, VAULT_TAIL, T3N_DOCS } from '../src/t3n.js';
import {
  createAgentHoldingsSource,
  invokePortfolio,
  invokeBalances,
  invokeCheck,
  createAgentVault,
  createAgentVaultFromEnv,
  contractNameFor,
  createHoldingsSourceFromEnv,
  DEFAULT_OWNER_DID,
  T3N_NODE_URL,
} from '../src/t3n-agent.js';
import {
  finalizeAgentCard,
  parseArgs,
  PENDING_AGENT_DID,
  MAX_CARD_BYTES,
} from '../scripts/org-agent-setup.mjs';
import {
  ALLOWED_FUNCTIONS,
  assertSafeGrantRows,
  buildAgentGrantRows,
  grantWindow,
  loadSetup,
  parseArgs as parseDelegateArgs,
  redact as redactDelegate,
} from '../scripts/delegate-agent.mjs';
import {
  BASE_UNITS_PER_CREDIT,
  baseUnitsToCredits,
  creditsToBaseUnits,
  decideTopUp,
  decodeUsageReportB64,
  estimateAgentBalance,
  extractInvokeFailure,
  formatCredits,
  parseArgs as parseFundArgs,
  redact as redactFund,
  summarizeActivityLog,
  summarizeUsagePage,
  summarizeUsageReport,
} from '../scripts/fund-agent-diagnose.mjs';

// ---------------------------------------------------------------------------
// Shared fixtures (mock data only — no real keys, no real prices)
// ---------------------------------------------------------------------------

const MOCK_PRICES = new Map([
  ['BTC', { priceIdr: 1_095_072_561, change24h: 1.1 }],
  ['ETH', { priceIdr: 36_500_000, change24h: -0.8 }],
  ['SOL', { priceIdr: 2_850_000, change24h: 3.2 }],
  ['USDT', { priceIdr: 16_450, change24h: 0 }],
]);

const MOCK_HOLDINGS = [
  { symbol: 'BTC', amount: 0.05 },
  { symbol: 'ETH', amount: 1.2 },
  { symbol: 'SOL', amount: 25 },
  { symbol: 'USDT', amount: 500 },
];

const mockPrices = {
  mode: 'mock',
  async quotesLatest(symbols) {
    return symbols
      .map((s) => String(s).toUpperCase())
      .filter((s) => MOCK_PRICES.has(s))
      .map((s) => ({ symbol: s, ...MOCK_PRICES.get(s) }));
  },
  async priceMap(symbols) {
    const out = new Map();
    for (const s of symbols) {
      const p = MOCK_PRICES.get(String(s).toUpperCase());
      if (p) out.set(String(s).toUpperCase(), p);
    }
    return out;
  },
};

const mockHoldingsSource = async () => MOCK_HOLDINGS.map((h) => ({ ...h }));

async function makeAgent() {
  const agent = new BrankasKoinAgent({
    vault: createLocalVault(),
    prices: mockPrices,
    holdingsSource: mockHoldingsSource,
  });
  await agent.sealMockKey('tg:1', 'binance');
  return agent;
}

// ---------------------------------------------------------------------------
// portfolio.js
// ---------------------------------------------------------------------------

test('formatIdr memakai format Rupiah Indonesia', () => {
  assert.equal(formatIdr(178028628), 'Rp178.028.628');
  assert.equal(formatIdr(0), 'Rp0');
  assert.equal(formatIdr(null), '—');
});

test('formatPct memakai koma desimal Indonesia', () => {
  assert.equal(formatPct(1.1), '+1,10%');
  assert.equal(formatPct(-0.8), '−0,80%');
  assert.equal(formatPct(0), '0,00%');
});

test('computePortfolio: total + per-aset benar (angka mock)', () => {
  const p = computePortfolio(MOCK_HOLDINGS, MOCK_PRICES);
  // 0.05*1.095.072.561 = 54.753.628 | 1.2*36.500.000 = 43.800.000 |
  // 25*2.850.000 = 71.250.000 | 500*16.450 = 8.225.000
  assert.equal(p.totalIdr, 178_028_628);
  const bySymbol = Object.fromEntries(p.assets.map((a) => [a.symbol, a]));
  assert.equal(bySymbol.BTC.valueIdr, 54_753_628);
  assert.equal(bySymbol.ETH.valueIdr, 43_800_000);
  assert.equal(bySymbol.SOL.valueIdr, 71_250_000);
  assert.equal(bySymbol.USDT.valueIdr, 8_225_000);
  assert.equal(p.unpriced.length, 0);
  // Urutan: terbesar dulu.
  assert.deepEqual(p.assets.map((a) => a.symbol), ['SOL', 'BTC', 'ETH', 'USDT']);
});

test('computePortfolio: perubahan 24 jam total konsisten', () => {
  const p = computePortfolio(MOCK_HOLDINGS, MOCK_PRICES);
  assert.ok(p.totalChange24hPct !== null);
  // Total naik karena BTC + SOL mengalahkan ETH yang turun.
  assert.ok(p.totalChange24hPct > 0);
  assert.ok(Math.abs(p.totalChange24hPct - 1.4) < 0.05);
});

test('computePortfolio: simbol tanpa harga tidak masuk total', () => {
  const p = computePortfolio([{ symbol: 'BTC', amount: 1 }, { symbol: 'XYZ', amount: 10 }], MOCK_PRICES);
  assert.equal(p.totalIdr, 1_095_072_561);
  assert.deepEqual(p.unpriced, ['XYZ']);
  assert.equal(p.assets.find((a) => a.symbol === 'XYZ').priced, false);
});

test('computePortfolio: holdings kosong dan amount tidak valid diabaikan', () => {
  assert.equal(computePortfolio([], MOCK_PRICES).totalIdr, 0);
  const p = computePortfolio(
    [{ symbol: 'BTC', amount: -1 }, { symbol: 'ETH', amount: 'x' }, { symbol: '', amount: 5 }],
    MOCK_PRICES,
  );
  assert.equal(p.totalIdr, 0);
  assert.equal(p.assets.length, 0);
});

test('evaluateAlert: batas atas dan bawah, inklusif', () => {
  assert.equal(evaluateAlert({ totalIdr: 100 }, { thresholdIdr: 100, direction: 'above' }).triggered, true);
  assert.equal(evaluateAlert({ totalIdr: 99 }, { thresholdIdr: 100, direction: 'above' }).triggered, false);
  assert.equal(evaluateAlert({ totalIdr: 100 }, { thresholdIdr: 100, direction: 'below' }).triggered, true);
  assert.equal(evaluateAlert({ totalIdr: 101 }, { thresholdIdr: 100, direction: 'below' }).triggered, false);
  assert.equal(evaluateAlert({ totalIdr: 50 }, { thresholdIdr: 0, direction: 'above' }).triggered, false);
});

test('renderPortfolio memuat total + peringatan kunci tersegel', () => {
  const p = computePortfolio(MOCK_HOLDINGS, MOCK_PRICES);
  const text = renderPortfolio(p);
  assert.match(text, /Rp178\.028\.628/);
  assert.match(text, /SOL/);
  assert.match(text, /tersegel di TEE/);
});

test('renderPortfolio: 517 aset tetap di bawah batas 4096 karakter Telegram', () => {
  // Regresi: akun demo Binance punya 517 aset; render lama menulis semua
  // aset (36 ribu karakter) sehingga Telegram menolak kirim dan bot diam.
  const holdings = [];
  const prices = new Map();
  for (let i = 0; i < 244; i += 1) {
    const sym = `C${i}`;
    holdings.push({ symbol: sym, amount: 1 + i });
    prices.set(sym, { priceIdr: 1000 + i, change24h: 1 });
  }
  for (let i = 0; i < 273; i += 1) holdings.push({ symbol: `U${i}`, amount: 5 });
  const p = computePortfolio(holdings, prices);
  assert.equal(p.assets.length, 517);
  const text = renderPortfolio(p);
  assert.ok(text.length < 4096, `pesan ${text.length} karakter, melebihi 4096`);
  assert.match(text, /Total: Rp/);
  assert.match(text, /dan 234 aset lain/);
  assert.match(text, /273 aset tanpa harga/);
});

// ---------------------------------------------------------------------------
// prices.js (mocked fetch)
// ---------------------------------------------------------------------------

function fakeFetch(responses) {
  let i = 0;
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const r = responses[Math.min(i++, responses.length - 1)];
    return {
      ok: r.ok,
      status: r.status,
      json: async () => r.body,
    };
  };
  fn.calls = calls;
  return fn;
}

const okListings = (coins) => ({
  ok: true,
  status: 200,
  body: { status: { error_code: '0' }, data: coins },
});

test('dedupeBySymbol menyimpan koin market cap terbesar', () => {
  const coins = dedupeBySymbol([
    { symbol: 'BTC', marketCap: 100 },
    { symbol: 'BTC', marketCap: 9_999 },
    { symbol: 'ETH', marketCap: 50 },
  ]);
  assert.equal(coins.length, 2);
  assert.equal(coins.find((c) => c.symbol === 'BTC').marketCap, 9_999);
});

test('normalizeCoin membaca quote array (v3) dan object (v2)', () => {
  const fromArray = normalizeCoin(
    { id: 1, name: 'Bitcoin', symbol: 'BTC', cmc_rank: 1, quote: [{ symbol: 'IDR', price: 100, percent_change_24h: 2 }] },
    'IDR',
  );
  assert.equal(fromArray.priceIdr, 100);
  assert.equal(fromArray.change24h, 2);
  const fromObject = normalizeCoin(
    { id: 1, name: 'Bitcoin', symbol: 'BTC', quote: { IDR: { price: 200, percent_change_24h: -1 } } },
    'IDR',
  );
  assert.equal(fromObject.priceIdr, 200);
});

test('CmcClient.quotesLatest: sukses + cache', async () => {
  const fetchImpl = fakeFetch([
    okListings([{ id: 1, name: 'Bitcoin', symbol: 'BTC', cmc_rank: 1, quote: [{ symbol: 'IDR', price: 1000, percent_change_24h: 1, market_cap: 5 }] }]),
  ]);
  const client = new CmcClient({ fetchImpl });
  const first = await client.quotesLatest(['BTC']);
  assert.equal(first[0].priceIdr, 1000);
  const second = await client.quotesLatest(['BTC']);
  assert.equal(second[0].priceIdr, 1000);
  assert.equal(fetchImpl.calls.length, 1); // panggilan kedua dari cache
});

test('CmcClient: retry setelah 500 lalu sukses', async () => {
  const fetchImpl = fakeFetch([
    { ok: false, status: 500, body: { status: { error_code: 500, error_message: 'boom' } } },
    okListings([{ id: 1, name: 'Bitcoin', symbol: 'BTC', cmc_rank: 1, quote: [{ symbol: 'IDR', price: 1000, percent_change_24h: 1, market_cap: 5 }] }]),
  ]);
  const client = new CmcClient({ fetchImpl });
  const coins = await client.quotesLatest(['BTC']);
  assert.equal(coins[0].priceIdr, 1000);
  assert.equal(fetchImpl.calls.length, 2);
});

test('CmcClient: quotes gagal terus -> fallback listings', async () => {
  const fail = { ok: false, status: 500, body: { status: { error_code: 500, error_message: 'boom' } } };
  const fetchImpl = fakeFetch([
    fail, fail, fail, // quotes: 3x retry
    okListings([{ id: 1, name: 'Bitcoin', symbol: 'BTC', cmc_rank: 1, quote: [{ symbol: 'IDR', price: 1000, percent_change_24h: 1, market_cap: 5 }] }]),
  ]);
  const client = new CmcClient({ fetchImpl });
  const coins = await client.quotesLatest(['BTC']);
  assert.equal(coins[0].priceIdr, 1000);
  assert.ok(fetchImpl.calls.length >= 4);
});

test('CmcClient: mode pro memakai header, mode keyless tidak', async () => {
  const fetchImpl = fakeFetch([okListings([])]);
  const pro = new CmcClient({ apiKey: 'kunci-palsu-untuk-tes', fetchImpl });
  assert.equal(pro.mode, 'pro');
  await pro.listingsLatest({ limit: 1 });
  assert.equal(fetchImpl.calls[0].opts.headers['X-CMC_PRO_API_KEY'], 'kunci-palsu-untuk-tes');
  const keyless = new CmcClient({ fetchImpl: fakeFetch([okListings([])]) });
  assert.equal(keyless.mode, 'keyless');
  await keyless.listingsLatest({ limit: 1 });
});

// ---------------------------------------------------------------------------
// sealed.js — the key-hiding rule
// ---------------------------------------------------------------------------

test('fingerprintKey deterministis, 16 hex, tidak mengandung kunci', () => {
  const fp = fingerprintKey('kunci-rahasia-untuk-tes-1234567890');
  assert.match(fp, /^[0-9a-f]{16}$/);
  assert.equal(fp, fingerprintKey('kunci-rahasia-untuk-tes-1234567890'));
  assert.notEqual(fp, fingerprintKey('kunci-lain-1234567890'));
  assert.ok(!fp.includes('kunci-rahasia'));
});

test('makeSeal menolak exchange tak dikenal dan fingerprint buruk', () => {
  assert.throws(() => makeSeal({ userDid: 'tg:1', exchange: 'kraken', fingerprint: '0123456789abcdef' }), /belum didukung/);
  assert.throws(() => makeSeal({ userDid: 'tg:1', exchange: 'binance', fingerprint: 'bukan-hex' }), /tidak valid/);
  const seal = makeSeal({ userDid: 'tg:1', exchange: 'Binance', fingerprint: '0123456789abcdef' });
  assert.equal(seal.exchange, 'binance');
  assert.equal(seal.secretRef, 'secrets:exchange-api-key:binance:0123456789abcdef');
  assert.equal(seal.readOnly, true);
  assert.ok(!('apiKey' in seal) && !('rawKey' in seal));
});

test('local vault menyimpan hanya fingerprint + ref, bukan kunci', async () => {
  const vault = createLocalVault();
  assert.equal(vault.kind, 'local-test-only-NOT-A-TEE');
  const seal = makeSeal({ userDid: 'tg:9', exchange: 'binance', fingerprint: 'abcdef0123456789' });
  await vault.storeSeal(seal);
  const got = await vault.getSeal('tg:9');
  assert.equal(got.keyFingerprint, 'abcdef0123456789');
  assert.ok(!JSON.stringify(got).includes('kunci-asli'));
  assert.equal(await vault.forgetSeal('tg:9'), true);
  assert.equal(await vault.getSeal('tg:9'), null);
});

test('scrubSecrets menghapus nilai rahasia dari teks', () => {
  const out = scrubSecrets('kunci saya ABCDEFGH12345678 tolong', ['ABCDEFGH12345678']);
  assert.equal(out, 'kunci saya [RAHASIA] tolong');
  assert.equal(scrubSecrets('tidak ada apa-apa', ['ABCDEFGH12345678']), 'tidak ada apa-apa');
});

test('looksLikeApiKey mengenali token panjang', () => {
  assert.equal(looksLikeApiKey('abcdefghijklmnopqrstuvwxyz0123456789ABCD'), true);
  assert.equal(looksLikeApiKey('/harga BTC'), false);
  assert.equal(looksLikeApiKey('halo'), false);
});

test('T3N vault tanpa klien melempar T3nNotConfigured', async () => {
  const vault = createT3nVault();
  assert.equal(vault.kind, 't3n');
  await assert.rejects(() => vault.getSeal('tg:1'), /T3N_API_KEY/);
  await assert.rejects(() => vault.storeSeal({}), /T3N_API_KEY/);
});

// ---------------------------------------------------------------------------
// agent.js
// ---------------------------------------------------------------------------

test('agent.getPortfolio: agregat benar, tanpa kunci di output', async () => {
  const agent = await makeAgent();
  const p = await agent.getPortfolio('tg:1');
  assert.equal(p.totalIdr, 178_028_628);
  assert.equal(p.exchange, 'binance');
  assert.equal(p.keyFingerprint, 'deadbeef00000001');
  // Output boleh memuat fingerprint (bukan rahasia), tapi tidak pernah kunci mentah.
  assert.ok(!('apiKey' in p) && !('rawKey' in p));
  assert.ok(!JSON.stringify(p).includes('kunci-rahasia'));
});

test('agent.getPortfolio tanpa segel melempar pesan jelas', async () => {
  const agent = new BrankasKoinAgent({ vault: createLocalVault(), prices: mockPrices, holdingsSource: mockHoldingsSource });
  await assert.rejects(() => agent.getPortfolio('tg:tanpa-segel'), /Belum ada kunci tersegel/);
});

test('agent alerts: one-shot, yang terpicu terhapus, yang tidak tetap ada', async () => {
  const agent = await makeAgent();
  const p = await agent.getPortfolio('tg:1'); // total 178.028.628
  agent.addAlert('tg:1', { thresholdIdr: 180_000_000, direction: 'below' }); // terpicu
  agent.addAlert('tg:1', { thresholdIdr: 100_000_000, direction: 'below' }); // tidak terpicu
  const triggered = agent.checkAlerts('tg:1', p);
  assert.equal(triggered.length, 1);
  assert.equal(triggered[0].thresholdIdr, 180_000_000);
  assert.equal(agent.listAlerts('tg:1').length, 1);
  assert.equal(agent.listAlerts('tg:1')[0].thresholdIdr, 100_000_000);
});

test('agent.addAlert menolak ambang tidak valid', async () => {
  const agent = await makeAgent();
  assert.throws(() => agent.addAlert('tg:1', { thresholdIdr: 0, direction: 'above' }), /lebih dari 0/);
  assert.throws(() => agent.addAlert('tg:1', { thresholdIdr: 100, direction: 'sideways' }), /di atas.*di bawah|above.*below/);
});

test('agent.removeAlert menghapus yang benar saja', async () => {
  const agent = await makeAgent();
  const a1 = agent.addAlert('tg:1', { thresholdIdr: 100, direction: 'above' });
  agent.addAlert('tg:1', { thresholdIdr: 200, direction: 'above' });
  assert.equal(agent.removeAlert('tg:1', a1.id), true);
  assert.equal(agent.removeAlert('tg:1', 9999), false);
  assert.equal(agent.listAlerts('tg:1').length, 1);
});

// ---------------------------------------------------------------------------
// bot.js
// ---------------------------------------------------------------------------

function fakeUpdate(text, fromId = 1) {
  return { update_id: 1, message: { message_id: 1, from: { id: fromId }, chat: { id: fromId }, text } };
}

async function makeBot() {
  const agent = await makeAgent();
  const sent = [];
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async (chatId, text) => sent.push({ chatId, text }) });
  return { agent, bot, sent };
}

test('bot /start dan /bantuan menampilkan bantuan', async () => {
  const { bot } = await makeBot();
  const reply = await bot.handleUpdate(fakeUpdate('/start'));
  assert.match(reply, /BrankasKoin/);
  assert.match(reply, /\/portofolio/);
});

test('bot /portofolio menampilkan total IDR mock', async () => {
  const { bot } = await makeBot();
  const reply = await bot.handleUpdate(fakeUpdate('/portofolio'));
  assert.match(reply, /Rp178\.028\.628/);
  assert.match(reply, /SOL/);
});

test('bot /harga BTC menampilkan harga mock', async () => {
  const { bot } = await makeBot();
  const reply = await bot.handleUpdate(fakeUpdate('/harga BTC'));
  assert.match(reply, /BTC: Rp1\.095\.072\.561/);
  assert.match(reply, /1,10%/);
});

test('bot menolak teks yang kelihatan seperti kunci API — tanpa echo', async () => {
  const { bot } = await makeBot();
  const keyLike = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
  const reply = await bot.handleUpdate(fakeUpdate(keyLike));
  assert.match(reply, /JANGAN ditempel/);
  assert.ok(!reply.includes(keyLike));
});

test('bot /alert, /alerts, /hapusalert mengalir benar', async () => {
  const { bot } = await makeBot();
  const made = await bot.handleUpdate(fakeUpdate('/alert 200000000 dibawah'));
  assert.match(made, /Alert #1 dibuat/);
  assert.match(made, /Rp200\.000\.000/);
  const list = await bot.handleUpdate(fakeUpdate('/alerts'));
  assert.match(list, /#1/);
  const removed = await bot.handleUpdate(fakeUpdate('/hapusalert 1'));
  assert.match(removed, /dihapus/);
  const empty = await bot.handleUpdate(fakeUpdate('/alerts'));
  assert.match(empty, /Belum ada alert/);
});

test('bot /kunci menyegel MOCK dan /hapuskunci menghapusnya', async () => {
  const { bot } = await makeBot();
  const reply = await bot.handleUpdate(fakeUpdate('/kunci binance'));
  assert.match(reply, /MOCK/);
  assert.match(reply, /binance/);
  assert.match(reply, /deadbeef00000001/);
  const gone = await bot.handleUpdate(fakeUpdate('/hapuskunci'));
  assert.match(gone, /dihapus/);
});

test('bot perintah tak dikenal dijawab sopan', async () => {
  const { bot } = await makeBot();
  const reply = await bot.handleUpdate(fakeUpdate('/ngawur'));
  assert.match(reply, /tidak dikenal/);
  assert.equal(await bot.handleUpdate({ update_id: 2 }), null);
});

// ---------------------------------------------------------------------------
// t3n.js — guards (never touches the SDK or the network)
// ---------------------------------------------------------------------------

test('t3n.js: konstanta dan doc link tersedia', () => {
  assert.equal(VAULT_TAIL, 'brankaskoin-vault');
  assert.match(T3N_DOCS.claimPage, /terminal3\.io\/claim-page/);
});

test('buildSelfGrant membuat baris self-grant snake_case per fungsi', async () => {
  const { buildSelfGrant } = await import('../src/t3n.js');
  const rows = buildSelfGrant({
    tenantDid: 'did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063',
    contractName: 'z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault',
    functions: ['portfolio', 'check'],
    hosts: ['testnet.binance.vision', 'pro-api.coinmarketcap.com'],
    scopePaths: ['vault', 'secrets'],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].grantee, 'did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063');
  assert.equal(rows[0].contract_id, 'z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault');
  assert.equal(rows[0].function, 'portfolio');
  assert.equal(rows[1].function, 'check');
  assert.deepEqual(rows[0].allowed_hosts, ['testnet.binance.vision', 'pro-api.coinmarketcap.com']);
  assert.deepEqual(rows[0].scopes, [
    { path: 'vault', access: ['read'] },
    { path: 'secrets', access: ['read'] },
  ]);
  // Tanpa hosts = egress ditolak; tanpa DID kanonis / nama kontrak = ditolak.
  assert.throws(() => buildSelfGrant({ tenantDid: 'did:t3n:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063', contractName: 'z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault', functions: ['portfolio'], hosts: [], scopePaths: ['vault'] }), /hosts/);
  assert.throws(() => buildSelfGrant({ tenantDid: 'bukan-did', contractName: 'z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault', functions: ['portfolio'], hosts: ['testnet.binance.vision'], scopePaths: ['vault'] }), /tenantDid/);
});

test('kontrak menarget host Binance testnet, bukan produksi', async () => {
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const libRs = await readFile(
    fileURLToPath(new URL('../contracts/brankaskoin-vault/src/lib.rs', import.meta.url)),
    'utf8',
  );
  // Satu sumber host: BINANCE_API_BASE menunjuk ke testnet.
  assert.match(libRs, /BINANCE_API_BASE[^;]*testnet\.binance\.vision/);
  assert.match(libRs, /\{BINANCE_API_BASE\}\/api\/v3\/account/);
  // Tidak ada URL produksi yang bisa terpanggil.
  assert.doesNotMatch(libRs, /https:\/\/api\.binance\.com\/api\/v3/);
  // Versi JS mengikuti WASM testnet (0.4.0); 0.1.0 produksi tetap terdaftar terpisah.
  const { VAULT_VERSION } = await import('../src/t3n.js');
  assert.equal(VAULT_VERSION, '0.4.0');
});

test('connectT3n tanpa API key melempar sebelum import SDK apa pun', async () => {
  const saved = process.env.T3N_API_KEY;
  delete process.env.T3N_API_KEY;
  try {
    await assert.rejects(() => connectT3n({ apiKey: '' }), /T3N_API_KEY belum diset/);
    await assert.rejects(() => connectT3n(), /T3N_API_KEY belum diset/);
  } finally {
    if (saved !== undefined) process.env.T3N_API_KEY = saved;
  }
});

test('connectT3nOtp tanpa email valid melempar sebelum import SDK apa pun', async () => {
  const noop = async () => '123456';
  await assert.rejects(() => connectT3nOtp({ email: '', getOtpCode: noop }), /email yang valid/);
  await assert.rejects(() => connectT3nOtp({ email: 'bukan-email', getOtpCode: noop }), /email yang valid/);
  await assert.rejects(() => connectT3nOtp({ email: 'a@b.id' }), /getOtpCode/);
});

test('createFileOtpCodeReader membaca kode lalu menghapus file', async () => {
  const { writeFile, access } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const path = join(tmpdir(), `brankaskoin-otp-${process.pid}-1.txt`);
  await writeFile(path, '123456\n');
  const read = createFileOtpCodeReader({ path, timeoutMs: 5_000, pollMs: 25 });
  assert.equal(await read(), '123456');
  await assert.rejects(() => access(path), /ENOENT/);
});

test('createFileOtpCodeReader menunggu sampai file muncul', async () => {
  const { writeFile, unlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const path = join(tmpdir(), `brankaskoin-otp-${process.pid}-2.txt`);
  const read = createFileOtpCodeReader({ path, timeoutMs: 5_000, pollMs: 25 });
  const pending = read();
  await new Promise((r) => setTimeout(r, 120));
  await writeFile(path, '654321');
  assert.equal(await pending, '654321');
  await unlink(path).catch(() => {});
});

test('createFileOtpCodeReader mengabaikan isi bukan angka lalu membaca kode', async () => {
  const { writeFile, unlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const path = join(tmpdir(), `brankaskoin-otp-${process.pid}-3.txt`);
  await writeFile(path, 'bukan-kode');
  const read = createFileOtpCodeReader({ path, timeoutMs: 5_000, pollMs: 25 });
  const pending = read();
  await new Promise((r) => setTimeout(r, 120));
  await writeFile(path, '112233');
  assert.equal(await pending, '112233');
  await unlink(path).catch(() => {});
});

test('createFileOtpCodeReader timeout melempar tanpa pernah membaca kode', async () => {
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const path = join(tmpdir(), `brankaskoin-otp-${process.pid}-tidak-ada.txt`);
  const read = createFileOtpCodeReader({ path, timeoutMs: 150, pollMs: 25 });
  await assert.rejects(() => read(), /tidak diterima dalam/);
});

// ---------------------------------------------------------------------------
// server.js — HTTP (node:http only)
// ---------------------------------------------------------------------------

test('server: /health dan / merespons, tanpa rahasia', async () => {
  const agent = buildAgent({ prices: mockPrices, holdingsSource: mockHoldingsSource });
  const sent = [];
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async (c, t) => sent.push({ c, t }) });
  bot._send = async (c, t) => sent.push({ c, t });
  const { server } = createServer({ bot, agent, port: 0 });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'local-demo');
    assert.equal(health.vault, 'local-test-only-NOT-A-TEE');
    const landing = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(landing, /BrankasKoin/);
    assert.ok(!landing.includes('deadbeef'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('server: POST /webhook menjalankan bot dan menjawab 200', async () => {
  const agent = buildAgent({ prices: mockPrices, holdingsSource: mockHoldingsSource });
  const sent = [];
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async (c, t) => sent.push({ c, t }) });
  bot._send = async (c, t) => sent.push({ c, t });
  const { server } = createServer({ bot, agent, port: 0 });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fakeUpdate('/bantuan')),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].t, /BrankasKoin/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// Panggil handler langsung dengan req/res palsu (tanpa server HTTP) —
// dipakai untuk menguji bentuk URL rewrite Vercel.
async function callHandler(handler, { method = 'GET', url = '/', body = null } = {}) {
  const chunks = body ? [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))] : [];
  const req = {
    method,
    url,
    headers: { host: 'brankaskoin.vercel.app' },
    [Symbol.asyncIterator]: async function* () { for (const c of chunks) yield c; },
  };
  let status;
  let payload = '';
  const res = {
    writeHead(c) { status = c; },
    end(b) { payload = b ?? ''; },
  };
  await handler(req, res);
  return { status, body: payload };
}

test('server: routing tahan rewrite Vercel (/api/index?path=...)', async () => {
  const agent = buildAgent({ prices: mockPrices, holdingsSource: mockHoldingsSource });
  const sent = [];
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async (c, t) => sent.push({ c, t }) });
  bot._send = async (c, t) => sent.push({ c, t });
  const handler = createRequestHandler({ bot, agent, mode: 'local-demo' });

  // Path asli (direct-run / Express).
  let r = await callHandler(handler, { url: '/health' });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).ok, true);
  r = await callHandler(handler, { url: '/' });
  assert.equal(r.status, 200);
  assert.match(r.body, /BrankasKoin/);

  // Bentuk rewrite Vercel: /api/index?path=...
  r = await callHandler(handler, { url: '/api/index?path=health' });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).ok, true);
  r = await callHandler(handler, { url: '/api/index?path=' });
  assert.equal(r.status, 200);
  assert.match(r.body, /BrankasKoin/);
  r = await callHandler(handler, { method: 'POST', url: '/api/index?path=webhook', body: fakeUpdate('/bantuan') });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).ok, true);
  assert.equal(sent.length, 1);

  // Bentuk langsung /api/index/<path>.
  r = await callHandler(handler, { url: '/api/index/health' });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).ok, true);

  // Rute tak dikenal tetap 404.
  r = await callHandler(handler, { url: '/api/index?path=foo' });
  assert.equal(r.status, 404);
  assert.equal(JSON.parse(r.body).ok, false);
});

// ---------------------------------------------------------------------------
// agent-card.json + scripts/org-agent-setup.mjs
// ---------------------------------------------------------------------------

function readDraftCard() {
  return JSON.parse(readFileSync(new URL('../agent-card.json', import.meta.url), 'utf8'));
}

test('agent-card.json: draf ERC-8004 valid, DID-only, < 16 KiB, placeholder ditandai', () => {
  const raw = readFileSync(new URL('../agent-card.json', import.meta.url), 'utf8');
  const card = JSON.parse(raw);
  assert.equal(card.type, 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1');
  assert.equal(card.name, 'BrankasKoin');
  assert.equal(card.x402Support, false);
  assert.equal(card.active, true);
  assert.deepEqual(card.supportedTrust, ['tee-attestation']);
  assert.deepEqual(card.registrations, []);
  assert.equal(card.services.length, 1);
  assert.equal(card.services[0].name, 'DID');
  assert.equal(card.services[0].endpoint, PENDING_AGENT_DID);
  assert.ok(String(card._draft?.note ?? '').includes('PLACEHOLDER'));
  assert.ok(Buffer.byteLength(raw, 'utf8') < MAX_CARD_BYTES);
});

test('finalizeAgentCard: buang key draf, ganti DID placeholder, < 16 KiB', () => {
  const card = readDraftCard();
  const did = `did:t3n:${'ab'.repeat(20)}`;
  const json = finalizeAgentCard(card, did);
  const out = JSON.parse(json);
  assert.ok(!('_draft' in out));
  assert.ok(!Object.keys(out).some((k) => k.startsWith('_')));
  assert.equal(out.services[0].endpoint, did);
  assert.equal(out.name, 'BrankasKoin');
  assert.ok(Buffer.byteLength(json, 'utf8') < MAX_CARD_BYTES);
  assert.throws(() => finalizeAgentCard(card, PENDING_AGENT_DID), /placeholder/);
  assert.throws(() => finalizeAgentCard(card, 'bukan-did'), /did:t3n/);
  assert.throws(() => finalizeAgentCard({ ...card, name: undefined }, did), /name/);
});

test('parseArgs org-agent-setup: default 50 kredit + nama BrankasKoin, flag terbaca', () => {
  const d = parseArgs([]);
  assert.equal(d.orgName, 'BrankasKoin');
  assert.equal(d.agentName, 'BrankasKoin');
  assert.equal(d.fundCredits, 50);
  assert.equal(d.dryRun, false);
  const did = `did:t3n:${'cd'.repeat(20)}`;
  const f = parseArgs(['--dry-run', '--fund-credits', '5', '--org-name', 'Acme', '--org-did', did]);
  assert.equal(f.dryRun, true);
  assert.equal(f.fundCredits, 5);
  assert.equal(f.orgName, 'Acme');
  assert.equal(f.orgDid, did);
  assert.throws(() => parseArgs(['--fund-credits', '0']), /lebih dari 0/);
  assert.throws(() => parseArgs(['--fund-credits', 'abc']), /lebih dari 0/);
  assert.throws(() => parseArgs(['--tidak-ada']), /tidak dikenal/);
  assert.throws(() => parseArgs(['--org-did', 'did:salah']), /did:t3n/);
});

// ---------------------------------------------------------------------------
// src/t3n-agent.js — stateless invoke() untuk bot
// ---------------------------------------------------------------------------

const MOCK_BALANCES = {
  exchange: 'binance',
  key_fingerprint: 'deadbeef00000001',
  assets: [
    { symbol: 'BTC', amount: 0.05 },
    { symbol: 'ETH', amount: 1.2 },
  ],
  custom: { vault_op: 'balances' },
};

const MOCK_PORTFOLIO = {
  exchange: 'binance',
  key_fingerprint: 'deadbeef00000001',
  assets: [
    { symbol: 'BTC', amount: 0.05, price_idr: 1095072561, value_idr: 54753628, change_24h: 1.1 },
    { symbol: 'ETH', amount: 1.2, price_idr: 36500000, value_idr: 43800000, change_24h: -0.8 },
  ],
  total_idr: 98553628,
  total_change_24h_pct: 0.5,
  unpriced: [],
};

function mockInvokeFetch({ status = 200, body = MOCK_PORTFOLIO } = {}) {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, opts });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, seen };
}

test('invokePortfolio: POST /api/invoke + header X-T3N-Api-Key + pii_did data owner', async () => {
  const { fetchImpl, seen } = mockInvokeFetch();
  const out = await invokePortfolio({
    apiKey: 't3n_key_test.abc',
    contractId: contractNameFor(DEFAULT_OWNER_DID),
    piiDid: DEFAULT_OWNER_DID,
    fetchImpl,
  });
  assert.equal(out.total_idr, 98553628);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${T3N_NODE_URL}/api/invoke`);
  assert.equal(seen[0].opts.method, 'POST');
  assert.equal(seen[0].opts.headers['X-T3N-Api-Key'], 't3n_key_test.abc');
  const body = JSON.parse(seen[0].opts.body);
  assert.equal(body.contract_id, `z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault`);
  assert.equal(body.function_name, 'portfolio');
  assert.equal(body.contract_version, '0.4.0');
  assert.equal(body.pii_did, DEFAULT_OWNER_DID);
});

test('invokePortfolio tanpa apiKey melempar sebelum fetch', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    throw new Error('must not fetch');
  };
  await assert.rejects(
    () => invokePortfolio({ apiKey: '', piiDid: DEFAULT_OWNER_DID, contractId: 'z:x:brankaskoin-vault', fetchImpl }),
    /T3N_AGENT_API_KEY/,
  );
  assert.equal(called, false);
});

test('invokePortfolio 403: pesan error tanpa apiKey di dalamnya', async () => {
  const { fetchImpl } = mockInvokeFetch({ status: 403, body: { error: 'forbidden' } });
  await assert.rejects(
    () => invokePortfolio({ apiKey: 't3n_key_RAHASIA.abc', piiDid: DEFAULT_OWNER_DID, contractId: 'z:x:brankaskoin-vault', fetchImpl }),
    (err) => {
      assert.ok(!err.message.includes('t3n_key_RAHASIA'));
      assert.match(err.message, /403/);
      return true;
    },
  );
});

test('invokeBalances: POST /api/invoke balances + header + pii_did data owner', async () => {
  const { fetchImpl, seen } = mockInvokeFetch({ body: MOCK_BALANCES });
  const out = await invokeBalances({
    apiKey: 't3n_key_test.abc',
    contractId: contractNameFor(DEFAULT_OWNER_DID),
    piiDid: DEFAULT_OWNER_DID,
    fetchImpl,
  });
  assert.equal(out.exchange, 'binance');
  assert.equal(out.key_fingerprint, 'deadbeef00000001');
  assert.deepEqual(out.assets, [
    { symbol: 'BTC', amount: 0.05 },
    { symbol: 'ETH', amount: 1.2 },
  ]);
  assert.equal(out.custom.vault_op, 'balances');
  assert.equal(out.total_idr, undefined);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${T3N_NODE_URL}/api/invoke`);
  assert.equal(seen[0].opts.method, 'POST');
  assert.equal(seen[0].opts.headers['X-T3N-Api-Key'], 't3n_key_test.abc');
  const body = JSON.parse(seen[0].opts.body);
  assert.equal(body.contract_id, `z:1e09f0a27a0f586c3b6708d433f1f8a2d1b6c063:brankaskoin-vault`);
  assert.equal(body.function_name, 'balances');
  assert.equal(body.contract_version, '0.4.0');
  assert.equal(body.pii_did, DEFAULT_OWNER_DID);
});

test('invokeBalances tanpa apiKey melempar sebelum fetch; 403 tanpa apiKey di pesan', async () => {
  let called = false;
  const never = async () => {
    called = true;
    throw new Error('must not fetch');
  };
  await assert.rejects(
    () => invokeBalances({ apiKey: '', piiDid: DEFAULT_OWNER_DID, contractId: 'z:x:brankaskoin-vault', fetchImpl: never }),
    /T3N_AGENT_API_KEY/,
  );
  assert.equal(called, false);
  const { fetchImpl } = mockInvokeFetch({ status: 403, body: { error: 'forbidden' } });
  await assert.rejects(
    () => invokeBalances({ apiKey: 't3n_key_RAHASIA.abc', piiDid: DEFAULT_OWNER_DID, contractId: 'z:x:brankaskoin-vault', fetchImpl }),
    (err) => {
      assert.ok(!err.message.includes('t3n_key_RAHASIA'));
      assert.match(err.message, /403/);
      return true;
    },
  );
});

test('invokeBalances: respons tanpa assets / aset tanpa amount melempar', async () => {
  const noAssets = mockInvokeFetch({ body: { exchange: 'binance' } });
  await assert.rejects(
    () => invokeBalances({ apiKey: 't3n_key_test.abc', piiDid: DEFAULT_OWNER_DID, contractId: 'z:x:brankaskoin-vault', fetchImpl: noAssets.fetchImpl }),
    /tanpa assets/,
  );
  const badAsset = mockInvokeFetch({ body: { assets: [{ symbol: 'BTC' }] } });
  await assert.rejects(
    () => invokeBalances({ apiKey: 't3n_key_test.abc', piiDid: DEFAULT_OWNER_DID, contractId: 'z:x:brankaskoin-vault', fetchImpl: badAsset.fetchImpl }),
    /tanpa symbol\/amount/,
  );
});

test('createAgentHoldingsSource: assets kontrak -> holdings, pii_did = data owner (bukan tg:id)', async () => {
  const { fetchImpl, seen } = mockInvokeFetch();
  const source = createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', functionName: 'portfolio', fetchImpl });
  const holdings = await source('tg:123', { exchange: 'binance', keyFingerprint: 'deadbeef00000001' });
  assert.deepEqual(holdings, [
    { symbol: 'BTC', amount: 0.05 },
    { symbol: 'ETH', amount: 1.2 },
  ]);
  const body = JSON.parse(seen[0].opts.body);
  assert.equal(body.function_name, 'portfolio');
  assert.equal(body.pii_did, DEFAULT_OWNER_DID);
});

test('createAgentHoldingsSource: default = balances (tanpa harga), isi seal dari hasil invoke', async () => {
  const { fetchImpl, seen } = mockInvokeFetch({ body: MOCK_BALANCES });
  const source = createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', fetchImpl });
  const seal = { userDid: 'tg:123', exchange: null, keyFingerprint: null };
  const holdings = await source('tg:123', seal);
  assert.deepEqual(holdings, [
    { symbol: 'BTC', amount: 0.05 },
    { symbol: 'ETH', amount: 1.2 },
  ]);
  const body = JSON.parse(seen[0].opts.body);
  assert.equal(body.function_name, 'balances');
  assert.equal(body.pii_did, DEFAULT_OWNER_DID);
  assert.equal(seal.exchange, 'binance');
  assert.equal(seal.keyFingerprint, 'deadbeef00000001');
});

test('createAgentHoldingsSource: functionName asing melempar', () => {
  assert.throws(
    () => createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', functionName: 'store' }),
    /'balances' atau 'portfolio'/,
  );
});

test('createAgentHoldingsSource: exchange hasil invoke != seal melempar', async () => {
  const { fetchImpl } = mockInvokeFetch({ body: MOCK_BALANCES });
  const source = createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', fetchImpl });
  await assert.rejects(() => source('tg:123', { exchange: 'indodax' }), /tidak cocok/);
});

test('createHoldingsSourceFromEnv: tanpa T3N_AGENT_API_KEY -> null (perilaku lama)', () => {
  assert.equal(createHoldingsSourceFromEnv({}), null);
  const src = createHoldingsSourceFromEnv({ T3N_AGENT_API_KEY: 't3n_key_test.abc' });
  assert.equal(typeof src, 'function');
});

test('invokeCheck: POST check + rules has_key, jawaban true/false', async () => {
  const { fetchImpl, seen } = mockInvokeFetch({ body: { answers: { has_key: true }, custom: { vault_op: 'check' } } });
  const out = await invokeCheck({
    apiKey: 't3n_key_test.abc',
    contractId: contractNameFor(DEFAULT_OWNER_DID),
    piiDid: DEFAULT_OWNER_DID,
    fetchImpl,
  });
  assert.equal(out, true);
  const body = JSON.parse(seen[0].opts.body);
  assert.equal(body.function_name, 'check');
  assert.deepEqual(body.input, { rules: { has_key: true } });
  assert.equal(body.pii_did, DEFAULT_OWNER_DID);

  const noKey = mockInvokeFetch({ body: { answers: { has_key: false } } });
  assert.equal(
    await invokeCheck({
      apiKey: 't3n_key_test.abc',
      contractId: contractNameFor(DEFAULT_OWNER_DID),
      piiDid: DEFAULT_OWNER_DID,
      fetchImpl: noKey.fetchImpl,
    }),
    false,
  );
});

test('invokeCheck: terima bungkus result (envelope) dan flat', async () => {
  for (const body of [
    { result: { answers: { has_key: true } } },
    { result: { has_key: true } },
    { has_key: true },
  ]) {
    const { fetchImpl } = mockInvokeFetch({ body });
    assert.equal(
      await invokeCheck({
        apiKey: 't3n_key_test.abc',
        contractId: 'z:x:brankaskoin-vault',
        piiDid: DEFAULT_OWNER_DID,
        fetchImpl,
      }),
      true,
    );
  }
});

test('invokeCheck tanpa apiKey melempar sebelum fetch; 403 tanpa apiKey di pesan', async () => {
  let called = false;
  const never = async () => {
    called = true;
    throw new Error('must not fetch');
  };
  await assert.rejects(
    () => invokeCheck({ apiKey: '', contractId: 'z:x:brankaskoin-vault', piiDid: DEFAULT_OWNER_DID, fetchImpl: never }),
    /T3N_AGENT_API_KEY/,
  );
  assert.equal(called, false);
  const { fetchImpl } = mockInvokeFetch({ status: 403, body: { error: 'forbidden' } });
  await assert.rejects(
    () => invokeCheck({ apiKey: 't3n_key_RAHASIA.abc', contractId: 'z:x:brankaskoin-vault', piiDid: DEFAULT_OWNER_DID, fetchImpl }),
    (err) => {
      assert.ok(!err.message.includes('t3n_key_RAHASIA'));
      assert.match(err.message, /403/);
      return true;
    },
  );
});

test('createAgentVault: getSeal dari check, store/forget melempar jelas', async () => {
  const yes = mockInvokeFetch({ body: { answers: { has_key: true } } });
  const vault = createAgentVault({ apiKey: 't3n_key_test.abc', fetchImpl: yes.fetchImpl });
  assert.equal(vault.kind, 't3n-agent');
  const seal = await vault.getSeal('tg:123');
  assert.equal(seal.userDid, 'tg:123');
  assert.equal(seal.exchange, null);
  assert.equal(seal.keyFingerprint, null);
  const no = mockInvokeFetch({ body: { answers: { has_key: false } } });
  const vaultNo = createAgentVault({ apiKey: 't3n_key_test.abc', fetchImpl: no.fetchImpl });
  assert.equal(await vaultNo.getSeal('tg:123'), null);
  await assert.rejects(() => vault.storeSeal({}), /demo lokal/);
  await assert.rejects(() => vault.forgetSeal('tg:123'), /hanya didelegasi/);
  assert.equal(createAgentVaultFromEnv({}), null);
  assert.equal(createAgentVaultFromEnv({ T3N_AGENT_API_KEY: 't3n_key_test.abc' }).kind, 't3n-agent');
});

test('createAgentHoldingsSource: isi seal dari hasil invoke portfolio (exchange + fingerprint)', async () => {
  const { fetchImpl } = mockInvokeFetch();
  const source = createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', functionName: 'portfolio', fetchImpl });
  const seal = { userDid: 'tg:123', exchange: null, keyFingerprint: null };
  const holdings = await source('tg:123', seal);
  assert.deepEqual(holdings, [
    { symbol: 'BTC', amount: 0.05 },
    { symbol: 'ETH', amount: 1.2 },
  ]);
  assert.equal(seal.exchange, 'binance');
  assert.equal(seal.keyFingerprint, 'deadbeef00000001');
});

// Mock fetch yang merutekan berdasarkan function_name: check -> answers,
// balances -> MOCK_BALANCES, portfolio -> MOCK_PORTFOLIO. Dipakai tes
// integrasi vault agen + holdings.
function mockAgentInvokeFetch({ hasKey = true } = {}) {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, opts });
    const body = JSON.parse(opts.body);
    const payload =
      body.function_name === 'check'
        ? { answers: { has_key: hasKey } }
        : body.function_name === 'balances'
          ? MOCK_BALANCES
          : MOCK_PORTFOLIO;
    return { ok: true, status: 200, json: async () => payload };
  };
  return { fetchImpl, seen };
}

test('bot /portofolio lewat vault agen TANPA seal mock (regresi: kunci di TEE, bukan vault lokal)', async () => {
  const { fetchImpl } = mockAgentInvokeFetch({ hasKey: true });
  const vault = createAgentVault({ apiKey: 't3n_key_test.abc', fetchImpl });
  const source = createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', fetchImpl });
  const agent = buildAgent({ prices: mockPrices, holdingsSource: source, vault });
  // Seal diisi dari hasil invoke (bukan mock lokal): exchange + fingerprint benar.
  const portfolio = await agent.getPortfolio('tg:123');
  assert.equal(portfolio.exchange, 'binance');
  assert.equal(portfolio.keyFingerprint, 'deadbeef00000001');
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async () => {} });
  const reply = await bot.handleUpdate(fakeUpdate('/portofolio', 123));
  // 0.05 BTC x Rp1.095.072.561 + 1.2 ETH x Rp36.500.000 = Rp98.553.628
  assert.match(reply, /Rp98\.553\.628/);
});

test('bot /portofolio: check has_key false -> "Belum ada kunci tersegel"', async () => {
  const { fetchImpl } = mockAgentInvokeFetch({ hasKey: false });
  const vault = createAgentVault({ apiKey: 't3n_key_test.abc', fetchImpl });
  const source = createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', fetchImpl });
  const agent = buildAgent({ prices: mockPrices, holdingsSource: source, vault });
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async () => {} });
  const reply = await bot.handleUpdate(fakeUpdate('/portofolio', 123));
  assert.match(reply, /Belum ada kunci tersegel/);
});

test('buildBotFromEnv: mode t3n-agent memakai vault agen (bukan vault lokal)', async () => {
  const prevKey = process.env.T3N_AGENT_API_KEY;
  const prevToken = process.env.TELEGRAM_BOT_TOKEN;
  process.env.T3N_AGENT_API_KEY = 't3n_key_test.abc';
  process.env.TELEGRAM_BOT_TOKEN = '123:abc';
  try {
    const { fetchImpl } = mockAgentInvokeFetch({ hasKey: true });
    const { agent, mode } = buildBotFromEnv({ fetchImpl });
    assert.equal(mode, 't3n-agent');
    assert.equal(agent.vault.kind, 't3n-agent');
  } finally {
    if (prevKey === undefined) delete process.env.T3N_AGENT_API_KEY;
    else process.env.T3N_AGENT_API_KEY = prevKey;
    if (prevToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prevToken;
  }
});

// ---------------------------------------------------------------------------
// server.js — mode t3n-agent + bot /portofolio lewat jalur agen
// ---------------------------------------------------------------------------

test('server: mode t3n-agent di /health, mode default tetap local-demo', async () => {
  const agent = buildAgent({ prices: mockPrices, holdingsSource: mockHoldingsSource });
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async () => {} });
  const { server } = createServer({ bot, agent, port: 0, mode: 't3n-agent' });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.mode, 't3n-agent');
    assert.equal(health.vault, 't3n-tee');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('bot /portofolio lewat jalur agen T3N (mock invoke)', async () => {
  const { fetchImpl } = mockInvokeFetch();
  const source = createAgentHoldingsSource({ apiKey: 't3n_key_test.abc', fetchImpl });
  const agent = buildAgent({ prices: mockPrices, holdingsSource: source });
  await agent.sealMockKey('tg:123', 'binance');
  const bot = createBot({ agent, prices: mockPrices, sendMessage: async () => {} });
  const reply = await bot.handleUpdate(fakeUpdate('/portofolio', 123));
  // 0.05 BTC x Rp1.095.072.561 + 1.2 ETH x Rp36.500.000 = Rp98.553.628
  assert.match(reply, /Rp98\.553\.628/);
});

// ---------------------------------------------------------------------------
// scripts/delegate-agent.mjs — grant member ke agen (portfolio + check saja)
// ---------------------------------------------------------------------------

const TEST_AGENT_DID = `did:t3n:${'ab'.repeat(20)}`;
const TEST_OWNER_DID = `did:t3n:${'12'.repeat(20)}`;
const TEST_CONTRACT = `z:${'12'.repeat(20)}:brankaskoin-vault`;

test('grantWindow: 90 hari default, from/until konsisten (detik + ISO)', () => {
  const w = grantWindow(90, Date.parse('2026-12-01T10:00:00.000Z'));
  assert.equal(w.days, 90);
  assert.equal(w.validUntilSecs - w.validFromSecs, 90 * 86_400);
  assert.equal(w.validFrom, '2026-12-01T10:00:00.000Z');
  assert.equal(w.validUntil, '2027-03-01T10:00:00.000Z');
  assert.throws(() => grantWindow(0), /1–90/);
  assert.throws(() => grantWindow(91), /1–90/);
  assert.throws(() => grantWindow(1.5), /1–90/);
  assert.throws(() => grantWindow('90'), /1–90/);
});

test('buildAgentGrantRows: tiga baris portfolio+check+balances, read-only, host + window benar', () => {
  const w = grantWindow(90, Date.parse('2026-12-01T10:00:00.000Z'));
  const rows = buildAgentGrantRows({
    grantee: TEST_AGENT_DID,
    contractId: TEST_CONTRACT,
    validFromSecs: w.validFromSecs,
    validUntilSecs: w.validUntilSecs,
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.function), ['portfolio', 'check', 'balances']);
  assert.deepEqual(ALLOWED_FUNCTIONS, ['portfolio', 'check', 'balances']);
  for (const row of rows) {
    assert.equal(row.grantee, TEST_AGENT_DID);
    assert.equal(row.contract_id, TEST_CONTRACT);
    assert.equal(row.version_req, '0.4.0');
    assert.deepEqual(row.allowed_hosts, ['testnet.binance.vision', 'pro-api.coinmarketcap.com']);
    assert.deepEqual(row.scopes, [
      { path: 'vault', access: ['read'] },
      { path: 'secrets', access: ['read'] },
    ]);
    assert.deepEqual(row.window, { valid_from_secs: w.validFromSecs, valid_until_secs: w.validUntilSecs });
  }
  // Baris identik kecuali function (semantik fanOutGrant SDK).
  assert.deepEqual({ ...rows[0], function: 'x' }, { ...rows[1], function: 'x' });
  assert.deepEqual({ ...rows[1], function: 'x' }, { ...rows[2], function: 'x' });
});

test('buildAgentGrantRows: tolak store/forget/*/fungsi asing/duplikat/input buruk', () => {
  const base = {
    grantee: TEST_AGENT_DID,
    contractId: TEST_CONTRACT,
    validFromSecs: 1_700_000_000,
    validUntilSecs: 1_700_000_000 + 90 * 86_400,
  };
  assert.throws(() => buildAgentGrantRows({ ...base, functions: ['portfolio', 'store'] }), /JANGAN PERNAH/);
  assert.throws(() => buildAgentGrantRows({ ...base, functions: ['forget'] }), /JANGAN PERNAH/);
  assert.throws(() => buildAgentGrantRows({ ...base, functions: ['*'] }), /JANGAN PERNAH/);
  assert.throws(() => buildAgentGrantRows({ ...base, functions: ['transfer'] }), /diizinkan/);
  assert.throws(() => buildAgentGrantRows({ ...base, functions: [] }), /minimal satu/);
  assert.throws(() => buildAgentGrantRows({ ...base, functions: ['portfolio', 'portfolio'] }), /duplikat/);
  assert.throws(() => buildAgentGrantRows({ ...base, grantee: 'bukan-did' }), /grantee/);
  assert.throws(() => buildAgentGrantRows({ ...base, contractId: '*' }), /contractId/);
  assert.throws(() => buildAgentGrantRows({ ...base, hosts: [] }), /hosts/);
  assert.throws(() => buildAgentGrantRows({ ...base, scopePaths: [] }), /scopePaths/);
  assert.throws(() => buildAgentGrantRows({ ...base, validUntilSecs: base.validFromSecs }), /window/);
});

test('assertSafeGrantRows: lolos untuk baris benar, gagal untuk baris berbahaya', () => {
  const w = grantWindow(90, Date.parse('2026-12-01T10:00:00.000Z'));
  const rows = buildAgentGrantRows({
    grantee: TEST_AGENT_DID,
    contractId: TEST_CONTRACT,
    validFromSecs: w.validFromSecs,
    validUntilSecs: w.validUntilSecs,
  });
  assert.equal(assertSafeGrantRows(rows, { grantee: TEST_AGENT_DID, contractId: TEST_CONTRACT }), true);
  assert.throws(() => assertSafeGrantRows([{ ...rows[0], function: 'store' }], {}), /tidak boleh di-grant/);
  assert.throws(() => assertSafeGrantRows([{ ...rows[0], function: '*' }], {}), /tidak boleh di-grant/);
  assert.throws(
    () => assertSafeGrantRows([{ ...rows[0], scopes: [{ path: 'vault', access: ['read', 'write'] }] }], {}),
    /read-only/,
  );
  assert.throws(() => assertSafeGrantRows([{ ...rows[0], window: undefined }], {}), /window/);
  assert.throws(() => assertSafeGrantRows(rows, { grantee: `did:t3n:${'ff'.repeat(20)}` }), /bukan agen/);
  assert.throws(() => assertSafeGrantRows(rows, { contractId: 'z:00:lain' }), /bukan kontrak vault/);
  assert.throws(() => assertSafeGrantRows([], {}), /tidak ada baris/);
});

test('parseArgs delegate-agent: default 90 hari + email, flag terbaca', () => {
  const d = parseDelegateArgs([]);
  assert.equal(d.expiryDays, 90);
  assert.equal(d.email, 'angklers@gmail.com');
  assert.equal(d.dryRun, false);
  assert.equal(d.setupPath, 'out/org-agent-setup.json');
  assert.equal(d.outPath, 'out/delegate-agent.json');
  const did = `did:t3n:${'cd'.repeat(20)}`;
  const f = parseDelegateArgs(['--dry-run', '--expiry-days', '30', '--agent-did', did, '--out', 'out/x.json']);
  assert.equal(f.dryRun, true);
  assert.equal(f.expiryDays, 30);
  assert.equal(f.agentDid, did);
  assert.equal(f.outPath, 'out/x.json');
  assert.throws(() => parseDelegateArgs(['--expiry-days', '0']), /1–90/);
  assert.throws(() => parseDelegateArgs(['--expiry-days', '91']), /1–90/);
  assert.throws(() => parseDelegateArgs(['--expiry-days', 'abc']), /1–90/);
  assert.throws(() => parseDelegateArgs(['--tidak-ada']), /tidak dikenal/);
  assert.throws(() => parseDelegateArgs(['--agent-did', 'did:salah']), /did:t3n/);
});

test('loadSetup: baca file setup + tolak file hilang/rusak', () => {
  const dir = mkdtempSync(`${tmpdir()}/brankaskoin-delegate-test-`);
  try {
    const good = `${dir}/setup.json`;
    writeFileSync(good, JSON.stringify({
      orgDid: `did:t3n:${'aa'.repeat(20)}`,
      agentDid: TEST_AGENT_DID,
      tenantDid: TEST_OWNER_DID,
    }));
    const s = loadSetup(good);
    assert.equal(s.agentDid, TEST_AGENT_DID);
    assert.equal(s.tenantDid, TEST_OWNER_DID);
    assert.throws(() => loadSetup(`${dir}/tidak-ada.json`), /Tidak bisa membaca/);
    const bad = `${dir}/bad.json`;
    writeFileSync(bad, JSON.stringify({ agentDid: TEST_AGENT_DID }));
    assert.throws(() => loadSetup(bad), /orgDid/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('redact delegate-agent: sembunyikan apiKey + surrogate di log', () => {
  const line = redactDelegate({ key: 't3n_key_abc123.def', s: 'hsurr:xyz', ok: 'biasa' });
  assert.ok(!line.includes('t3n_key_abc123'));
  assert.ok(!line.includes('hsurr:xyz'));
  assert.ok(line.includes('t3n_key:<redacted>'));
  assert.ok(line.includes('biasa'));
});

// ---------------------------------------------------------------------------
// fund-agent-diagnose helpers (pure — tanpa SDK, tanpa T3N, tanpa kunci asli)
// ---------------------------------------------------------------------------

test('parseArgs fund-agent-diagnose: default 500 top-up + 50 ambang + 7 hari, flag terbaca', () => {
  const d = parseFundArgs([]);
  assert.equal(d.topupCredits, 500);
  assert.equal(d.thresholdCredits, 50);
  assert.equal(d.windowDays, 7);
  assert.equal(d.dryRun, false);
  assert.equal(d.email, 'angklers@gmail.com');
  const f = parseFundArgs(['--topup-credits', '100', '--threshold-credits', '10', '--window-days', '3', '--dry-run']);
  assert.equal(f.topupCredits, 100);
  assert.equal(f.thresholdCredits, 10);
  assert.equal(f.windowDays, 3);
  assert.equal(f.dryRun, true);
  assert.throws(() => parseFundArgs(['--topup-credits', '0']), /1–10000/);
  assert.throws(() => parseFundArgs(['--topup-credits', '10001']), /1–10000/);
  assert.throws(() => parseFundArgs(['--topup-credits', 'abc']), /1–10000/);
  assert.throws(() => parseFundArgs(['--window-days', '0']), /1–30/);
  assert.throws(() => parseFundArgs(['--window-days', '31']), /1–30/);
  assert.throws(() => parseFundArgs(['--threshold-credits', '-1']), />= 0/);
  assert.throws(() => parseFundArgs(['--tidak-ada']), /tidak dikenal/);
  assert.throws(() => parseFundArgs(['--agent-did', 'did:salah']), /did:t3n/);
});

test('credit math: 1 kredit = 1.000.000 base units, bolak-balik konsisten', () => {
  assert.equal(BASE_UNITS_PER_CREDIT, 1_000_000);
  assert.equal(creditsToBaseUnits(500), 500_000_000);
  assert.equal(creditsToBaseUnits(50), 50_000_000);
  assert.equal(baseUnitsToCredits(50_000_000), 50);
  assert.equal(baseUnitsToCredits(creditsToBaseUnits(123.456)), 123.456);
  assert.equal(formatCredits(50_000_000), '50');
  assert.equal(formatCredits(500_000), '0.5');
  assert.equal(formatCredits(14_010_559_859), '14010.559859');
  assert.throws(() => creditsToBaseUnits(-1), />= 0/);
  assert.throws(() => baseUnitsToCredits(-5), />= 0/);
});

test('decodeUsageReportB64: base64 JSON valid ter-decode, sampah ditolak', () => {
  const payload = { org: 'x', totals: { fuel_tokens: 42 } };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  const ok = decodeUsageReportB64(b64);
  assert.equal(ok.ok, true);
  assert.equal(ok.decoded.totals.fuel_tokens, 42);
  assert.equal(decodeUsageReportB64('').ok, false);
  assert.equal(decodeUsageReportB64('!!!bukan-base64!!!').ok, false);
  assert.equal(decodeUsageReportB64(Buffer.from('teks biasa', 'utf8').toString('base64')).ok, false);
});

test('summarizeUsageReport: ambil charge invocation + total numerik + baris agen', () => {
  const decoded = {
    org_did: 'did:t3n:org',
    totals: { fuel_tokens: 9000000, calls: 3 },
    entries: [
      { kind: 'invocation', script_name: 'z:abc:brankaskoin-vault', function: 'portfolio', fuel_consumed: 120, fuel_tokens: 5000000, host_call_count: 2, host_call_tokens: 100000, actor: TEST_AGENT_DID },
      { kind: 'invocation', script_name: 'z:abc:brankaskoin-vault', function: 'portfolio', fuel_consumed: 120, fuel_tokens: 5000000, host_call_count: 2, host_call_tokens: 100000, actor: TEST_AGENT_DID },
      { kind: 'invocation', script_name: 'z:abc:brankaskoin-vault', function: 'check', fuel_consumed: 5, fuel_tokens: 100000, host_call_count: 0, host_call_tokens: 0 },
      { kind: 'kv_bytes', map: 'vault' },
    ],
    agent: { did: TEST_AGENT_DID, balance: 45000000 },
  };
  const s = summarizeUsageReport(decoded, TEST_AGENT_DID);
  assert.deepEqual(s.topKeys, ['org_did', 'totals', 'entries', 'agent']);
  // Duplikat baris invocation yang identik dihitung sekali.
  assert.equal(s.invocationCharges.length, 2);
  assert.equal(s.invocationCharges[0].fuel_tokens, 5000000);
  assert.equal(s.invocationCharges[0].actor, TEST_AGENT_DID);
  assert.ok(s.numericTotals.some((t) => t.path === 'totals.fuel_tokens' && t.value === 9000000));
  assert.ok(s.agentRows.length >= 1);
  assert.equal(summarizeUsageReport(null, TEST_AGENT_DID), null);
  assert.equal(summarizeUsageReport('teks', TEST_AGENT_DID), null);
});

test('summarizeUsagePage: saldo owner + transfer dana ke agen + charge owner dipisah', () => {
  const page = {
    balance: { available: 14_010_559_859, reserved: 0, last_settled_seq_no: 25994, credit_exhausted: false },
    entries: [
      { seq_no: 25994, kind: 'transfer', direction: 'out', amount: 50_000_000, timestamp_ms: 1, counterparty: TEST_AGENT_DID, note: 'initial credit' },
      { seq_no: 25990, kind: 'charge', direction: 'out', amount: 2_000_000, timestamp_ms: 1, reason: { kind: 'invocation', script_name: 'z:abc:brankaskoin-vault', function: 'portfolio', fuel_consumed: 90, fuel_tokens: 1500000, host_call_count: 2, host_call_tokens: 500000 } },
      { seq_no: 25980, kind: 'transfer', direction: 'in', amount: 20_000_000_000, timestamp_ms: 1, counterparty: null, note: 'claim' },
    ],
    next_cursor: null,
  };
  const s = summarizeUsagePage(page, TEST_AGENT_DID);
  assert.equal(s.ownerBalanceCredits, 14010.559859);
  assert.equal(s.fundingTransfers.length, 1);
  assert.equal(s.fundingTransfers[0].seq_no, 25994);
  assert.equal(s.fundingTransfers[0].amountCredits, 50);
  assert.equal(s.ownerInvocationCharges.length, 1);
  assert.equal(s.ownerInvocationCharges[0].function, 'portfolio');
  assert.equal(s.totals.transferOutCredits, 50);
  assert.equal(s.totals.transferInCredits, 20000);
  assert.equal(summarizeUsagePage({}, TEST_AGENT_DID).entriesSeen, 0);
});

test('estimateAgentBalance: tier actor, tier selisih, dan tidak diketahui', () => {
  const actorRows = [
    { fuel_tokens: 5_000_000, host_call_tokens: 100_000 },
    { fuel_tokens: 5_000_000, host_call_tokens: 100_000 },
  ];
  const t1 = estimateAgentBalance({ fundedCredits: 50, actorRows });
  assert.equal(t1.basis, 'actor-attributed');
  assert.equal(t1.balanceCredits, 50 - 10.2);
  assert.equal(t1.rowsUsed, 2);
  // Tier 2: report 10,2 kredit, owner 2 kredit -> agen 8,2 kredit.
  const t2 = estimateAgentBalance({
    fundedCredits: 50,
    actorRows: [],
    reportVaultRows: [{ fuel_tokens: 10_000_000, host_call_tokens: 200_000 }],
    ownerVaultRows: [{ fuel_tokens: 1_500_000, host_call_tokens: 500_000 }],
  });
  assert.equal(t2.basis, 'inferred-by-difference');
  assert.equal(t2.balanceCredits, 50 - 8.2);
  // Report saja tanpa pembanding owner -> tidak diketahui (bukan ditebak).
  const t3 = estimateAgentBalance({
    fundedCredits: 50,
    actorRows: [],
    reportVaultRows: [{ fuel_tokens: 10_000_000, host_call_tokens: 0 }],
    ownerVaultRows: [],
  });
  assert.equal(t3.balanceCredits, null);
  assert.equal(t3.basis, 'report-only-no-owner-baseline');
  const t4 = estimateAgentBalance({ fundedCredits: 50 });
  assert.equal(t4.balanceCredits, null);
  assert.equal(t4.basis, 'no-data');
});

test('decideTopUp: cukup jangan top-up, kurang top-up, tak diketahui + bukti top-up, saldo pribadi kurang ditolak', () => {
  const sufficient = decideTopUp({ agentBalanceCredits: 60, thresholdCredits: 50, topupCredits: 500, ownerAvailableCredits: 14000, fuelExhaustedEvidence: true });
  assert.equal(sufficient.topUp, false);
  assert.equal(sufficient.reason, 'agent-balance-sufficient');
  const exact = decideTopUp({ agentBalanceCredits: 50, thresholdCredits: 50, topupCredits: 500, ownerAvailableCredits: 14000, fuelExhaustedEvidence: true });
  assert.equal(exact.topUp, false);
  const low = decideTopUp({ agentBalanceCredits: 5, thresholdCredits: 50, topupCredits: 500, ownerAvailableCredits: 14000, fuelExhaustedEvidence: true });
  assert.equal(low.topUp, true);
  assert.equal(low.reason, 'agent-balance-low');
  const unknown = decideTopUp({ agentBalanceCredits: null, thresholdCredits: 50, topupCredits: 500, ownerAvailableCredits: 14000, fuelExhaustedEvidence: true });
  assert.equal(unknown.topUp, true);
  assert.equal(unknown.reason, 'agent-balance-unknown-fuel-exhausted');
  const noEvidence = decideTopUp({ agentBalanceCredits: null, thresholdCredits: 50, topupCredits: 500, ownerAvailableCredits: 14000, fuelExhaustedEvidence: false });
  assert.equal(noEvidence.topUp, false);
  assert.equal(noEvidence.reason, 'agent-balance-unknown-no-evidence');
  const poor = decideTopUp({ agentBalanceCredits: 5, thresholdCredits: 50, topupCredits: 500, ownerAvailableCredits: 100, fuelExhaustedEvidence: true });
  assert.equal(poor.topUp, false);
  assert.equal(poor.reason, 'owner-balance-insufficient');
});

test('extractInvokeFailure: status + reason saja, pesan dipotong + apiKey disembunyikan', () => {
  const e = extractInvokeFailure({ name: 'InvokeError', status: 400, reason: 'fuel_exhausted', message: 'invoke gagal: t3n_key_abc123.def ikut di body' });
  assert.equal(e.status, 400);
  assert.equal(e.reason, 'fuel_exhausted');
  assert.equal(e.name, 'InvokeError');
  assert.ok(!e.message.includes('t3n_key_abc123'));
  const long = extractInvokeFailure({ message: 'x'.repeat(500) });
  assert.equal(long.message.length, 200);
  assert.equal(long.status, null);
  assert.equal(long.reason, null);
});

test('summarizeActivityLog: hitung outcome + baris denied agen', () => {
  const page = {
    entries: [
      { seq_no: 1, outcome: 'denied', contract: 'z:abc:brankaskoin-vault', function: 'portfolio', caller_type: 'agent', actor: TEST_AGENT_DID, timestamp_ms: 10 },
      { seq_no: 2, outcome: 'success', contract: 'z:abc:brankaskoin-vault', function: 'check', caller_type: 'agent', actor: TEST_AGENT_DID, timestamp_ms: 11 },
      { seq_no: 3, outcome: 'denied', contract: 'tee:user/contracts', function: 'get-profile', caller_type: 'human', actor: TEST_OWNER_DID, timestamp_ms: 12 },
    ],
  };
  const s = summarizeActivityLog(page, TEST_AGENT_DID, 'z:abc:brankaskoin-vault');
  assert.equal(s.entriesSeen, 3);
  assert.equal(s.byOutcome.denied, 2);
  assert.equal(s.byOutcome.success, 1);
  assert.equal(s.deniedAgentRows.length, 1);
  assert.equal(s.deniedAgentRows[0].function, 'portfolio');
  assert.equal(summarizeActivityLog({}, TEST_AGENT_DID, 'x').entriesSeen, 0);
});

test('redact fund-agent-diagnose: sembunyikan apiKey + surrogate di log', () => {
  const line = redactFund({ key: 't3n_key_abc123.def', s: 'hsurr:xyz', ok: 'biasa' });
  assert.ok(!line.includes('t3n_key_abc123'));
  assert.ok(!line.includes('hsurr:xyz'));
  assert.ok(line.includes('t3n_key:<redacted>'));
  assert.ok(line.includes('biasa'));
});
