const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, allowRoles } = require('../middleware/auth');
const paymentController = require('../controllers/paymentController');

module.exports = (config) => {
  const router = express.Router();
  const controller = paymentController(config);

  router.use(authenticate(config));
  router.get('/mine', allowRoles('AGENT'), controller.listMyPayments);
  router.post('/transfers/:transferId/payout', validateObjectId('transferId'), allowRoles('AGENT'), controller.recordPayout);
  router.get('/', allowRoles('SUPER_ADMIN', 'ADMIN'), controller.listPayments);

  return router;
};
