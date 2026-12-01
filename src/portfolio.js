/**
 * Portfolio math — BrankasKoin. Pure functions, no I/O, no secrets.
 *
 * A "holding" is { symbol, amount } where amount is a decimal quantity of
 * the asset (e.g. 0.05 BTC). A "price" is { symbol, priceIdr, change24h }
 * where change24h is a percentage number (e.g. 1.1 means +1.10%).
 *
 * Everything is computed in whole rupiah (IDR has no minor units in
 * practice for display). Only aggregates are ever returned — this module
 * never sees an API key.
 */

/** Format a rupiah amount the Indonesian way: Rp178.028.628 */
export function formatIdr(amount) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  // id-ID currency inserts a non-breaking space after "Rp" — strip it so
  // Telegram messages (and tests) see the compact "Rp178.028.628" form.
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  })
    .format(Math.round(amount))
    .replace(/ /g, '');
}

/** Format a signed percent with Indonesian decimal comma: +1,10% / -0,80% */
export function formatPct(pct) {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return '—';
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

function isFiniteNumber(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

/**
 * Compute a portfolio from holdings + prices.
 *
 * @param {Array<{symbol: string, amount: number}>} holdings
 * @param {Map<string, {priceIdr: number, change24h: number|null}>|Object} prices
 *   — a Map keyed by upper-case symbol, or a plain object.
 * @returns {{
 *   assets: Array<{symbol, amount, priceIdr, valueIdr, change24h, valueChange24hIdr, priced: boolean}>,
 *   totalIdr: number, totalChange24hPct: number|null, unpriced: string[], asOf: string
 * }}
 */
export function computePortfolio(holdings, prices) {
  const priceOf = (symbol) => {
    const key = String(symbol).toUpperCase();
    if (prices instanceof Map) return prices.get(key) ?? null;
    return prices?.[key] ?? prices?.[key.toLowerCase()] ?? null;
  };

  const assets = [];
  const unpriced = [];
  let totalIdr = 0;
  let prevTotalIdr = 0; // yesterday's total, implied by 24h changes

  for (const h of holdings ?? []) {
    const symbol = String(h?.symbol ?? '').toUpperCase();
    const amount = Number(h?.amount);
    if (!symbol || !isFiniteNumber(amount) || amount < 0) continue;
    const price = priceOf(symbol);
    if (!price || !isFiniteNumber(price.priceIdr) || price.priceIdr <= 0) {
      assets.push({ symbol, amount, priceIdr: null, valueIdr: null, change24h: null, valueChange24hIdr: null, priced: false });
      unpriced.push(symbol);
      continue;
    }
    const valueIdr = Math.round(amount * price.priceIdr);
    const change24h = isFiniteNumber(price.change24h) ? price.change24h : null;
    // value 24h ago implied by the change: value / (1 + pct/100)
    const prevValueIdr = change24h === null ? null : valueIdr / (1 + change24h / 100);
    const valueChange24hIdr = prevValueIdr === null ? null : Math.round(valueIdr - prevValueIdr);
    assets.push({ symbol, amount, priceIdr: price.priceIdr, valueIdr, change24h, valueChange24hIdr, priced: true });
    totalIdr += valueIdr;
    if (prevValueIdr !== null) prevTotalIdr += prevValueIdr;
  }

  // Sort biggest first — the user reads the total, then the big positions.
  assets.sort((a, b) => (b.valueIdr ?? -1) - (a.valueIdr ?? -1));

  const totalChange24hPct =
    prevTotalIdr > 0 && totalIdr > 0 ? ((totalIdr - prevTotalIdr) / prevTotalIdr) * 100 : null;

  return { assets, totalIdr, totalChange24hPct, unpriced, asOf: new Date().toISOString() };
}

/**
 * One-shot alert evaluation. An alert fires once and is then removed by the
 * caller (see src/agent.js).
 *
 * @param {{totalIdr: number}} portfolio
 * @param {{thresholdIdr: number, direction: 'above'|'below'}} alert
 * @returns {{triggered: boolean, totalIdr: number, thresholdIdr: number, direction: string}}
 */
export function evaluateAlert(portfolio, alert) {
  const totalIdr = Number(portfolio?.totalIdr);
  const thresholdIdr = Number(alert?.thresholdIdr);
  if (!isFiniteNumber(totalIdr) || !isFiniteNumber(thresholdIdr) || thresholdIdr <= 0) {
    return { triggered: false, totalIdr, thresholdIdr, direction: alert?.direction ?? 'above' };
  }
  const triggered =
    alert.direction === 'below' ? totalIdr <= thresholdIdr : totalIdr >= thresholdIdr;
  return { triggered, totalIdr, thresholdIdr, direction: alert.direction ?? 'above' };
}

/** Render a portfolio as the Indonesian Telegram message the user sees. */
export function renderPortfolio(portfolio, { title = 'Portofolio kamu (privat)', topN = 10 } = {}) {
  const lines = [`🔒 ${title}`, ''];
  // Telegram menolak pesan >4096 karakter — tampilkan hanya top-N aset
  // terbesar (assets sudah diurutkan dari yang terbesar), sisanya diringkas.
  const priced = portfolio.assets.filter((a) => a.priced);
  const shown = priced.slice(0, topN);
  for (const a of shown) {
    const arrow = (a.change24h ?? 0) >= 0 ? '▲' : '▼';
    lines.push(
      `• ${a.symbol}: ${a.amount} × ${formatIdr(a.priceIdr)} = ${formatIdr(a.valueIdr)} (${arrow} ${formatPct(a.change24h)})`,
    );
  }
  const rest = priced.length - shown.length;
  if (rest > 0) lines.push(`… dan ${rest} aset lain (lihat total di bawah).`);
  if (portfolio.unpriced.length > 0) {
    lines.push(`• ${portfolio.unpriced.length} aset tanpa harga — tidak masuk total.`);
  }
  lines.push('');
  lines.push(`Total: ${formatIdr(portfolio.totalIdr)}`);
  if (portfolio.totalChange24hPct !== null) {
    const arrow = portfolio.totalChange24hPct >= 0 ? '▲' : '▼';
    lines.push(`Perubahan 24 jam: ${arrow} ${formatPct(portfolio.totalChange24hPct)}`);
  }
  lines.push('Kunci API kamu tersegel di TEE — tidak pernah keluar dari enclave.');
  return lines.join('\n');
}
