const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, allowRoles, requireApprovedAccount } = require('../middleware/auth');
const ledgerController = require('../controllers/ledgerController');

module.exports = (config) => {
  const router = express.Router();
  const controller = ledgerController(config);

  router.use(authenticate(config), requireApprovedAccount);
  router.get('/mine', allowRoles('AGENT'), controller.listMyLedgerEntries);
  router.use(allowRoles('SUPER_ADMIN', 'ADMIN'));
  router.get('/', controller.listLedgerEntries);
  router.get('/reconcile', controller.reconcileLedger);
  router.get('/wallet-check/:agentId', validateObjectId('agentId'), controller.reconcileAgentWallet);

  return router;
};
