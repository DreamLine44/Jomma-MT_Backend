const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, allowRoles, requireApprovedAccount } = require('../middleware/auth');
const rateController = require('../controllers/rateController');

module.exports = (config) => {
  const router = express.Router();
  const controller = rateController(config);

  router.use(authenticate(config), requireApprovedAccount);
  router.get('/current', controller.getCurrentRates);
  router.get('/', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.listRates);
  router.post('/', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.createRate);
  router.patch('/:id/status', validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.updateRateStatus);

  return router;
};
