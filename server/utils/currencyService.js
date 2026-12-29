// server/utils/currencyService.js
// Daily exchange rates via frankfurter.app (ECB data, no API key), cached in
// the currency_rates table for 24h. Returns the freshest known rate — a
// stale cached rate beats no rate when the fetch fails (travel wifi…).

const { db } = require('../db/database');

const RATE_TTL_MS = 24 * 60 * 60 * 1000;
// After a failed fetch, do not ask again for a while. Every budget page load
// used to wait out the full request timeout whenever the rate service was
// unreachable — with a stale (or no) rate in the cache, that was every load.
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;
const lastFailure = new Map(); // 'BASE>QUOTE' -> timestamp
const CODE_RE = /^[A-Z]{3}$/;

const isValidCode = (code) => typeof code === 'string' && CODE_RE.test(code);

/**
 * Rate to multiply an amount in `base` by to get `quote`.
 * Returns { rate, fetched_at } or null when unavailable.
 */
const getRate = async (base, quote) => {
  if (!isValidCode(base) || !isValidCode(quote)) return null;
  if (base === quote) return { rate: 1, fetched_at: Date.now() };

  const cached = db.prepare(
    'SELECT rate, fetched_at FROM currency_rates WHERE base = ? AND quote = ?'
  ).get(base, quote);

  if (cached && Date.now() - cached.fetched_at < RATE_TTL_MS) return cached;

  const pair = `${base}>${quote}`;
  if (Date.now() - (lastFailure.get(pair) || 0) < RETRY_AFTER_FAILURE_MS) {
    return cached || null; // stale beats nothing
  }

  try {
    const res = await fetch(
      `https://api.frankfurter.app/latest?from=${base}&to=${quote}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) throw new Error(`rate fetch ${res.status}`);
    const data = await res.json();
    const rate = data?.rates?.[quote];
    if (typeof rate !== 'number') throw new Error('rate missing in response');

    db.prepare(`
      INSERT INTO currency_rates (base, quote, rate, fetched_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(base, quote) DO UPDATE SET rate = excluded.rate, fetched_at = excluded.fetched_at
    `).run(base, quote, rate, Date.now());

    return { rate, fetched_at: Date.now() };
  } catch (error) {
    console.error(`Currency rate fetch failed (${base}->${quote}):`, error.message);
    lastFailure.set(pair, Date.now());
    return cached || null; // stale beats nothing
  }
};

/** Display symbol for an ISO code ('JPY' -> '¥'); falls back to the code. */
const symbolFor = (code) => {
  if (!isValidCode(code)) return null;
  try {
    const part = new Intl.NumberFormat('en', { style: 'currency', currency: code })
      .formatToParts(0)
      .find((p) => p.type === 'currency');
    return part ? part.value : code;
  } catch {
    return code;
  }
};

module.exports = { getRate, isValidCode, symbolFor };
