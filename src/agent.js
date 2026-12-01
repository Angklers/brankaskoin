/**
 * BrankasKoin agent — orchestration.
 *
 * The agent ties three pieces together and never touches a raw key:
 *   vault          — sealed-key store (local test vault, or the T3N vault)
 *   holdingsSource — async (userDid, seal) => [{ symbol, amount }]
 *                    local demo: mock exchange balances.
 *                    T3N: the `portfolio` contract call (src/t3n.js).
 *   prices         — a CmcClient, or a mock with the same quotesLatest().
 *
 * Outputs are aggregates only. Alerts are one-shot: they fire once and are
 * removed, so the user is not spammed.
 */

import { computePortfolio, evaluateAlert, formatIdr, formatPct, renderPortfolio } from './portfolio.js';
import { SealedKeyError, makeSeal, scrubSecrets } from './sealed.js';

export class BrankasKoinAgent {
  constructor({ vault, prices, holdingsSource }) {
    if (!vault || !prices || !holdingsSource) {
      throw new Error('BrankasKoinAgent butuh vault, prices, dan holdingsSource.');
    }
    this.vault = vault;
    this.prices = prices;
    this.holdingsSource = holdingsSource;
    this.alerts = new Map(); // userDid -> [{ id, thresholdIdr, direction, createdAt }]
    this._alertSeq = 0;
  }

  /** Seal a MOCK key for the local demo. In production the key is seeded into T3N, never here. */
  async sealMockKey(userDid, exchange) {
    const seal = makeSeal({ userDid, exchange, fingerprint: 'deadbeef00000001' });
    await this.vault.storeSeal(seal);
    return seal;
  }

  async getSeal(userDid) {
    return this.vault.getSeal(userDid);
  }

  async forgetKey(userDid) {
    return this.vault.forgetSeal(userDid);
  }

  /**
   * Full portfolio for a user: seal -> holdings (inside the enclave on T3N,
   * mocked locally) -> IDR prices -> aggregates only.
   */
  async getPortfolio(userDid) {
    const seal = await this.vault.getSeal(userDid);
    if (!seal) {
      throw new SealedKeyError(
        'Belum ada kunci tersegel. /kunci dulu (demo memakai kunci mock — jangan pernah tempel kunci asli di chat).',
      );
    }
    const holdings = await this.holdingsSource(userDid, seal);
    const symbols = [...new Set((holdings ?? []).map((h) => String(h.symbol).toUpperCase()))];
    const priceMap = await this.prices.priceMap(symbols);
    const portfolio = computePortfolio(holdings, priceMap);
    return { ...portfolio, exchange: seal.exchange, keyFingerprint: seal.keyFingerprint };
  }

  addAlert(userDid, { thresholdIdr, direction = 'above' }) {
    const threshold = Number(thresholdIdr);
    if (!Number.isFinite(threshold) || threshold <= 0) {
      throw new Error('Ambang alert harus angka Rupiah lebih dari 0.');
    }
    if (direction !== 'above' && direction !== 'below') {
      throw new Error("Arah alert harus 'above' (di atas) atau 'below' (di bawah).");
    }
    const list = this.alerts.get(userDid) ?? [];
    const alert = { id: ++this._alertSeq, thresholdIdr: threshold, direction, createdAt: new Date().toISOString() };
    list.push(alert);
    this.alerts.set(userDid, list);
    return alert;
  }

  listAlerts(userDid) {
    return [...(this.alerts.get(userDid) ?? [])];
  }

  removeAlert(userDid, id) {
    const list = this.alerts.get(userDid) ?? [];
    const next = list.filter((a) => a.id !== Number(id));
    this.alerts.set(userDid, next);
    return next.length !== list.length;
  }

  /**
   * Evaluate all of a user's alerts against a fresh portfolio. Triggered
   * alerts are returned AND removed (one-shot).
   */
  checkAlerts(userDid, portfolio) {
    const list = this.alerts.get(userDid) ?? [];
    const triggered = [];
    const remaining = [];
    for (const alert of list) {
      const result = evaluateAlert(portfolio, alert);
      if (result.triggered) triggered.push({ ...alert, ...result });
      else remaining.push(alert);
    }
    this.alerts.set(userDid, remaining);
    return triggered;
  }

  renderAlertMessage(portfolio, alert) {
    const dir = alert.direction === 'below' ? 'turun di bawah' : 'naik di atas';
    return (
      `🔔 Alert BrankasKoin\n\n` +
      `Portofolio kamu ${dir} ${formatIdr(alert.thresholdIdr)}.\n` +
      `Nilai sekarang: ${formatIdr(portfolio.totalIdr)} (${formatPct(portfolio.totalChange24hPct)} 24 jam).\n\n` +
      `Alert ini sudah dihapus (one-shot). Buat lagi dengan /alert kalau perlu.`
    );
  }

  /** Render + scrub: no secret may ever appear in a bot reply. */
  renderPortfolioMessage(portfolio, secrets = []) {
    return scrubSecrets(renderPortfolio(portfolio), secrets);
  }
}
