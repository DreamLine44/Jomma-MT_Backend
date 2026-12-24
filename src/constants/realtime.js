'use strict';

const REALTIME_ALLOWED_KEYS = Object.freeze([
  'notifications',
  'transfers',
  'transferStats',
  'payments',
  'receipts',
  'fundings',
  'pendingFundingCount',
  'wallets',
  'summary',
  'ledger',
  'audit',
  'chats',
  'chatUnreadCount'
]);

function filterRealtimeKeys(keys) {
  if (!Array.isArray(keys)) return [];
  return [...new Set(keys.filter(key => REALTIME_ALLOWED_KEYS.includes(key)))];
}

module.exports = { REALTIME_ALLOWED_KEYS, filterRealtimeKeys };
