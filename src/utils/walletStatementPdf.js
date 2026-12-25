'use strict';

function pdfText(value) {
  return String(value ?? '-').replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function fit(value, length) {
  const text = String(value ?? '-').replace(/\s+/g, ' ').trim();
  return text.length <= length ? text : `${text.slice(0, Math.max(0, length - 3))}...`;
}

function buildWalletStatementPdf({ accountName = 'Wallet account', currency, openingBalance, closingBalance, totals, events }) {
  const commandsForPage = (pageEvents, pageNumber, pageCount) => {
    const commands = [];
    const text = (value, x, y, size = 8, bold = false) => {
      commands.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf 0.10 0.18 0.30 rg 1 0 0 1 ${x} ${y} Tm (${pdfText(value)}) Tj ET`);
    };
    const rule = y => commands.push(`0.78 0.83 0.89 RG 0.7 w 42 ${y} m 553 ${y} l S`);
    text('JT Transfer', 42, 795, 20, true);
    text('Wallet statement', 42, 770, 13, true);
    text(String(accountName).slice(0, 70), 42, 750, 10);
    text(`${currency} | Opening ${openingBalance} | Closing ${closingBalance}`, 42, 735, 8);
    text(`Page ${pageNumber} of ${pageCount}`, 500, 735, 8);
    rule(716);
    text('Date', 42, 700, 8, true);
    text('Reference', 92, 700, 8, true);
    text('Activity', 175, 700, 8, true);
    text('Party / counterparty', 305, 700, 8, true);
    text('Amount', 455, 700, 8, true);
    text('Balance', 505, 700, 8, true);
    rule(688);
    let y = 674;
    if (!pageEvents.length) text('No statement activities in the selected period.', 42, y, 9);
    for (const event of pageEvents) {
      text(event.createdAt ? new Date(event.createdAt).toISOString().slice(0, 10) : '-', 42, y, 7);
      text(String(event.reference || '-').slice(0, 18), 92, y, 7);
      text(fit(event.activity, 23), 175, y, 7);
      text(fit(event.party, 24), 305, y, 7);
      text(String(event.amount), 455, y, 7);
      text(String(event.runningBalance), 505, y, 7);
      text(fit(event.details, 70), 175, y - 9, 6);
      y -= 25;
    }
    rule(55);
    text(`Funding ${totals.fundingMinor || '0.00'} | Adjustments ${totals.adjustmentNetMinor || '0.00'} | Payouts ${totals.paidOutMinor || '0.00'}`, 42, 40, 8);
    return Buffer.from(commands.join('\n'), 'latin1');
  };

  const pageSize = 24;
  const chunks = events.length ? Array.from({ length: Math.ceil(events.length / pageSize) }, (_, index) => events.slice(index * pageSize, (index + 1) * pageSize)) : [[]];
  const objects = {};
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  objects[2] = Buffer.from(`<< /Type /Pages /Kids [${chunks.map((_, index) => `${5 + index * 2} 0 R`).join(' ')}] /Count ${chunks.length} >>`, 'latin1');
  objects[3] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1');
  objects[4] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1');
  chunks.forEach((chunk, index) => {
    const pageId = 5 + index * 2;
    const contentId = pageId + 1;
    objects[pageId] = Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`, 'latin1');
    const stream = commandsForPage(chunk, index + 1, chunks.length);
    objects[contentId] = Buffer.concat([
      Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, 'latin1'),
      stream,
      Buffer.from('\nendstream', 'latin1')
    ]);
  });

  let pdf = Buffer.from('%PDF-1.4\n', 'latin1');
  const offsets = { 0: 0 };
  const maxId = 4 + chunks.length * 2;
  for (let id = 1; id <= maxId; id += 1) {
    offsets[id] = pdf.length;
    pdf = Buffer.concat([pdf, Buffer.from(`${id} 0 obj\n`, 'latin1'), objects[id], Buffer.from('\nendobj\n', 'latin1')]);
  }
  const xrefOffset = pdf.length;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxId; id += 1) xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.concat([pdf, Buffer.from(xref, 'latin1')]);
}

module.exports = { buildWalletStatementPdf };
