/**
 * HTTP server — BrankasKoin. Node built-ins only (node:http).
 *
 *   GET  /         — landing page (live status, no secrets)
 *   GET  /health   — { ok, mode, vault, time }
 *   POST /webhook  — Telegram webhook: { update } -> bot.handleUpdate()
 *
 * Nothing is served that could contain a key. The server never logs request
 * bodies (a webhook body could contain a pasted key).
 */

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { CmcClient } from './prices.js';
import { BrankasKoinAgent } from './agent.js';
import { createLocalVault } from './sealed.js';
import { createBot, createTelegramSender } from './bot.js';
import { createHoldingsSourceFromEnv, createAgentVaultFromEnv } from './t3n-agent.js';

export function buildAgent({ prices = null, holdingsSource = null, vault = null } = {}) {
  // Vault default: lokal (demo). Jalur agen T3N memakai vault agen
  // (getSeal menanyakan `check` ke kontrak) — lihat buildBotFromEnv.
  const v = vault ?? createLocalVault();
  const priceClient = prices ?? new CmcClient();
  const holdings = holdingsSource ?? (async () => []);
  return new BrankasKoinAgent({ vault: v, prices: priceClient, holdingsSource: holdings });
}

/**
 * Request handler (req, res) — dipakai server node:http DAN sebagai
 * Vercel serverless function (default export di bawah). `mode`:
 * 'local-demo' (holdings mock, vault lokal BUKAN TEE) atau 't3n-agent'
 * (holdings dari kontrak vault lewat agen T3N, T3N_AGENT_API_KEY diset).
 */
export function createRequestHandler({ bot, agent, mode = 'local-demo' } = {}) {
  const startedAt = new Date().toISOString();
  const vaultLabel = mode === 't3n-agent' ? 't3n-tee' : 'local-test-only-NOT-A-TEE';
  return async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    // Rute dinormalisasi: Vercel rewrite /(.*) -> /api/index?path=$1
    // membuat function biasa menerima URL tujuan (/api/index), bukan path
    // asli — path asli dibawa di ?path=. Direct-run / Express menerima
    // path asli langsung. Ketiga bentuk ini dirutekan sama:
    //   /health  |  /api/index?path=health  |  /api/index/health
    let route = url.pathname;
    if (route === '/api/index') {
      const p = url.searchParams.get('path');
      route = p ? `/${p}` : '/';
    } else if (route.startsWith('/api/index/')) {
      route = `/${route.slice('/api/index/'.length)}`;
    }
    try {
      if (req.method === 'GET' && route === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, mode, vault: vaultLabel, startedAt, time: new Date().toISOString() }));
        return;
      }
      if (req.method === 'GET' && route === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>BrankasKoin</title></head><body>
<h1>🔒 BrankasKoin</h1>
<p>Agen portofolio kripto privat di TEE Terminal 3.</p>
<p>Kunci API exchange tersegel di dalam enclave — hanya agregat nilai portofolio (IDR) yang keluar.</p>
<p>Mode: <strong>${mode}</strong> (${mode === 't3n-agent' ? 'holdings dari kontrak vault via agen T3N' : 'vault lokal, BUKAN TEE — untuk pengujian saja'}).</p>
<p><a href="/health">/health</a></p>
</body></html>`);
        return;
      }
      if (req.method === 'POST' && route === '/webhook') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const update = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const reply = await bot.handleUpdate(update);
        if (reply !== null && update?.message?.chat?.id) {
          // The webhook caller (Telegram) gets 200; the reply is sent via the Bot API.
          await bot._send?.(update.message.chat.id, reply).catch(() => {});
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'not found' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: String(err?.message ?? err) }));
    }
  };
}

export function createServer({ bot, agent, port = 3000, mode = 'local-demo' } = {}) {
  const server = http.createServer(createRequestHandler({ bot, agent, mode }));
  return { server, port };
}

/**
 * Bangun bot + agent dari env (dipakai direct-run DAN Vercel). Bila
 * T3N_AGENT_API_KEY diset, holdings diambil dari kontrak vault lewat agen
 * (src/t3n-agent.js); bila tidak, perilaku lama: holdings mock kosong.
 * TIDAK PERNAH polling di sini — polling hanya di blok direct-run di bawah.
 */
export function buildBotFromEnv({ fetchImpl } = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  const t3nSource = createHoldingsSourceFromEnv(process.env, fetchImpl ? { fetchImpl } : {});
  // Mode t3n-agent: vault JUGA dari agen (getSeal menanyakan `check` ke
  // kontrak). Vault lokal di sini akan selalu kosong — kunci pemilik sudah
  // tersegel di TEE, bukan di memori server — jadi /portofolio akan selalu
  // gagal "Belum ada kunci tersegel" bila vault tidak diganti.
  const t3nVault = t3nSource ? createAgentVaultFromEnv(process.env, fetchImpl ? { fetchImpl } : {}) : null;
  const agent = buildAgent({ holdingsSource: t3nSource ?? undefined, vault: t3nVault ?? undefined });
  const sender = token ? createTelegramSender(token) : (async () => {});
  const bot = createBot({ agent, prices: agent.prices, sendMessage: sender });
  bot._send = sender;
  return { bot, agent, mode: t3nSource ? 't3n-agent' : 'local-demo', hasToken: Boolean(token) };
}

// Vercel serverless entry: default export HARUS function/server (pelajaran
// SinyalKoin — Vercel menolak modul tanpa default export). Handler dibangun
// malas (sekali, lalu di-cache) dari env. Tanpa TELEGRAM_BOT_TOKEN, webhook
// tetap menjawab 200 tapi tidak membalas apa pun.
let cachedHandler = null;
export default async function vercelHandler(req, res) {
  if (!cachedHandler) {
    const { bot, agent, mode } = buildBotFromEnv();
    cachedHandler = createRequestHandler({ bot, agent, mode });
  }
  return cachedHandler(req, res);
}

// Run directly: `node src/server.js` (polling mode when TELEGRAM_BOT_TOKEN is set).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.TELEGRAM_BOT_TOKEN || '';
  const { bot, agent, mode, hasToken } = buildBotFromEnv();
  const port = Number(process.env.PORT || 3000);
  const { server } = createServer({ bot, agent, port, mode });
  server.listen(port, () => {
    console.log(`BrankasKoin listening on :${port} (mode ${mode}${mode === 'local-demo' ? ', vault local-test-only-NOT-A-TEE' : ''})`);
    if (!token) console.log('TELEGRAM_BOT_TOKEN tidak diset — mode polling bot nonaktif, hanya HTTP.');
  });
  if (hasToken) {
    let offset = 0;
    const loop = async () => {
      try {
        offset = await bot.pollOnce({ token, offset });
      } catch (err) {
        console.error('poll error:', err.message);
      }
      setTimeout(loop, 1000);
    };
    loop();
  }
}
