'use strict';

const { fromMinorUnits } = require('./money');

function printablePdfText(value) {
  return String(value ?? '-')
    .normalize('NFC')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/gu, character => {
      if (/\s/u.test(character)) return ' ';
      return `[U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`;
    });
}

function toPdfText(value) {
  return printablePdfText(value)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(value, maxLength = 88) {
  const words = printablePdfText(value).replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let line = '';

  for (const word of words) {
    if (!word) continue;
    if (word.length > maxLength) {
      if (line) lines.push(line);
      line = '';
      for (let offset = 0; offset < word.length; offset += maxLength) {
        const chunk = word.slice(offset, offset + maxLength);
        if (chunk.length === maxLength) lines.push(chunk);
        else line = chunk;
      }
      continue;
    }

    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length > maxLength) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }

  if (line) lines.push(line);
  return lines.length ? lines : ['-'];
}

function buildReceiptPdf(transfer, config = {}, { language = 'en' } = {}) {
  const isSpanish = language === 'es';
  const translateReceipt = value => {
    if (!isSpanish) return value;
    return ({
      'Reference': 'Referencia',
      'Current status': 'Estado actual',
      'Created at': 'Fecha de creación',
      'Approved at': 'Fecha de aprobación',
      'Assigned at': 'Fecha de asignación',
      'Paid at': 'Fecha de pago',
      'Sender': 'Remitente',
      'Sender phone': 'Teléfono del remitente',
      'Sender-side agent': 'Agente del remitente',
      'Recipient': 'Destinatario',
      'Recipient phone': 'Teléfono del destinatario',
      'Recipient-side agent': 'Agente del destinatario',
      'Amount sent': 'Importe enviado',
      'Payout amount': 'Importe del desembolso',
      'Exchange rate': 'Tipo de cambio',
      'Rate source': 'Origen del tipo',
      'Pricing override reason': 'Motivo del cambio de precio',
      'Recipient details checked': 'Datos del destinatario verificados',
      'Payout note': 'Nota del desembolso',
      'Status reason': 'Motivo del estado',
      'TRANSFER RECEIPT': 'RECIBO DE TRANSFERENCIA',
      'Business phone': 'Teléfono del negocio',
      'Business address': 'Dirección del negocio',
      'Not provided': 'No indicado',
      'Pending approval': 'Pendiente de aprobación',
      'Not assigned': 'Sin asignar',
      'Not yet paid': 'Aún no pagado',
      'Not recorded': 'No registrado',
      'Not applicable': 'No aplicable',
      'Yes': 'Sí',
      'Not confirmed': 'No confirmado',
      'Keep this receipt and quote the reference when making an enquiry.': 'Conserva este recibo y cita la referencia si realizas una consulta.',
      'This receipt is a reference document only. It is not proof of payout and does not authorize collection. The recipient-side agent must verify the live approved transfer and its unpaid status before recording payout.': 'Este recibo es solo un documento de referencia. No prueba el desembolso ni autoriza el cobro. El agente del destinatario debe verificar la transferencia aprobada activa y que siga sin pagarse antes de registrar el desembolso.',
      'PENDING_APPROVAL': 'Pendiente de aprobación',
      'APPROVED': 'Aprobada',
      'ASSIGNED': 'Asignada',
      'PROCESSING': 'En proceso',
      'ON_HOLD': 'En retención',
      'PAID': 'Pagada',
      'REJECTED': 'Rechazada',
      'CANCELLED': 'Cancelada',
      'MANUAL': 'Manual',
      'SYSTEM': 'Sistema'
    })[value] || value;
  };
  const fields = [
    ['Reference', transfer.reference],
    ['Current status', translateReceipt(transfer.status)],
    ['Created at', transfer.createdAt ? new Date(transfer.createdAt).toISOString() : '-'],
    ['Approved at', transfer.approvedAt ? new Date(transfer.approvedAt).toISOString() : translateReceipt('Pending approval')],
    ['Assigned at', transfer.assignedAt ? new Date(transfer.assignedAt).toISOString() : translateReceipt('Not assigned')],
    ['Paid at', transfer.paidAt ? new Date(transfer.paidAt).toISOString() : translateReceipt('Not yet paid')],
    ['Sender', transfer.senderName],
    ['Sender phone', transfer.senderPhone || translateReceipt('Not recorded')],
    ['Sender-side agent', transfer.sourceAgent?.name || translateReceipt('Not recorded')],
    ['Recipient', transfer.recipientName],
    ['Recipient phone', transfer.recipientPhone],
    ['Recipient-side agent', transfer.assignedAgent?.name || translateReceipt('Not assigned')],
    ['Amount sent', `${fromMinorUnits(transfer.sourceAmountMinor, transfer.sourceCurrency)} ${transfer.sourceCurrency}`],
    ['Payout amount', `${fromMinorUnits(transfer.payoutAmountMinor, transfer.payoutCurrency)} ${transfer.payoutCurrency}`],
    ['Exchange rate', String(transfer.exchangeRate)],
    ['Rate source', translateReceipt(transfer.rateSource || 'Not recorded')],
    ['Pricing override reason', transfer.pricingOverrideReason || translateReceipt('Not applicable')],
    ['Recipient details checked', translateReceipt(transfer.recipientConfirmed ? 'Yes' : 'Not confirmed')],
    ['Payout note', transfer.payoutNote || translateReceipt('Not recorded')]
  ];
  if (transfer.status === 'REJECTED' && transfer.rejectedReason) {
    fields.push(['Status reason', transfer.rejectedReason]);
  }
  if (transfer.status === 'CANCELLED' && transfer.cancelledReason) {
    fields.push(['Status reason', transfer.cancelledReason]);
  }
  if (transfer.status === 'ON_HOLD' && transfer.holdReason) {
    fields.push(['Status reason', transfer.holdReason]);
  }

  const pages = [];
  let commands = [];
  let y = 790;

  const addLine = (text, fontSize = 10, indent = 0) => {
    if (y < 92) {
      pages.push(commands.join('\n'));
      commands = [];
      y = 790;
      commands.push(`BT /F1 16 Tf 50 810 Td (${toPdfText(String(config.businessName || 'JOMMA-MT').toUpperCase())} - ${toPdfText(translateReceipt('TRANSFER RECEIPT'))}) Tj ET`);
      commands.push(`BT /F1 8 Tf 50 794 Td (${toPdfText(translateReceipt('Reference'))}: ${toPdfText(transfer.reference)}) Tj ET`);
      y = 772;
    }
    commands.push(`BT /F1 ${fontSize} Tf ${50 + indent} ${y} Td (${toPdfText(text)}) Tj ET`);
    y -= fontSize >= 16 ? 26 : 15;
  };

  for (const line of wrapText(String(config.businessName || 'JOMMA-MT').toUpperCase(), 72)) addLine(line, 16);
  addLine(translateReceipt('TRANSFER RECEIPT'), 13);
  addLine(`${translateReceipt('Business phone')}: ${config.businessPhone || translateReceipt('Not provided')}`, 9);
  for (const line of wrapText(`${translateReceipt('Business address')}: ${config.businessAddress || translateReceipt('Not provided')}`, 88)) addLine(line, 9);
  y -= 5;

  for (const [label, value] of fields) {
    const wrapped = wrapText(`${translateReceipt(label)}: ${value}`, 88);
    for (const line of wrapped) addLine(line, 9, 4);
  }

  y -= 8;
  addLine(translateReceipt('Keep this receipt and quote the reference when making an enquiry.'), 9);
  for (const line of wrapText(translateReceipt('This receipt is a reference document only. It is not proof of payout and does not authorize collection. The recipient-side agent must verify the live approved transfer and its unpaid status before recording payout.'), 88)) {
    addLine(line, 8);
  }
  pages.push(commands.join('\n'));

  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const pageObjectIds = pages.map((_, index) => 4 + index * 2);
  objects[2] = `<< /Type /Pages /Kids [${pageObjectIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

  pages.forEach((stream, index) => {
    const pageId = 4 + index * 2;
    const contentId = pageId + 1;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

module.exports = { buildReceiptPdf };
