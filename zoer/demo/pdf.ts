/**
 * A minimal one-font PDF writer for the demo's fictional documents, so the document viewer has real PDF bytes to
 * show. Text is ASCII (other characters become "?"), wrapped at 90 characters, 52 lines per page.
 */
export function textPdf(text: string): Uint8Array {
  const escape = (line: string) => line.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
  const lines = text.split('\n').flatMap(line => {
    const out: string[] = [];
    let rest = line;
    while (rest.length > 90) { const cut = rest.lastIndexOf(' ', 90) > 40 ? rest.lastIndexOf(' ', 90) : 90; out.push(rest.slice(0, cut)); rest = rest.slice(cut).trimStart(); }
    out.push(rest);
    return out;
  });
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += 52) pages.push(lines.slice(i, i + 52));
  if (!pages.length) pages.push(['']);
  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };
  const catalog = add(''), pagesId = add(''), font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids: number[] = [];
  for (const page of pages) {
    const stream = `BT /F1 10 Tf 13 TL 56 790 Td ${page.map(line => `(${escape(line)}) Tj T*`).join(' ')} ET`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(id => `${id} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
