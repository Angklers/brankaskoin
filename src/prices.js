/**
 * CoinMarketCap price client — BrankasKoin.
 *
 * Same proven pattern as SinyalKoin (~/workspace/cmc-api-hackathon/src/cmc.js):
 *  - Without CMC_API_KEY -> Keyless API (no auth header).
 *  - With CMC_API_KEY    -> Pro API + X-CMC_PRO_API_KEY header.
 *  - Retry up to 3x on 429/5xx; quotes/latest falls back to listings/latest.
 *  - Symbols are deduplicated by largest market cap (junk same-symbol
 *    tokens must never be mistaken for the canonical coin).
 *
 * The key comes from the environment only. It is never written to a file,
 * never logged, and never sent anywhere except api.coinmarketcap.com /
 * pro-api.coinmarketcap.com.
 */

const KEYLESS_BASE = 'https://pro-api.coinmarketcap.com/public-api';
const PRO_BASE = 'https://pro-api.coinmarketcap.com';
const RETRYABLE_STATUS = [429, 500, 502, 503, 504];

export class CmcError extends Error {
  constructor(message, status = null, errorCode = null) {
    super(message);
    this.name = 'CmcError';
    this.status = status;
    this.errorCode = errorCode;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function pickQuote(raw, convert) {
  const q = raw?.quote;
  if (!q) return null;
  if (Array.isArray(q)) return q.find((x) => x?.symbol === convert) ?? null;
  return q[convert] ?? null;
}

export function normalizeCoin(raw, convert = 'IDR') {
  const q = pickQuote(raw, convert) ?? {};
  return {
    id: raw.id,
    name: raw.name,
    symbol: raw.symbol,
    rank: raw.cmc_rank ?? null,
    priceIdr: convert === 'IDR' ? (q.price ?? null) : null,
    change24h: q.percent_change_24h ?? null,
    marketCap: q.market_cap ?? null,
    lastUpdated: q.last_updated ?? raw.last_updated ?? null,
  };
}

/** Keep only the largest-market-cap coin per symbol. */
export function dedupeBySymbol(coins) {
  const best = new Map();
  for (const c of coins) {
    const prev = best.get(c.symbol);
    if (!prev || (c.marketCap ?? 0) > (prev.marketCap ?? 0)) best.set(c.symbol, c);
  }
  return [...best.values()];
}

export class CmcClient {
  constructor({ apiKey = process.env.CMC_API_KEY || '', fetchImpl = globalThis.fetch, cacheTtlMs = {} } = {}) {
    this.apiKey = apiKey;
    this.base = apiKey ? PRO_BASE : KEYLESS_BASE;
    this.mode = apiKey ? 'pro' : 'keyless';
    this.fetchImpl = fetchImpl;
    this.cache = new Map();
    this.cacheTtlMs = { listings: 60_000, ...cacheTtlMs };
  }

  _cacheGet(key) {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > hit.ttl) {
      this.cache.delete(key);
      return null;
    }
    return hit.value;
  }

  _cacheSet(key, value, ttl) {
    this.cache.set(key, { value, at: Date.now(), ttl });
  }

  async request(path, params = {}, { retries = 3 } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const headers = { Accept: 'application/json' };
    if (this.apiKey) headers['X-CMC_PRO_API_KEY'] = this.apiKey;

    let lastErr = null;
    for (let attempt = 1; attempt <= retries; attempt++) {
      let res;
      try {
        res = await this.fetchImpl(url.toString(), {
          headers,
          signal: AbortSignal.timeout(8000),
        });
      } catch (err) {
        lastErr = new CmcError(`Tidak bisa menghubungi CoinMarketCap: ${err.message}`);
        await sleep(500 * attempt);
        continue;
      }
      const body = await res.json().catch(() => ({}));
      const status = body?.status ?? {};
      if (res.ok && String(status.error_code ?? '0') === '0') return body.data;
      const code = Number(status.error_code ?? res.status);
      const msg = status.error_message || `HTTP ${res.status}`;
      lastErr = new CmcError(msg, res.status, code);
      if (RETRYABLE_STATUS.includes(res.status) || (code >= 500 && code < 600)) {
        await sleep(500 * attempt);
        continue;
      }
      throw lastErr;
    }
    if (lastErr?.status === 429 || lastErr?.errorCode === 429) {
      throw new CmcError('API CoinMarketCap lagi sibuk (rate limit). Coba lagi sebentar lagi.', 429, 429);
    }
    throw new CmcError('API CoinMarketCap lagi sibuk, coba lagi sebentar lagi.', lastErr?.status ?? null, lastErr?.errorCode ?? null);
  }

  async listingsLatest({ convert = 'IDR', limit = 10 } = {}) {
    const key = `listings:${convert}:${limit}`;
    const hit = this._cacheGet(key);
    if (hit) return hit;
    const data = await this.request('/v3/cryptocurrency/listings/latest', { convert, limit, sort: 'market_cap', sort_dir: 'desc' });
    const coins = dedupeBySymbol((Array.isArray(data) ? data : []).map((c) => normalizeCoin(c, convert)));
    this._cacheSet(key, coins, this.cacheTtlMs.listings);
    return coins;
  }

  /**
   * Prices for 1+ symbols in IDR. Returns [{ symbol, priceIdr, change24h }].
   * Falls back to listings/latest when quotes/latest keeps failing.
   */
  async quotesLatest(symbols, convert = 'IDR') {
    const list = (Array.isArray(symbols) ? symbols : [symbols])
      .map((s) => String(s).trim().toUpperCase())
      .filter(Boolean);
    if (list.length === 0) return [];

    const key = `quotes:${convert}:${list.join(',')}`;
    const hit = this._cacheGet(key);
    if (hit) return hit;

    try {
      const data = await this.request('/v3/cryptocurrency/quotes/latest', { symbol: list.join(','), convert });
      const coins = dedupeBySymbol(
        (Array.isArray(data) ? data : Object.values(data ?? {}))
          .map((c) => normalizeCoin(c, convert))
          .filter((c) => list.includes(c.symbol)),
      );
      this._cacheSet(key, coins, this.cacheTtlMs.listings);
      return coins;
    } catch (err) {
      const top = await this.listingsLatest({ convert, limit: 200 });
      const found = top.filter((c) => list.includes(c.symbol));
      if (found.length > 0) return found;
      throw err;
    }
  }

  /** Prices as a Map keyed by symbol, for computePortfolio(). */
  async priceMap(symbols) {
    const coins = await this.quotesLatest(symbols, 'IDR');
    const map = new Map();
    for (const c of coins) {
      map.set(c.symbol, { priceIdr: c.priceIdr, change24h: c.change24h });
    }
    return map;
  }
}
