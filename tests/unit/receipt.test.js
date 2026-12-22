const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReceiptPdf } = require('../../src/utils/receiptPdf');

test('creates a downloadable PDF receipt with reference and non-proof notice', () => {
  const pdf = buildReceiptPdf({
    reference: 'TRF-TEST123', status: 'PAID', createdAt: new Date('2026-12-19T10:00:00Z'),
    senderName: 'Sender Example', senderPhone: '+34123456789', recipientName: 'Recipient Example', recipientPhone: '+2201234567',
    sourceAmountMinor: 10000, sourceCurrency: 'EUR', payoutAmountMinor: 750000, payoutCurrency: 'GMD', exchangeRate: 75,
    sourceAgent: { name: 'Sender Agent' }, assignedAgent: { name: 'Recipient Agent' }, createdBy: { name: 'Admin Example', role: 'ADMIN' }, recipientConfirmed: true, approvedAt: new Date('2026-12-19T10:05:00Z'), paidAt: new Date('2026-12-19T11:00:00Z')
  }, { businessName: 'Jomma-MT', businessPhone: '+2201234567', businessAddress: 'The Gambia' });
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('TRF-TEST123'));
  assert.ok(text.includes('(JT Transfer)'));
  assert.ok(text.includes('/Subtype /Image'));
  assert.ok(text.includes('/Logo Do'));
  const startXref = Number(text.match(/startxref\n(\d+)\n%%EOF$/)?.[1]);
  assert.equal(text.slice(startXref, startXref + 5), 'xref\n');
  const xrefLines = text.slice(startXref).split('\n');
  const objectCount = Number(xrefLines[1].split(' ')[1]);
  for (let objectId = 1; objectId < objectCount; objectId += 1) {
    const offset = Number(xrefLines[2 + objectId].slice(0, 10));
    assert.ok(text.startsWith(`${objectId} 0 obj\n`, offset));
  }
  assert.ok(text.includes('JOMMA-MT'));
  assert.ok(text.includes('Business phone'));
  assert.ok(text.includes('+2201234567'));
  assert.ok(text.includes('Sender Agent'));
  assert.ok(text.includes('Recipient Agent'));
  assert.ok(text.includes('Admin Example'));
  assert.ok(text.includes('Creator role'));
  assert.ok(text.includes('not proof of payout'));
  assert.ok(text.includes('Recipient details checked'));
  assert.ok(text.includes('Admin approval'));
  assert.ok(text.includes('Agent confirmed at'));
  assert.ok(text.endsWith('%%EOF'));
});

test('wraps long receipt details across additional PDF pages', () => {
  const pdf = buildReceiptPdf({
    reference: 'TRF-LONG-DETAILS', status: 'PAID', createdAt: new Date(),
    senderName: 'Sender', recipientName: 'Recipient', recipientPhone: '+2201234567',
    sourceAmountMinor: 10000, sourceCurrency: 'EUR', payoutAmountMinor: 750000, payoutCurrency: 'GMD',
    exchangeRate: 75, payoutNote: 'Long note '.repeat(120)
  }, { businessName: 'Jomma-MT', businessAddress: 'Very long address '.repeat(160) });
  const text = pdf.toString('latin1');
  assert.match(text, /\/Count [2-9]/);
  assert.ok(text.includes('This receipt is a reference document only'));
});

test('continuation receipt pages use the saved business name', () => {
  const pdf = buildReceiptPdf({
    reference: 'TRF-CUSTOM-BRAND', status: 'PAID', createdAt: new Date(),
    senderName: 'Sender', recipientName: 'Recipient', recipientPhone: '+2201234567',
    sourceAmountMinor: 10000, sourceCurrency: 'EUR', payoutAmountMinor: 750000, payoutCurrency: 'GMD',
    exchangeRate: 75, payoutNote: 'Long note '.repeat(120)
  }, { businessName: 'Custom Remittance Ltd', businessAddress: 'Brand Address'.repeat(80) });
  const text = pdf.toString('latin1');
  assert.match(text, /\/Count [2-9]/);
  assert.ok(text.includes('CUSTOM REMITTANCE LTD'));
  assert.ok(!text.includes('JOMMA-MT - TRANSFER RECEIPT'));
});

test('receipt includes assignment timestamp and a status reason', () => {
  const pdf = buildReceiptPdf({
    reference: 'TRF-CANCELLED', status: 'CANCELLED', createdAt: new Date(),
    approvedAt: new Date('2026-12-19T10:05:00Z'), assignedAt: new Date('2026-12-19T10:10:00Z'),
    senderName: 'Sender', recipientName: 'Recipient', recipientPhone: '+2201234567',
    sourceAmountMinor: 10000, sourceCurrency: 'EUR', payoutAmountMinor: 750000, payoutCurrency: 'GMD',
    exchangeRate: 75, cancelledReason: 'Customer requested cancellation'
  }, { businessName: 'Jomma-MT' });
  const text = pdf.toString('latin1');
  assert.ok(text.includes('Assigned at'));
  assert.ok(text.includes('2026-12-19T10:10:00.000Z'));
  assert.ok(text.includes('Status reason'));
  assert.ok(text.includes('Customer requested cancellation'));
});

test('creates a Spanish receipt with accented text and translated payout labels', () => {
  const pdf = buildReceiptPdf({
    reference: 'TRF-ES12345', status: 'PAID', createdAt: new Date('2026-12-19T10:00:00Z'),
    senderName: 'José Núñez', recipientName: 'María López', recipientPhone: '+2201234567',
    sourceAmountMinor: 10000, sourceCurrency: 'EUR', payoutAmountMinor: 750000, payoutCurrency: 'GMD',
    exchangeRate: 75, recipientConfirmed: true, paidAt: new Date('2026-12-19T11:00:00Z')
  }, { businessName: 'Jomma-MT', businessPhone: '+2201234567' }, { language: 'es' });
  const text = pdf.toString('latin1');

  assert.ok(text.includes('RECIBO DE TRANSFERENCIA'));
  assert.ok(text.includes('Teléfono del remitente'));
  assert.ok(text.includes('José Núñez'));
  assert.ok(text.includes('IMPORTE DEL DESEMBOLSO'));
  assert.ok(text.includes('Sí'));
  assert.ok(text.includes('Este recibo es solo un documento de referencia.'));
});

test('preserves unsupported receipt characters as visible Unicode code points', () => {
  const pdf = buildReceiptPdf({
    reference: 'TRF-UNICODE', status: 'APPROVED', createdAt: new Date('2026-12-19T10:00:00Z'),
    senderName: 'Fatuŋ', recipientName: 'Recipient Example', recipientPhone: '+2201234567',
    sourceAmountMinor: 10000, sourceCurrency: 'EUR', payoutAmountMinor: 750000, payoutCurrency: 'GMD',
    exchangeRate: 75, approvedAt: new Date('2026-12-19T10:05:00Z')
  });
  const text = pdf.toString('latin1');

  assert.ok(text.includes('Fatu[U+014B]'));
  assert.ok(!text.includes('Fatuŋ'));
});
