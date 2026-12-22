'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fromMinorUnits } = require('./money');

const LOGO_JPEG = fs.readFileSync(path.join(__dirname, '../assets/jt-transfer-mark.jpg'));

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
      'Created by': 'Creado por',
      'Creator role': 'Rol del creador',
      'Current status': 'Estado actual',
      'Created at': 'Fecha de creación',
      'Admin approval': 'Aprobación del administrador',
      'Agent confirmed at': 'Confirmación del agente',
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
      'Transfer overview': 'Resumen de la transferencia',
      'Transfer amounts': 'Importes de la transferencia',
      'Processing details': 'Detalles del proceso',
      'Business contact': 'Contacto del negocio',
      'Business phone': 'Teléfono del negocio',
      'Business address': 'Dirección del negocio',
      'Business name': 'Nombre del negocio',
      'Not provided': 'No indicado',
      'Pending approval': 'Pendiente de aprobación',
      'Not assigned': 'Sin asignar',
      'Not yet paid': 'Aún no pagado',
      'Not recorded': 'No registrado',
      'Not applicable': 'No aplicable',
      'Yes': 'Sí',
      'Not confirmed': 'No confirmado',
      'Keep this receipt and quote the reference when making an enquiry.': 'Conserva este recibo y cita la referencia si realizas una consulta.',
      'This receipt is a reference document only. It is not proof of payout and does not authorize collection. The assigned agent must verify the live transfer and its unpaid status before recording payout.': 'Este recibo es solo un documento de referencia. No prueba el desembolso ni autoriza el cobro. El agente asignado debe verificar la transferencia activa y que siga sin pagarse antes de registrar el desembolso.',
      'Not required or not recorded': 'No requerida o no registrada',
      'Super Administrator': 'Superadministrador',
      'Administrator': 'Administrador',
      'Agent': 'Agente',
      'Customer': 'Cliente',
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
    ['Created by', transfer.createdBy?.name || transfer.createdBy?.email || translateReceipt('Not recorded')],
    ['Creator role', transfer.createdBy?.role ? translateReceipt(({SUPER_ADMIN:'Super Administrator',ADMIN:'Administrator',AGENT:'Agent',CUSTOMER:'Customer'})[transfer.createdBy.role] || transfer.createdBy.role) : translateReceipt('Not recorded')],
    ['Current status', translateReceipt(transfer.status)],
    ['Created at', transfer.createdAt ? new Date(transfer.createdAt).toISOString() : '-'],
    ['Admin approval', transfer.approvedAt ? new Date(transfer.approvedAt).toISOString() : translateReceipt('Not required or not recorded')],
    ['Assigned at', transfer.assignedAt ? new Date(transfer.assignedAt).toISOString() : translateReceipt('Not assigned')],
    ['Agent confirmed at', transfer.acceptedAt ? new Date(transfer.acceptedAt).toISOString() : translateReceipt('Not confirmed')],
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
  let commands;
  let y;

  const text = (value, x, baseline, size = 9, font = 'F1', color = '0.12 0.18 0.28') => {
    commands.push(`BT /${font} ${size} Tf ${color} rg ${x} ${baseline} Td (${toPdfText(value)}) Tj ET`);
  };
  const rectangle = (x, bottom, width, height, fill) => {
    commands.push(`${fill} rg ${x} ${bottom} ${width} ${height} re f`);
  };
  const rule = (x, baseline, width, color = '0.86 0.89 0.93') => {
    commands.push(`${color} RG 0.7 w ${x} ${baseline} m ${x + width} ${baseline} l S`);
  };
  const startPage = () => {
    commands = [];
    pages.push(commands);
    commands.push('q 48 0 0 48 42 775 cm /Logo Do Q');
    text('JT Transfer', 102, 806, 20, 'F2', '0.07 0.16 0.31');
    text('TRANSFER MANAGEMENT', 103, 790, 7, 'F2', '0.18 0.49 0.91');
    text('ISSUED BY', 376, 807, 7, 'F2', '0.42 0.49 0.58');
    wrapText(String(config.businessName || 'JT Transfer').toUpperCase(), 30)
      .slice(0, 2)
      .forEach((line, index) => text(line, 376, 792 - index * 12, 9, 'F2'));
    if (config.businessPhone) text(`${translateReceipt('Business phone')}: ${config.businessPhone}`, 376, 766, 7);
    if (config.businessAddress) {
      wrapText(`${translateReceipt('Business address')}: ${config.businessAddress}`, 34)
        .slice(0, 2)
        .forEach((line, index) => text(line, 376, 755 - index * 9, 6));
    }
    rule(42, 748, 511, '0.18 0.49 0.91');
    y = 723;
  };
  const ensureSpace = height => {
    if (y - height < 82) startPage();
  };
  const section = (title, contentHeight = 22) => {
    ensureSpace(22 + contentHeight);
    text(translateReceipt(title).toUpperCase(), 48, y, 9, 'F2', '0.12 0.35 0.66');
    rule(48, y - 5, 499);
    y -= 22;
  };
  const detail = (label, value) => {
    const lines = wrapText(String(value ?? '-'), 61);
    const rowHeight = Math.max(19, lines.length * 12 + 7);
    ensureSpace(rowHeight);
    text(translateReceipt(label), 52, y, 8, 'F2', '0.38 0.44 0.52');
    lines.forEach((line, index) => text(line, 204, y - index * 12, 9));
    y -= rowHeight;
    rule(52, y + 5, 491, '0.92 0.93 0.95');
  };
  const card = (x, top, width, title, name, phone) => {
    const nameLines = wrapText(String(name || translateReceipt('Not recorded')), 34).slice(0, 2);
    const phoneLabel = title === 'SENDER' ? 'Sender phone' : 'Recipient phone';
    const phoneLines = wrapText(`${translateReceipt(phoneLabel)}: ${phone || translateReceipt('Not recorded')}`, 37).slice(0, 2);
    const height = 68;
    rectangle(x, top - height, width, height, '0.96 0.97 0.99');
    text(translateReceipt(title === 'SENDER' ? 'Sender' : 'Recipient').toUpperCase(), x + 12, top - 16, 7, 'F2', '0.38 0.44 0.52');
    nameLines.forEach((line, index) => text(line, x + 12, top - 34 - index * 12, 10, 'F2'));
    phoneLines.forEach((line, index) => text(line, x + 12, top - 49 - index * 10, 8, 'F1', '0.34 0.40 0.48'));
  };
  const amountCard = (x, title, value, width = 160) => {
    rectangle(x, y - 50, width, 50, '0.94 0.97 1');
    text(translateReceipt(title).toUpperCase(), x + 10, y - 15, 7, 'F2', '0.38 0.44 0.52');
    text(value, x + 10, y - 36, 12, 'F2', '0.07 0.16 0.31');
  };

  startPage();
  text(translateReceipt('TRANSFER RECEIPT'), 48, y, 17, 'F2', '0.07 0.16 0.31');
  text(`${translateReceipt('Reference')}: ${transfer.reference}`, 48, y - 18, 9, 'F2', '0.38 0.44 0.52');
  y -= 40;
  section('Transfer overview');
  detail('Current status', translateReceipt(transfer.status));
  detail('Created at', transfer.createdAt ? new Date(transfer.createdAt).toISOString() : '-');
  y -= 5;

  section('Sender', 84);
  card(48, y, 242, 'SENDER', transfer.senderName, transfer.senderPhone || translateReceipt('Not recorded'));
  card(305, y, 242, 'RECIPIENT', transfer.recipientName, transfer.recipientPhone);
  y -= 84;

  section('Transfer amounts', 66);
  amountCard(48, 'Amount sent', `${fromMinorUnits(transfer.sourceAmountMinor, transfer.sourceCurrency)} ${transfer.sourceCurrency}`);
  amountCard(218, 'Exchange rate', String(transfer.exchangeRate));
  amountCard(388, 'Payout amount', `${fromMinorUnits(transfer.payoutAmountMinor, transfer.payoutCurrency)} ${transfer.payoutCurrency}`);
  y -= 66;

  section('Processing details');
  for (const [label, value] of fields) {
    if (label === 'Reference' || label === 'Current status' || label === 'Created at') continue;
    if (label === 'Sender' || label === 'Sender phone' || label === 'Recipient' || label === 'Recipient phone' ||
      label === 'Amount sent' || label === 'Payout amount' || label === 'Exchange rate') continue;
    detail(label, value);
  }
  if (config.businessName || config.businessPhone || config.businessAddress) {
    section('Business contact');
    if (config.businessName) detail('Business name', config.businessName);
    if (config.businessPhone) detail('Business phone', config.businessPhone);
    if (config.businessAddress) detail('Business address', config.businessAddress);
  }

  const notice = translateReceipt('This receipt is a reference document only. It is not proof of payout and does not authorize collection. The assigned agent must verify the live transfer and its unpaid status before recording payout.');
  const noticeLines = wrapText(notice, 96);
  const noticeHeight = 29 + noticeLines.length * 10;
  ensureSpace(noticeHeight + 8);
  y -= 5;
  rectangle(48, y - noticeHeight, 499, noticeHeight, '0.94 0.97 1');
  text(translateReceipt('Keep this receipt and quote the reference when making an enquiry.'), 59, y - 17, 8, 'F2', '0.12 0.35 0.66');
  for (const [index, line] of noticeLines.entries()) {
    text(line, 59, y - 31 - index * 10, 7);
  }

  pages.forEach((page, index) => {
    page.push('0.86 0.89 0.93 RG 0.7 w 42 60 m 553 60 l S');
    page.push(`BT /F1 7 Tf 0.42 0.49 0.58 rg 48 45 Td (JT Transfer - ${toPdfText(transfer.reference)}) Tj ET`);
    page.push(`BT /F1 7 Tf 0.42 0.49 0.58 rg 520 45 Td (${index + 1} / ${pages.length}) Tj ET`);
  });

  const objects = [];
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  const pageObjectIds = pages.map((_, index) => 6 + index * 2);
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${pageObjectIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`, 'latin1');
  objects[3] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1');
  objects[4] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1');
  objects[5] = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width 240 /Height 240 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${LOGO_JPEG.length} >>\nstream\n`, 'latin1'),
    LOGO_JPEG,
    Buffer.from('\nendstream', 'latin1')
  ]);
  pages.forEach((page, index) => {
    const pageId = 6 + index * 2;
    const contentId = pageId + 1;
    const stream = Buffer.from(page.join('\n'), 'latin1');
    objects[pageId] = Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Logo 5 0 R >> >> /Contents ${contentId} 0 R >>`, 'latin1');
    objects[contentId] = Buffer.concat([
      Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, 'latin1'),
      stream,
      Buffer.from('\nendstream', 'latin1')
    ]);
  });

  let pdf = Buffer.from('%PDF-1.4\n', 'latin1');
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = pdf.length;
    pdf = Buffer.concat([pdf, Buffer.from(`${id} 0 obj\n`, 'latin1'), objects[id], Buffer.from('\nendobj\n', 'latin1')]);
  }

  const xrefOffset = pdf.length;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.concat([pdf, Buffer.from(xref, 'latin1')]);
}

module.exports = { buildReceiptPdf };
