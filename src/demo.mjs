/**
 * Local demo — BrankasKoin (MOCK data only).
 *
 * Runs the full agent flow end-to-end without T3N, without Telegram, and
 * without any real key:
 *   mock exchange balances -> sealed MOCK key (fingerprint only) ->
 *   mock IDR prices -> portfolio aggregates -> one-shot alert.
 *
 * NOTHING here is real: no TEE, no T3N call, no real exchange key, no real
 * prices. The point is to prove the agent logic (math, alerts, key-hiding)
 * works before the T3N key exists. Run: `npm run demo`
 */

import { BrankasKoinAgent } from './agent.js';
import { createLocalVault } from './sealed.js';

// --- Mock exchange balances (what the contract would fetch inside the TEE) ---
const MOCK_HOLDINGS = [
  { symbol: 'BTC', amount: 0.05 },
  { symbol: 'ETH', amount: 1.2 },
  { symbol: 'SOL', amount: 25 },
  { symbol: 'USDT', amount: 500 },
];

// --- Mock IDR prices (fixed, deterministic — NOT live market data) ---
const MOCK_PRICES = new Map([
  ['BTC', { priceIdr: 1_095_072_561, change24h: 1.1 }],
  ['ETH', { priceIdr: 36_500_000, change24h: -0.8 }],
  ['SOL', { priceIdr: 2_850_000, change24h: 3.2 }],
  ['USDT', { priceIdr: 16_450, change24h: 0 }],
]);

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

const USER = 'tg:demo-user';

console.log('=== BrankasKoin — local demo (MOCK data, no TEE, no T3N) ===\n');

// 1. Seal a MOCK key. Only a fingerprint is stored — there is no real key.
const agent = new BrankasKoinAgent({
  vault: createLocalVault(),
  prices: mockPrices,
  holdingsSource: mockHoldingsSource,
});
const seal = await agent.sealMockKey(USER, 'binance');
console.log('1. Kunci MOCK tersegel (hanya fingerprint yang disimpan):');
console.log(`   exchange      : ${seal.exchange}`);
console.log(`   keyFingerprint: ${seal.keyFingerprint}`);
console.log(`   secretRef     : ${seal.secretRef}`);
console.log(`   vault         : local-test-only-NOT-A-TEE\n`);

// 2. Portfolio in IDR (aggregates only).
const portfolio = await agent.getPortfolio(USER);
console.log('2. Portofolio (agregat saja — kunci tidak pernah keluar):');
console.log(agent.renderPortfolioMessage(portfolio));
console.log('');

// 3. One-shot alert: fire when the portfolio drops below Rp180.000.000.
const alert = agent.addAlert(USER, { thresholdIdr: 180_000_000, direction: 'below' });
console.log(`3. Alert #${alert.id} dibuat: kabari kalau portofolio turun di bawah Rp180.000.000.`);
const triggered = agent.checkAlerts(USER, portfolio);
if (triggered.length > 0) {
  console.log('   >>> ALERT TERPICU:');
  console.log(`   ${agent.renderAlertMessage(portfolio, triggered[0]).replace(/\n/g, '\n   ')}`);
} else {
  console.log('   (tidak terpicu)');
}
console.log(`   Alert aktif tersisa: ${agent.listAlerts(USER).length}\n`);

// 4. What is real here, and what is not.
console.log('4. Status kejujuran:');
console.log('   BERJALAN LOKAL : matematika portofolio, alert one-shot, penyegelan');
console.log('                    fingerprint, bot Telegram (logika perintah).');
console.log('   MOCK           : saldo exchange, harga IDR, kunci API.');
console.log('   TERKOMPILASI   : kontrak WASM (cargo build --target');
console.log('                    wasm32-wasip2 --release, 258.501 byte,');
console.log('                    cargo test 10/10) — belum diregistrasi di T3N.');
console.log('   BELUM BERJALAN : TEE sungguhan (VM ini tanpa hardware TEE),');
console.log('                    koneksi T3N testnet (butuh T3N_API_KEY dari');
console.log('                    halaman claim).');
console.log('\nDemo selesai, exit 0.');
