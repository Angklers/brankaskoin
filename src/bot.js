/**
 * Telegram bot — BrankasKoin (Indonesian).
 *
 * Plain Telegram Bot API over fetch (no extra dependency): getUpdates for
 * polling, sendMessage for replies. `handleUpdate()` is pure logic over an
 * update object and returns the reply text (or null), so it is unit-testable
 * without any network.
 *
 * SECURITY: the bot NEVER asks for a real exchange API key in chat and
 * refuses anything that looks like one. Keys are sealed via the T3N secrets
 * map from the user's own device (see src/t3n.js). In local demo mode,
 * /kunci registers a MOCK seal only.
 */

import { formatIdr, formatPct } from './portfolio.js';
import { looksLikeApiKey } from './sealed.js';

export const HELP_TEXT = [
  '🔒 BrankasKoin — portofolio kripto privat di TEE Terminal 3.',
  '',
  'Kunci API exchange kamu tersegel di dalam enclave T3N. Agen menghitung',
  'nilai portofolio dalam Rupiah tanpa pernah melihat atau mengekspos kunci itu.',
  '',
  'Perintah:',
  '/portofolio — nilai portofolio kamu (IDR)',
  '/harga <SIMBOL> — harga 1 koin, mis. /harga BTC',
  '/alert <JUMLAH_RP> [diatas|dibawah] — alert sekali pakai, mis. /alert 200000000 dibawah',
  '/alerts — daftar alert aktif',
  '/hapusalert <nomor> — hapus alert',
  '/kunci — segel kunci (mode demo: kunci MOCK, bukan kunci asli)',
  '/hapuskunci — hapus segel kunci',
  '/bantuan — pesan ini',
  '',
  '⚠️ Jangan pernah menempel kunci API asli di chat ini.',
].join('\n');

const MOCK_KEY_TEXT =
  'Mode demo: kunci MOCK tersegel (fingerprint deadbeef00000001). ' +
  'Di produksi, kunci API asli kamu disegel lewat peta secrets T3N dari perangkatmu sendiri — ' +
  'bukan ditempel di chat.';

export function createBot({ agent, prices, sendMessage }) {
  if (!agent || !prices || !sendMessage) throw new Error('createBot butuh agent, prices, dan sendMessage.');

  const userDidOf = (update) => `tg:${update?.message?.from?.id ?? 'unknown'}`;

  async function cmdPortfolio(update) {
    const userDid = userDidOf(update);
    try {
      const portfolio = await agent.getPortfolio(userDid);
      const triggered = agent.checkAlerts(userDid, portfolio);
      let text = agent.renderPortfolioMessage(portfolio);
      for (const t of triggered) text += '\n\n' + agent.renderAlertMessage(portfolio, t);
      return text;
    } catch (err) {
      return `Tidak bisa mengambil portofolio: ${err.message}`;
    }
  }

  async function cmdPrice(args) {
    const symbol = (args[0] ?? '').toUpperCase();
    if (!symbol) return 'Pakai: /harga <SIMBOL>, contoh /harga BTC';
    try {
      const coins = await prices.quotesLatest([symbol], 'IDR');
      const c = coins.find((x) => x.symbol === symbol);
      if (!c || c.priceIdr === null) return `Harga ${symbol} tidak ditemukan.`;
      const arrow = (c.change24h ?? 0) >= 0 ? '▲' : '▼';
      return `${c.symbol}: ${formatIdr(c.priceIdr)} (${arrow} ${formatPct(c.change24h)} 24 jam)`;
    } catch (err) {
      return `Tidak bisa mengambil harga: ${err.message}`;
    }
  }

  function cmdAlert(userDid, args) {
    const threshold = Number(String(args[0] ?? '').replace(/[.,_]/g, ''));
    const dirWord = (args[1] ?? 'diatas').toLowerCase();
    const direction = dirWord.startsWith('dibawah') || dirWord === 'below' ? 'below' : 'above';
    if (!Number.isFinite(threshold) || threshold <= 0) {
      return 'Pakai: /alert <JUMLAH_RP> [diatas|dibawah], contoh /alert 200000000 dibawah';
    }
    const alert = agent.addAlert(userDid, { thresholdIdr: threshold, direction });
    const dir = direction === 'below' ? 'turun di bawah' : 'naik di atas';
    return `🔔 Alert #${alert.id} dibuat: kabari aku kalau portofolio ${dir} ${formatIdr(threshold)}. Sekali pakai.`;
  }

  /**
   * Handle one Telegram update. Returns the reply text, or null when the
   * update needs no reply. Never echoes user input that looks like a key.
   */
  async function handleUpdate(update) {
    const msg = update?.message;
    if (!msg || typeof msg.text !== 'string') return null;
    const text = msg.text.trim();
    if (looksLikeApiKey(text)) {
      return (
        '⚠️ Itu kelihatan seperti kunci API. JANGAN ditempel di chat — kunci ' +
        'tidak pernah dikirim lewat Telegram. Di produksi, kunci disegel lewat ' +
        'peta secrets T3N dari perangkatmu sendiri. Pesan ini sudah dihapus dari balasan.'
      );
    }
    const [cmd, ...args] = text.split(/\s+/);
    const userDid = userDidOf(update);

    switch (cmd) {
      case '/start':
      case '/bantuan':
        return HELP_TEXT;
      case '/portofolio':
        return cmdPortfolio(update);
      case '/harga':
        return cmdPrice(args);
      case '/alert':
        return cmdAlert(userDid, args);
      case '/alerts': {
        const list = agent.listAlerts(userDid);
        if (list.length === 0) return 'Belum ada alert aktif. Buat dengan /alert <JUMLAH_RP>.';
        return ['🔔 Alert aktif:', ...list.map((a) => `#${a.id} — ${a.direction === 'below' ? 'di bawah' : 'di atas'} ${formatIdr(a.thresholdIdr)}`)].join('\n');
      }
      case '/hapusalert': {
        const ok = agent.removeAlert(userDid, args[0]);
        return ok ? `Alert #${args[0]} dihapus.` : `Alert #${args[0]} tidak ditemukan.`;
      }
      case '/kunci': {
        const exchange = (args[0] ?? 'binance').toLowerCase();
        try {
          const seal = await agent.sealMockKey(userDid, exchange);
          return `🔒 ${MOCK_KEY_TEXT}\nExchange: ${seal.exchange}\nFingerprint: ${seal.keyFingerprint}`;
        } catch (err) {
          return `Tidak bisa menyegel kunci: ${err.message}`;
        }
      }
      case '/hapuskunci': {
        try {
          const deleted = await agent.forgetKey(userDid);
          return deleted ? 'Segel kunci dihapus.' : 'Tidak ada segel kunci untuk dihapus.';
        } catch (err) {
          return `Tidak bisa menghapus segel kunci: ${err.message}`;
        }
      }
      default:
        return 'Perintah tidak dikenal. Ketik /bantuan untuk daftar perintah.';
    }
  }

  /** Long-polling loop (used by src/server.js when run with TELEGRAM_BOT_TOKEN). */
  async function pollOnce({ token, offset = 0, timeoutSec = 10, fetchImpl = globalThis.fetch } = {}) {
    const url = `https://api.telegram.org/bot${token}/getUpdates?offset=${offset}&timeout=${timeoutSec}`;
    const res = await fetchImpl(url);
    const body = await res.json().catch(() => ({}));
    if (!body.ok) throw new Error(`Telegram getUpdates gagal: ${body.description ?? res.status}`);
    let nextOffset = offset;
    for (const update of body.result ?? []) {
      nextOffset = Math.max(nextOffset, update.update_id + 1);
      const reply = await handleUpdate(update);
      if (reply !== null && update.message?.chat?.id) {
        await sendMessage(update.message.chat.id, reply);
      }
    }
    return nextOffset;
  }

  return { handleUpdate, pollOnce, HELP_TEXT };
}

/** sendMessage implementation over the raw Bot API (fetch only). */
export function createTelegramSender(token, fetchImpl = globalThis.fetch) {
  return async (chatId, text) => {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!body.ok) throw new Error(`Telegram sendMessage gagal: ${body.description ?? res.status}`);
    return body.result;
  };
}
