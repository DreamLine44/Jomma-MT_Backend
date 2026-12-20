const AppError = require('./AppError');
const DECIMALS = Object.freeze({ EUR: 2, GBP: 2, GMD: 2 });
function toMinorUnits(value, currency) {
  const decimals = DECIMALS[currency];
  if (decimals === undefined || (typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '' || !/^\d+(\.\d{1,2})?$/.test(String(value))) throw new AppError('Invalid amount or unsupported currency.',400,'INVALID_AMOUNT');
  const [whole, fraction = ''] = String(value).split('.'); const minor = Number(whole) * (10 ** decimals) + Number(fraction.padEnd(decimals,'0'));
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new AppError('Amount must be a positive safe monetary value.',400,'INVALID_AMOUNT'); return minor;
}
function multiplyMinorByRate(amountMinor, rate) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !Number.isFinite(rate) || rate <= 0 || rate > 1000000) {
    throw new AppError('Invalid amount or exchange rate.', 400, 'INVALID_RATE');
  }
  // Convert the decimal rate to an integer fraction before multiplication so
  // floating-point multiplication cannot silently change a payout by a centime.
  const text = String(rate);
  if (!/^\d+(?:\.\d{1,8})?$/.test(text)) {
    throw new AppError('Exchange rates may contain at most 8 decimal places.', 400, 'INVALID_RATE');
  }
  const [whole, fraction = ''] = text.split('.');
  const scale = 10n ** BigInt(fraction.length);
  const numerator = BigInt(whole + fraction);
  const product = BigInt(amountMinor) * numerator;
  const rounded = (product + scale / 2n) / scale;
  const result = Number(rounded);
  if (!Number.isSafeInteger(result) || result <= 0) {
    throw new AppError('Calculated payout exceeds the supported safe monetary range.', 400, 'INVALID_AMOUNT');
  }
  return result;
}

function fromMinorUnits(value, currency) { if (!Number.isSafeInteger(value) || DECIMALS[currency] === undefined) throw new AppError('Invalid minor-unit amount.',400); return (value / (10 ** DECIMALS[currency])).toFixed(DECIMALS[currency]); }
module.exports = { DECIMALS, toMinorUnits, multiplyMinorByRate, fromMinorUnits };
