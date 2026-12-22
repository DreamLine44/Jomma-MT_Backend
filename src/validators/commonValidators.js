'use strict';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL_PATTERN.test(value);
}

function isValidTemporaryPassword(value) {
  return typeof value === 'string'
    && Array.from(value).length >= 12
    && /\p{L}/u.test(value)
    && Buffer.byteLength(value, 'utf8') <= 72;
}

function isValidPhone(value) {
  return typeof value === 'string'
    && value.length <= 30
    && /^[+0-9() .-]*$/.test(value);
}

function isValidPassword(value) {
  return typeof value === 'string'
    && Array.from(value).length >= 12
    && Buffer.byteLength(value, 'utf8') <= 72;
}

function isValidObjectId(value) {
  return typeof value === 'string' && /^[a-fA-F0-9]{24}$/.test(value);
}

function pagination(query, defaultLimit = 25, maxLimit = 100) {
  const pageValue = typeof query.page === 'string' || typeof query.page === 'number' ? Number(query.page) : NaN;
  const limitValue = typeof query.limit === 'string' || typeof query.limit === 'number' ? Number(query.limit) : NaN;
  const page = Number.isSafeInteger(pageValue) && pageValue > 0 && pageValue <= 100000 ? pageValue : 1;
  const limit = Number.isSafeInteger(limitValue) && limitValue > 0
    ? Math.min(limitValue, maxLimit)
    : defaultLimit;
  const skip = (page - 1) * limit;
  return { page, limit, skip: Number.isSafeInteger(skip) ? skip : 0 };
}

module.exports = { isValidEmail, isValidObjectId, isValidPassword, isValidTemporaryPassword, isValidPhone, pagination };
