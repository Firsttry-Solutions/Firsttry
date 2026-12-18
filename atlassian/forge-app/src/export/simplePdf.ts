/**
 * Minimal, dependency-free PDF writer (text only, built-in Helvetica, uncompressed streams so the text is machine-checkable).
 * Used for the human-readable evidence report. Deterministic: no timestamps or random ids are added by this module.
 */
export interface PdfLine { text: string; bold?: boolean; size?: number; gap?: number }

const PAGE_W = 595, PAGE_H = 842, MARGIN = 50;

function esc(s: string): string {
  // Standard-14 fonts use WinAnsi: keep printable ASCII, replace everything else.
  return s.replace(/[^\x20-\x7E]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrap(text: string, size: number): string[] {
  const maxChars = Math.floor((PAGE_W - 2 * MARGIN) / (size * 0.52));
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      if (word.length > maxChars) { // hard-break long tokens (hashes)
        if (line) { out.push(line); line = ''; }
        for (let i = 0; i < word.length; i += maxChars) out.push(word.slice(i, i + maxChars));
        continue;
      }
      if ((line + ' ' + word).trim().length > maxChars) { out.push(line); line = word; } else { line = (line + ' ' + word).trim(); }
    }
    out.push(line);
  }
  return out;
}

export function buildPdf(lines: PdfLine[], title: string): Buffer {
  const pages: string[] = [];
  let y = PAGE_H - MARGIN;
  let ops: string[] = [];
  const flush = () => { pages.push(ops.join('\n')); ops = []; y = PAGE_H - MARGIN; };
  for (const l of lines) {
    const size = l.size ?? 10;
    const lead = size * 1.35;
    y -= l.gap ?? 0;
    for (const w of wrap(l.text, size)) {
      if (y - lead < MARGIN) flush();
      y -= lead;
      ops.push(`BT /${l.bold ? 'F2' : 'F1'} ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${esc(w)}) Tj ET`);
    }
  }
  flush();

  // objects: 1 catalog, 2 pages, 3 F1, 4 F2, 5 info, then per page: page obj + content obj
  const objs: string[] = [];
  const pageIds: number[] = [];
  const firstPageObj = 6;
  pages.forEach((_, i) => pageIds.push(firstPageObj + i * 2));
  objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objs[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`;
  objs[4] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`;
  objs[5] = `<< /Title (${esc(title)}) /Producer (FirstTry evidence report) >>`;
  pages.forEach((content, i) => {
    const pid = firstPageObj + i * 2;
    objs[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pid + 1} 0 R >>`;
    objs[pid + 1] = `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) { offsets[id] = Buffer.byteLength(out, 'latin1'); out += `${id} 0 obj\n${objs[id]}\nendobj\n`; }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
