const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, allowRoles, requireApprovedAccount } = require('../middleware/auth');
const walletController = require('../controllers/walletController');

module.exports = (config) => {
  const router = express.Router();
  const controller = walletController(config);

  router.use(authenticate(config), requireApprovedAccount);
  router.get('/mine/statement', allowRoles('AGENT'), controller.exportWalletStatement);
  router.get('/mine', allowRoles('AGENT'), controller.getMyWallets);
  router.get('/agents/:agentId', validateObjectId('agentId'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.getAgentWallets);
  router.get('/agents/:agentId/statement', validateObjectId('agentId'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.exportWalletStatement);
  router.get('/agents/:agentId/adjustments', validateObjectId('agentId'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.listWalletAdjustments);
  router.post('/agents/:agentId/adjustments', requireApprovedAccount, validateObjectId('agentId'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.createWalletAdjustment);
  router.get('/summary', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.getWalletSummary);
  router.post('/fundings', requireApprovedAccount, allowRoles('SUPER_ADMIN', 'ADMIN'), controller.createFunding);
  router.get('/fundings', controller.listFundings);
  router.post('/fundings/:id/confirm', requireApprovedAccount, validateObjectId('id'), allowRoles('AGENT'), controller.confirmFunding);
  router.post('/fundings/:id/dispute', requireApprovedAccount, validateObjectId('id'), allowRoles('AGENT'), controller.disputeFunding);
  router.post('/fundings/:id/reopen', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.reopenFunding);
  router.post('/fundings/:id/resolve', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.resolveFundingDispute);
  router.post('/fundings/:id/cancel', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.cancelFunding);

  return router;
};
