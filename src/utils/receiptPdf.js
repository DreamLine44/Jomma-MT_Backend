'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fromMinorUnits } = require('./money');

const LOGO_JPEG = fs.readFileSync(path.join(__dirname, '../assets/jt-transfer-mark.jpg'));

function pdfText(value) {
  return String(value ?? '-')
    .normalize('NFC')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/gu, character =>
      /\s/u.test(character) ? ' ' : `[U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function dateText(value) {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not recorded';
  return `${date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}, ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} (GMT)`;
}

function amount(minor, currency) {
  return `${fromMinorUnits(minor, currency)} ${currency}`;
}

function buildReceiptPdf(transfer, config = {}, { language = 'en' } = {}) {
  const isSpanish = language === 'es';
  const label = (english, spanish) => isSpanish ? spanish : english;
  const commands = [];
  const text = (value, x, y, size = 9, bold = false, color = '0.10 0.18 0.30') => {
    commands.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg ${x} ${y} Td (${pdfText(value)}) Tj ET`);
  };
  const centeredText = (value, y, size = 9, bold = false, color = '0.10 0.18 0.30') => {
    const width = String(value).length * size * 0.52;
    text(value, 297.5 - width / 2, y, size, bold, color);
  };
  const rightText = (value, y, size = 9, bold = false, color = '0.10 0.18 0.30') => {
    const width = String(value).length * size * 0.52;
    text(value, 553 - width, y, size, bold, color);
  };
  const rule = (x1, y, x2, color = '0.78 0.83 0.89') => {
    commands.push(`${color} RG 0.7 w ${x1} ${y} m ${x2} ${y} l S`);
  };

  const businessName = config.businessName || 'JT Transfer';
  commands.push('q 48 0 0 48 42 756 cm /Logo Do Q');
  text(businessName, 102, 787, 20, true, '0.04 0.12 0.30');
  text(label('Send More. Get More.', 'Envía más. Obtén más.'), 102, 769, 10, false, '0.10 0.18 0.30');
  text(label('Fast • Secure • Reliable', 'Rápido • Seguro • Confiable'), 385, 785, 10, true, '0.10 0.18 0.30');
  rule(42, 744, 553, '0.18 0.49 0.91');

  centeredText(label('MONEY TRANSFER RECEIPT', 'RECIBO DE TRANSFERENCIA'), 713, 18, true, '0.04 0.12 0.30');
  const status = transfer.status === 'PAID'
    ? label('Transfer Paid', 'Transferencia pagada')
    : `${label('Transfer', 'Transferencia')} ${String(transfer.status || '').replaceAll('_', ' ')}`;
  centeredText(status, 677, 15, true, '0.04 0.12 0.30');
  centeredText(transfer.status === 'PAID'
    ? label('This transfer is recorded as paid.', 'Esta transferencia está registrada como pagada.')
    : label('This receipt shows the current transfer status.', 'Este recibo muestra el estado actual de la transferencia.'),
    658, 8);
  rule(42, 642, 553, '0.78 0.83 0.89');

  centeredText(label('Transaction Reference No:', 'Referencia de la transacción:'), 618, 8);
  centeredText(transfer.reference || '-', 592, 18, true, '0.04 0.12 0.30');
  rule(42, 570, 553, '0.78 0.83 0.89');

  text(label('Sender Details', 'Datos del remitente'), 42, 544, 11, true, '0.04 0.12 0.30');
  rule(42, 536, 260, '0.18 0.49 0.91');
  text(label('Name', 'Nombre'), 42, 514, 8, false, '0.38 0.44 0.52');
  text(transfer.senderName || '-', 110, 514, 9, true);
  text(label('Phone', 'Teléfono'), 42, 492, 8, false, '0.38 0.44 0.52');
  text(transfer.senderPhone || '-', 110, 492, 9, true);

  text(label('Recipient Details', 'Datos del destinatario'), 300, 544, 11, true, '0.04 0.12 0.30');
  rule(300, 536, 553, '0.18 0.49 0.91');
  text(label('Name', 'Nombre'), 300, 514, 8, false, '0.38 0.44 0.52');
  text(transfer.recipientName || '-', 368, 514, 9, true);
  text(label('Phone', 'Teléfono'), 300, 492, 8, false, '0.38 0.44 0.52');
  text(transfer.recipientPhone || '-', 368, 492, 9, true);
  text(label('Agent', 'Agente'), 300, 470, 8, false, '0.38 0.44 0.52');
  text(transfer.assignedAgent?.name || 'Not recorded', 368, 470, 9, true);

  text(label('Transfer Summary', 'Resumen de la transferencia'), 42, 431, 11, true, '0.04 0.12 0.30');
  rule(42, 423, 553, '0.18 0.49 0.91');
  text(label('Sending Amount', 'Importe enviado'), 42, 397, 9);
  rightText(amount(transfer.sourceAmountMinor, transfer.sourceCurrency), 397, 10, true, '0.04 0.12 0.30');
  text(label('Exchange Rate', 'Tipo de cambio'), 42, 370, 9);
  rightText(`1 ${transfer.sourceCurrency || ''} = ${transfer.exchangeRate} ${transfer.payoutCurrency || ''}`, 370, 9, true);
  text(label('Recipient Receives', 'El destinatario recibe'), 42, 323, 14, true, '0.04 0.12 0.30');
  rightText(amount(transfer.payoutAmountMinor, transfer.payoutCurrency), 323, 14, true, '0.04 0.12 0.30');
  rule(42, 300, 553, '0.18 0.49 0.91');

  text(label('Transaction Information', 'Información de la transacción'), 42, 273, 11, true, '0.04 0.12 0.30');
  rule(42, 265, 553, '0.18 0.49 0.91');
  const info = [
    [label('Created', 'Creada'), dateText(transfer.createdAt)],
    [label('Assigned', 'Asignada'), dateText(transfer.assignedAt)],
    [label('Agent confirmed', 'Confirmada por agente'), dateText(transfer.acceptedAt)],
    [label('Paid', 'Pagada'), dateText(transfer.paidAt)],
    [label('Status', 'Estado'), transfer.status],
    [label('Created by', 'Creada por'), transfer.createdBy?.name || transfer.createdBy?.email || 'Not recorded']
  ];
  let y = 238;
  for (const [name, value] of info) {
    text(name, 42, y, 8, false, '0.38 0.44 0.52');
    text(value, 215, y, 8, true);
    y -= 25;
  }

  centeredText(`${label('Thank you for using', 'Gracias por usar')} ${businessName}.`, 78, 12, true, '0.04 0.12 0.30');
  centeredText(label('This receipt is a record of the transfer and does not independently confirm that funds have been collected.', 'Este recibo es un registro de la transferencia y no confirma de forma independiente que los fondos hayan sido cobrados.'), 58, 7);

  const objects = [];
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  objects[2] = Buffer.from('<< /Type /Pages /Kids [6 0 R] /Count 1 >>', 'latin1');
  objects[3] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1');
  objects[4] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1');
  objects[5] = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width 240 /Height 240 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${LOGO_JPEG.length} >>\nstream\n`, 'latin1'),
    LOGO_JPEG,
    Buffer.from('\nendstream', 'latin1')
  ]);
  // Centered output requires PDF text matrix positions. The receipt is intentionally compact and fits one page.
  const stream = Buffer.from(commands.join('\n'), 'latin1');
  objects[6] = Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Logo 5 0 R >> >> /Contents 7 0 R >>', 'latin1');
  objects[7] = Buffer.concat([
    Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, 'latin1'),
    stream,
    Buffer.from('\nendstream', 'latin1')
  ]);

  let pdf = Buffer.from('%PDF-1.4\n', 'latin1');
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = pdf.length;
    pdf = Buffer.concat([pdf, Buffer.from(`${id} 0 obj\n`, 'latin1'), objects[id], Buffer.from('\nendobj\n', 'latin1')]);
  }
  const xrefOffset = pdf.length;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.concat([pdf, Buffer.from(xref, 'latin1')]);
}

module.exports = { buildReceiptPdf };
