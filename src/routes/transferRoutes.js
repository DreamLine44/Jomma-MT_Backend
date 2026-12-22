const express = require('express');
const validateObjectId = require('../middleware/validateObjectId');
const { authenticate, allowRoles, requireApprovedAccount } = require('../middleware/auth');
const transferController = require('../controllers/transferController');

module.exports = (config) => {
  const router = express.Router();
  const controller = transferController(config);

  router.use(authenticate(config), requireApprovedAccount);
  router.post('/', requireApprovedAccount, allowRoles('SUPER_ADMIN', 'ADMIN', 'CUSTOMER', 'AGENT'), controller.createTransfer);
  router.get('/', controller.listTransfers);
  router.get('/summary', controller.getTransferSummary);
  router.get('/export', controller.exportTransfersCsv);
  router.get('/receipts/archive', controller.exportReceiptArchive);
  router.get('/archive', allowRoles('SUPER_ADMIN', 'ADMIN', 'AGENT', 'CUSTOMER'), controller.listTransferArchive);
  router.get('/my/receipts', allowRoles('CUSTOMER'), controller.listMyReceipts);
  router.get('/reference/:reference/receipt', controller.downloadReceiptByReference);
  router.get('/agents', controller.listTransferAgents);
  router.get('/:id/receipt', validateObjectId('id'), controller.downloadReceipt);
  router.get('/:id', validateObjectId('id'), controller.getTransfer);
  router.post('/:id/approve', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.approveTransfer);
  router.post('/:id/reject', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.rejectTransfer);
  router.post('/:id/assign', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.assignTransfer);
  router.post('/:id/accept', requireApprovedAccount, validateObjectId('id'), allowRoles('AGENT'), controller.acceptTransfer);
  router.post('/:id/hold', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.holdTransfer);
  router.post('/:id/release-hold', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.releaseTransferHold);
  router.post('/:id/cancel', requireApprovedAccount, validateObjectId('id'), allowRoles('SUPER_ADMIN', 'ADMIN'), controller.cancelTransfer);
  router.patch('/:id/archive', allowRoles('SUPER_ADMIN', 'ADMIN', 'AGENT', 'CUSTOMER'), validateObjectId('id'), controller.updateTransferArchive);
  router.patch('/:id/important', allowRoles('SUPER_ADMIN', 'ADMIN', 'AGENT', 'CUSTOMER'), validateObjectId('id'), controller.updateTransferImportance);

  return router;
};
