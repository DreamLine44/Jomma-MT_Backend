'use strict';

function requiredPermission(req) {
  const path = `${req.baseUrl || ''}${req.path || ''}`.replace(/\/$/, '');
  const method = req.method;

  if (path.startsWith('/api/v1/users')) return method === 'GET' ? 'USERS_READ' : 'USERS_WRITE';
  if (path.includes('/wallets')) {
    if (method === 'GET') return 'WALLETS_READ';
    if (path.includes('/adjustments')) return 'WALLETS_ADJUST';
    return 'WALLETS_FUND';
  }
  if (path.includes('/transfers')) {
    if (method === 'GET') return 'TRANSFERS_READ';
    if (path.endsWith('/archive') || path.endsWith('/important')) return 'TRANSFERS_READ';
    if (method === 'POST' && path === '/api/v1/transfers') return 'TRANSFERS_CREATE';
    if (path.endsWith('/approve') || path.endsWith('/reject')) return 'TRANSFERS_APPROVE';
    if (path.endsWith('/assign')) return 'TRANSFERS_ASSIGN';
    return 'TRANSFERS_CANCEL';
  }
  if (path.includes('/payments')) return 'TRANSFERS_READ';
  if (path.includes('/ledger')) return 'LEDGER_READ';
  if (path.includes('/rates')) return method === 'GET' ? 'RATES_READ' : 'RATES_WRITE';
  if (path.includes('/business-settings')) return 'BUSINESS_SETTINGS_WRITE';
  if (path.includes('/audit-logs')) return 'AUDIT_READ';
  return null;
}

module.exports = { requiredPermission };
