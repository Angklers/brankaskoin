/**
 * Vercel serverless entrypoint untuk BrankasKoin.
 * Memakai default export src/server.js — sebuah function handler (req, res),
 * BUKAN app Express (server ini node:http). Pelajaran SinyalKoin tetap
 * berlaku: default export HARUS function/server, kalau tidak Vercel menolak
 * modul dengan "Invalid export found". Env yang dibutuhkan di Vercel:
 * TELEGRAM_BOT_TOKEN, T3N_AGENT_API_KEY (baru — apiKey agen org-owned,
 * dari Secure Vault, JANGAN di repo), T3N_TENANT_DID (opsional),
 * WEBHOOK_URL (URL deployment ini, tanpa trailing slash).
 * Di Vercel bot berjalan via webhook, BUKAN polling (polling hanya bila
 * src/server.js dijalankan langsung dengan node).
 */
import handler from '../src/server.js';

export default handler;
