'use strict';

function normalizeRecipientName(value) {
  return typeof value === 'string' ? value.trim().toLocaleLowerCase() : '';
}

function normalizeRecipientPhone(value) {
  return typeof value === 'string' ? value.replace(/[\s().-]/g, '') : '';
}

function recipientDetailsMatch(enteredName, enteredPhone, transfer) {
  return Boolean(transfer) &&
    normalizeRecipientName(enteredName) !== '' &&
    normalizeRecipientPhone(enteredPhone) !== '' &&
    normalizeRecipientName(enteredName) === normalizeRecipientName(transfer.recipientName) &&
    normalizeRecipientPhone(enteredPhone) === normalizeRecipientPhone(transfer.recipientPhone);
}

module.exports = { normalizeRecipientName, normalizeRecipientPhone, recipientDetailsMatch };
