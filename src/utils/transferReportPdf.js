'use strict';

const { fromMinorUnits } = require('./money');

const PAGE_WIDTH = 842;
const PAGE_HEIGHT = 595;
const MARGIN = 32;
const ROW_HEIGHT = 34;
const COLUMNS = [
  { key: 'reference', label: 'REFERENCE', width: 93, maxLength: 15 },
  { key: 'status', label: 'STATUS', width: 79, maxLength: 16 },
  { key: 'createdAt', label: 'CREATED', width: 89, maxLength: 12 },
  { key: 'sender', label: 'SENDER / PHONE', width: 148, maxLength: 26 },
  { key: 'recipient', label: 'RECIPIENT / PHONE', width: 148, maxLength: 26 },
  { key: 'sentAmount', label: 'SENT', width: 104, maxLength: 18 },
  { key: 'payoutAmount', label: 'PAYOUT', width: 104, maxLength: 18 }
];
const SPANISH_LABELS = {
  reference: 'REFERENCIA',
  status: 'ESTADO',
  createdAt: 'CREADO',
  sender: 'REMITENTE / TEL.',
  recipient: 'DESTINATARIO / TEL.',
  sentAmount: 'ENVIADO',
  payoutAmount: 'DESEMBOLSO',
  title: 'REGISTROS DE TRANSACCIONES',
  generated: 'Generado el',
  matchingRecords: 'registros coincidentes',
  summary: 'RESUMEN DE EXPORTACIÓN',
  recordCount: 'Número de registros',
  totalSent: 'Total enviado',
  totalPayout: 'Total desembolsado',
  privateReport: 'Informe privado de transacciones',
  statuses: {
    PENDING_APPROVAL: 'Pendiente de aprobación',
    APPROVED: 'Aprobado',
    ASSIGNED: 'Asignado',
    PROCESSING: 'En proceso',
    ON_HOLD: 'En espera',
    PAID: 'Pagado',
    REJECTED: 'Rechazado',
    CANCELLED: 'Cancelado'
  }
};

function printable(value) {
  return String(value ?? '-')
    .normalize('NFC')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/gu, character =>
      /\s/u.test(character) ? ' ' : `[U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfText(value) {
  return printable(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapCell(value, maxLength, maxLines = 2) {
  const words = printable(value).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';

  for (const word of words) {
    let remaining = word;
    while (remaining.length > maxLength) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(remaining.slice(0, maxLength));
      remaining = remaining.slice(maxLength);
    }
    if (!remaining) continue;
    const candidate = line ? `${line} ${remaining}` : remaining;
    if (candidate.length > maxLength) {
      lines.push(line);
      line = remaining;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  if (!lines.length) lines.push('-');
  if (lines.length > maxLines) {
    lines.length = maxLines;
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = `${last.slice(0, Math.max(0, maxLength - 3))}...`;
  }
  return lines;
}

function dateLabel(value) {
  if (!value) return '-';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '-' : parsed.toISOString().slice(0, 10);
}

function amountLabel(minor, currency) {
  return `${fromMinorUnits(minor, currency)} ${currency}`;
}

function formatMinorUnits(amount) {
  return `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;
}

function buildTransferReportPdf(records, { businessName = 'JT Transfer', generatedAt = new Date(), language = 'en' } = {}) {
  if (!Array.isArray(records)) throw new TypeError('Transfer report records must be an array.');
  const isSpanish = language === 'es';
  const labels = isSpanish ? SPANISH_LABELS : {
    title: 'TRANSACTION RECORDS',
    generated: 'Generated',
    matchingRecords: 'matching records',
    summary: 'EXPORT SUMMARY',
    recordCount: 'Record count',
    totalSent: 'Total sent',
    totalPayout: 'Total payout',
    privateReport: 'Private transaction report',
    statuses: {}
  };
  const columnLabel = column => isSpanish ? (SPANISH_LABELS[column.key] || column.label) : column.label;

  const pages = [];
  let commands;
  let y;

  const text = (value, x, baseline, size = 7, font = 'F1', color = '0.14 0.20 0.30') => {
    commands.push(`BT /${font} ${size} Tf ${color} rg ${x} ${baseline} Td (${escapePdfText(value)}) Tj ET`);
  };
  const rectangle = (x, bottom, width, height, fill) => {
    commands.push(`${fill} rg ${x} ${bottom} ${width} ${height} re f`);
  };
  const rule = (x, baseline, width, color = '0.87 0.90 0.94') => {
    commands.push(`${color} RG 0.6 w ${x} ${baseline} m ${x + width} ${baseline} l S`);
  };
  const tableHeader = () => {
    const totalWidth = COLUMNS.reduce((total, column) => total + column.width, 0);
    rectangle(MARGIN, y - 22, totalWidth, 22, '0.91 0.95 0.99');
    let x = MARGIN;
    for (const column of COLUMNS) {
      text(columnLabel(column), x + 5, y - 14, 6.5, 'F2', '0.16 0.35 0.60');
      x += column.width;
    }
    rule(MARGIN, y - 22, totalWidth, '0.72 0.81 0.91');
    y -= 22;
  };
  const startPage = () => {
    commands = [];
    pages.push(commands);
    text(String(businessName || 'JT Transfer').toUpperCase(), MARGIN, 566, 9, 'F2', '0.18 0.49 0.91');
    text(labels.title, MARGIN, 544, 17, 'F2', '0.07 0.16 0.31');
    text(`${records.length} ${labels.matchingRecords}`, MARGIN, 527, 8, 'F1', '0.38 0.44 0.52');
    text(`${labels.generated} ${dateLabel(generatedAt)}`, 680, 566, 7, 'F1', '0.38 0.44 0.52');
    rule(MARGIN, 514, PAGE_WIDTH - MARGIN * 2, '0.18 0.49 0.91');
    y = 500;
    tableHeader();
  };
  const nextPageIfNeeded = () => {
    if (y - ROW_HEIGHT < 58) startPage();
  };

  startPage();
  const sentTotals = new Map();
  const payoutTotals = new Map();

  for (const [index, record] of records.entries()) {
    nextPageIfNeeded();
    const values = {
      reference: record.reference,
      status: labels.statuses[record.status] || String(record.status || '-').replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, character => character.toUpperCase()),
      createdAt: dateLabel(record.createdAt),
      sender: record.senderPhone ? `${record.senderName || '-'} (${record.senderPhone})` : record.senderName,
      recipient: record.recipientPhone ? `${record.recipientName || '-'} (${record.recipientPhone})` : record.recipientName,
      sentAmount: amountLabel(record.sourceAmountMinor, record.sourceCurrency),
      payoutAmount: amountLabel(record.payoutAmountMinor, record.payoutCurrency)
    };
    if (index % 2 === 0) {
      rectangle(MARGIN, y - ROW_HEIGHT, COLUMNS.reduce((total, column) => total + column.width, 0), ROW_HEIGHT, '0.98 0.99 1');
    }
    let x = MARGIN;
    for (const column of COLUMNS) {
      wrapCell(values[column.key], column.maxLength).forEach((line, lineIndex) => {
        text(line, x + 5, y - 12 - lineIndex * 10, 7);
      });
      x += column.width;
    }
    y -= ROW_HEIGHT;
    rule(MARGIN, y, COLUMNS.reduce((total, column) => total + column.width, 0));

    sentTotals.set(record.sourceCurrency, (sentTotals.get(record.sourceCurrency) || 0n) + BigInt(record.sourceAmountMinor));
    payoutTotals.set(record.payoutCurrency, (payoutTotals.get(record.payoutCurrency) || 0n) + BigInt(record.payoutAmountMinor));
  }

  const summaryLines = [];
  for (const currency of ['EUR', 'GBP', 'GMD']) {
    if (sentTotals.has(currency)) summaryLines.push(`${labels.totalSent} (${currency}): ${formatMinorUnits(sentTotals.get(currency))} ${currency}`);
  }
  for (const currency of ['EUR', 'GBP', 'GMD']) {
    if (payoutTotals.has(currency)) summaryLines.push(`${labels.totalPayout} (${currency}): ${formatMinorUnits(payoutTotals.get(currency))} ${currency}`);
  }
  if (y - (35 + summaryLines.length * 12) < 58) startPage();
  y -= 14;
  text(labels.summary, MARGIN, y, 8, 'F2', '0.12 0.35 0.66');
  y -= 14;
  text(`${labels.recordCount}: ${records.length}`, MARGIN, y, 7, 'F2');
  for (const summaryLine of summaryLines) {
    y -= 12;
    text(summaryLine, MARGIN, y, 7);
  }

  pages.forEach((page, index) => {
    page.push(`0.87 0.90 0.94 RG 0.6 w ${MARGIN} 42 m ${PAGE_WIDTH - MARGIN} 42 l S`);
    page.push(`BT /F1 7 Tf 0.42 0.49 0.58 rg ${MARGIN} 28 Td (${escapePdfText(labels.privateReport)}) Tj ET`);
    page.push(`BT /F1 7 Tf 0.42 0.49 0.58 rg 753 28 Td (${index + 1} / ${pages.length}) Tj ET`);
  });

  const objects = [];
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  const pageObjectIds = pages.map((_, index) => 5 + index * 2);
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${pageObjectIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`, 'latin1');
  objects[3] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1');
  objects[4] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1');
  pages.forEach((page, index) => {
    const pageId = 5 + index * 2;
    const contentId = pageId + 1;
    const stream = Buffer.from(page.join('\n'), 'latin1');
    objects[pageId] = Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`, 'latin1');
    objects[contentId] = Buffer.concat([
      Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, 'latin1'),
      stream,
      Buffer.from('\nendstream', 'latin1')
    ]);
  });

  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  const offsets = [0];
  let length = chunks[0].length;
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = length;
    const objectChunks = [Buffer.from(`${id} 0 obj\n`, 'latin1'), objects[id], Buffer.from('\nendobj\n', 'latin1')];
    chunks.push(...objectChunks);
    length += objectChunks.reduce((total, chunk) => total + chunk.length, 0);
  }
  const xrefOffset = length;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

module.exports = { buildTransferReportPdf };
