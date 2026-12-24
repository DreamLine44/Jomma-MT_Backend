const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTransferReportPdf } = require('../../src/utils/transferReportPdf');

function makeRecord(index) {
  return {
    reference: `TRF-REPORT-${index}`,
    status: index % 2 ? 'PAID' : 'PROCESSING',
    createdAt: new Date('2026-01-15T12:00:00.000Z'),
    senderName: `Sender ${index}`,
    senderPhone: `+3412345${String(index).padStart(4, '0')}`,
    recipientName: `Recipient ${index}`,
    recipientPhone: `+220765${String(index).padStart(4, '0')}`,
    sourceAmountMinor: 1234,
    sourceCurrency: 'EUR',
    payoutAmountMinor: 5678,
    payoutCurrency: 'GMD'
  };
}

function assertPdfXrefIsValid(pdf) {
  const text = pdf.toString('latin1');
  const startXref = Number(text.match(/startxref\n(\d+)\n%%EOF$/)?.[1]);
  assert.equal(text.slice(startXref, startXref + 5), 'xref\n');
  const xrefLines = text.slice(startXref).split('\n');
  const objectCount = Number(xrefLines[1].split(' ')[1]);
  for (let objectId = 1; objectId < objectCount; objectId += 1) {
    const offset = Number(xrefLines[2 + objectId].slice(0, 10));
    assert.ok(text.startsWith(`${objectId} 0 obj\n`, offset));
  }
}

test('creates a valid PDF report with readable matching transaction details', () => {
  const pdf = buildTransferReportPdf([makeRecord(1)], {
    businessName: 'Jomma-MT',
    generatedAt: new Date('2026-12-24T00:00:00.000Z')
  });
  const text = pdf.toString('latin1');

  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('TRANSACTION RECORDS'));
  assert.ok(text.includes('TRF-REPORT-1'));
  assert.ok(text.includes('+34123450001'));
  assert.ok(text.includes('+2207650001'));
  assert.ok(text.includes('12.34 EUR'));
  assert.ok(text.includes('56.78 GMD'));
  assert.ok(text.includes('Record count: 1'));
  assertPdfXrefIsValid(pdf);
});

test('paginates larger reports without dropping records', () => {
  const pdf = buildTransferReportPdf(Array.from({ length: 30 }, (_, index) => makeRecord(index + 1)));
  const text = pdf.toString('latin1');

  assert.match(text, /\/Count 3/);
  assert.ok(text.includes('TRF-REPORT-1'));
  assert.ok(text.includes('TRF-REPORT-30'));
  assertPdfXrefIsValid(pdf);
});

test('localizes a Spanish-language report', () => {
  const pdf = buildTransferReportPdf([makeRecord(1)], { language: 'es' });
  const text = pdf.toString('latin1');

  assert.ok(text.includes('REGISTROS DE TRANSACCIONES'));
  assert.ok(text.includes('REFERENCIA'));
  assert.ok(text.includes('REMITENTE / TEL.'));
  assert.ok(text.includes('Pagado'));
  assert.ok(text.includes('Número de registros'));
  assert.ok(text.includes('Informe privado de transacciones'));
});
