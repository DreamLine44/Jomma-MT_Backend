const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, allowRoles } = require('../middleware/auth');
const walletController = require('../controllers/walletController');

module.exports = (config) => {
  const router = express.Router();
  const controller = walletController(config);

  router.use(authenticate(config));
  router.get('/mine', allowRoles('AGENT'), controller.getMyWallets);
  router.get('/agents/:agentId', validateObjectId('agentId'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.getAgentWallets);
  router.get('/agents/:agentId/adjustments', validateObjectId('agentId'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.listWalletAdjustments);
  router.post('/agents/:agentId/adjustments', validateObjectId('agentId'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.createWalletAdjustment);
  router.get('/summary', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.getWalletSummary);
  router.post('/fundings', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.createFunding);
  router.get('/fundings', controller.listFundings);
  router.post('/fundings/:id/confirm', validateObjectId('id'), allowRoles('AGENT'), controller.confirmFunding);
  router.post('/fundings/:id/dispute', validateObjectId('id'), allowRoles('AGENT'), controller.disputeFunding);
  router.post('/fundings/:id/reopen', validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.reopenFunding);
  router.post('/fundings/:id/resolve', validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.resolveFundingDispute);
  router.post('/fundings/:id/cancel', validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.cancelFunding);

  return router;
};
