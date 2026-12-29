// client/src/utils/currencyUtils.js
import i18n from '../i18n';

/** Display symbol for an ISO code ('JPY' -> '¥'); falls back to the code. */
export const symbolFor = (code) => {
  if (!/^[A-Z]{3}$/.test(code || '')) return null;
  try {
    const part = new Intl.NumberFormat('en', { style: 'currency', currency: code })
      .formatToParts(0)
      .find((p) => p.type === 'currency');
    return part ? part.value : code;
  } catch {
    return code;
  }
};

const isCode = (code) => /^[A-Z]{3}$/.test(code || '');

/** Decimal places of a currency: 0 for JPY, 2 for EUR, 3 for KWD (2 when unknown). */
export const decimalsFor = (code) => {
  if (!isCode(code)) return 2;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code })
      .resolvedOptions().maximumFractionDigits;
  } catch {
    return 2;
  }
};

/**
 * An amount of money as text, the way that currency is written: its own
 * number of decimals (¥1,200 — never ¥1,200.00; €12.50 — never €12.5), and
 * digits and symbol placed for the app language ("1 234,50 €" in French).
 *
 * @param {number|string} amount
 * @param {object} [options]
 * @param {string} [options.code]   ISO code — preferred, gives full formatting
 * @param {string} [options.symbol] legacy free-text symbol for budgets that
 *   have no ISO code; used as a prefix with two decimals
 * @param {boolean} [options.whole] round to whole units (compact summaries)
 */
export const formatMoney = (amount, { code, symbol, whole = false } = {}) => {
  const value = Number(amount);
  if (!Number.isFinite(value)) return '';
  const language = i18n.resolvedLanguage || i18n.language || 'en';

  if (isCode(code)) {
    try {
      return new Intl.NumberFormat(language, {
        style: 'currency',
        currency: code,
        currencyDisplay: 'narrowSymbol',
        ...(whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
      }).format(value);
    } catch {
      // unknown code: fall through to the plain form
    }
  }

  const digits = whole ? 0 : 2;
  const number = value.toLocaleString(language, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${symbol || (isCode(code) ? `${code} ` : '')}${number}`;
};

/**
 * Build a converter from the exchange rates at hand.
 *
 * @param {Array<{from: string, to: string, rate: number}|null|false>} pairs
 *   known rates (1 `from` = `rate` `to`); empty entries are ignored
 * @returns {(amount: number, from: string, to: string) => number|null}
 *   the converted amount, or null when no rate links the two currencies.
 *   null is deliberate: adding an unconverted amount to a total in another
 *   currency (30,000 yen counted as 30,000 euros) is worse than leaving it
 *   out and saying so.
 */
export const makeConverter = (pairs) => {
  const rates = (pairs || []).filter((p) => p && isCode(p.from) && isCode(p.to) && p.rate > 0);
  const direct = (from, to) => {
    for (const p of rates) {
      if (p.from === from && p.to === to) return p.rate;
      if (p.from === to && p.to === from) return 1 / p.rate;
    }
    return null;
  };
  return (amount, from, to) => {
    if (!from || !to || from === to) return amount;
    const rate = direct(from, to);
    if (rate !== null) return amount * rate;
    // Two hops through a currency both sides have a rate with (typically
    // the user's home currency)
    const pivots = new Set(rates.flatMap((p) => [p.from, p.to]));
    for (const pivot of pivots) {
      const first = direct(from, pivot);
      const second = direct(pivot, to);
      if (first !== null && second !== null) return amount * first * second;
    }
    return null;
  };
};
