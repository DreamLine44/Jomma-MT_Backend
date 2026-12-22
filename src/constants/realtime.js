'use strict';

const REALTIME_ALLOWED_KEYS = Object.freeze([
  'notifications',
  'transfers',
  'transferStats',
  'payments',
  'receipts'
]);

function filterRealtimeKeys(keys) {
  if (!Array.isArray(keys)) return [];
  return [...new Set(keys.filter(key => REALTIME_ALLOWED_KEYS.includes(key)))];
}

module.exports = { REALTIME_ALLOWED_KEYS, filterRealtimeKeys };
