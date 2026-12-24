'use strict';

function pdfText(value) {
  return String(value ?? '-').replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildWalletStatementPdf({ accountName = 'Wallet account', currency, openingBalance, closingBalance, totals, events }) {
  const commands = [];
  const text = (value, x, y, size = 9, bold = false) => {
    commands.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf 0.10 0.18 0.30 rg 1 0 0 1 ${x} ${y} Tm (${pdfText(value)}) Tj ET`);
  };
  const rule = y => commands.push(`0.78 0.83 0.89 RG 0.7 w 42 ${y} m 553 ${y} l S`);

  text('JT Transfer', 42, 795, 20, true);
  text('Wallet statement', 42, 770, 13, true);
  text(accountName, 42, 750, 10);
  text(`${currency}  |  Opening ${openingBalance}  |  Closing ${closingBalance}`, 42, 735, 9);
  rule(716);
  text('Date', 42, 700, 8, true);
  text('Activity', 120, 700, 8, true);
  text('Amount', 425, 700, 8, true);
  text('Balance', 505, 700, 8, true);
  rule(688);

  let y = 674;
  for (const event of events.slice(0, 55)) {
    if (y < 70) break;
    text(new Date(event.createdAt).toISOString().slice(0, 10), 42, y, 7);
    text(String(event.activity).slice(0, 48), 120, y, 7);
    text(String(event.amount), 425, y, 7);
    text(String(event.runningBalance), 505, y, 7);
    y -= 15;
  }
  rule(55);
  text(`Funding ${totals.fundingMinor || '0.00'}  |  Adjustments ${totals.adjustmentNetMinor || '0.00'}  |  Payouts ${totals.paidOutMinor || '0.00'}`, 42, 40, 8);

  const objects = [];
  objects[1] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1');
  objects[2] = Buffer.from('<< /Type /Pages /Kids [5 0 R] /Count 1 >>', 'latin1');
  objects[3] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1');
  objects[4] = Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1');
  const stream = Buffer.from(commands.join('\n'), 'latin1');
  objects[5] = Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 6 0 R >>', 'latin1');
  objects[6] = Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`, 'latin1'), stream, Buffer.from('\nendstream', 'latin1')]);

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

module.exports = { buildWalletStatementPdf };
