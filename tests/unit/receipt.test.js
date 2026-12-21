const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReceiptPdf } = require('../../src/utils/receiptPdf');

test('creates a downloadable PDF receipt with reference and non-proof notice', () => {
  const pdf = buildReceiptPdf({
    reference: 'TRF-TEST123', status: 'PAID', createdAt: new Date('2026-12-19T10:00:00Z'),
    senderName: 'Sender Example', senderPhone: '+34123456789', recipientName: 'Recipient Example', recipientPhone: '+2201234567',
    sourceAmountMinor: 10000, sourceCurrency: 'EUR', payoutAmountMinor: 750000, payoutCurrency: 'GMD', exchangeRate: 75,
    sourceAgent: { name: 'Sender Agent' }, assignedAgent: { name: 'Recipient Agent' }, recipientConfirmed: true, approvedAt: new Date('2026-12-19T10:05:00Z'), paidAt: new Date('2026-12-19T11:00:00Z')
  }, { businessName: 'Jomma-MT', businessPhone: '+2201234567', businessAddress: 'The Gambia' });
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('TRF-TEST123'));
  assert.ok(text.includes('JOMMA-MT'));
  assert.ok(text.includes('Business phone'));
  assert.ok(text.includes('+2201234567'));
  assert.ok(text.includes('Sender Agent'));
  assert.ok(text.includes('Recipient Agent'));
  assert.ok(text.includes('not proof of payout'));
  assert.ok(text.includes('Recipient details checked'));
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
  assert.ok(text.includes('Importe del desembolso'));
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
