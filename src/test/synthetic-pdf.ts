/** Newly fabricated, complete one-page PDF; no clinical or device data. */
export function syntheticPdf(
  label: string | string[] = "SYNTHETIC EXPORT TEST ONLY",
): Uint8Array<ArrayBuffer> {
  const escape = (line: string) => line.replace(/[\\()]/g, "\\$&");
  const stream = Array.isArray(label)
    ? `BT /F1 12 Tf 40 740 Td ${label.map((line, i) => `${i ? "0 -16 Td " : ""}(${escape(line)}) Tj`).join(" ")} ET\n`
    : `BT /F1 12 Tf 40 700 Td (${escape(label)}) Tj ET\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let text = "%PDF-1.4\n",
    xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, i) => {
    xref += `${String(text.length).padStart(10, "0")} 00000 n \n`;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const offset = text.length;
  return new TextEncoder().encode(
    text +
      xref +
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
  );
}

export function syntheticXrefStreamPdf(): Uint8Array<ArrayBuffer> {
  const text = new TextDecoder().decode(syntheticPdf()).replace("%PDF-1.4", "%PDF-1.5");
  const prefix = text.slice(0, text.indexOf("xref\n"));
  const offsets = [
    0,
    ...Array.from({ length: 5 }, (_, i) => prefix.indexOf(`${i + 1} 0 obj\n`)),
    prefix.length,
  ];
  const entries = new Uint8Array(49),
    view = new DataView(entries.buffer);
  offsets.forEach((offset, i) => {
    entries[i * 7] = i ? 1 : 0;
    view.setUint32(i * 7 + 1, offset);
    view.setUint16(i * 7 + 5, i ? 0 : 65535);
  });
  const encoder = new TextEncoder(),
    head = encoder.encode(
      prefix + "6 0 obj\n<< /Type /XRef /Size 7 /Root 1 0 R /W [1 4 2] /Length 49 >>\nstream\n",
    ),
    tail = encoder.encode(`\nendstream\nendobj\nstartxref\n${prefix.length}\n%%EOF\n`);
  const bytes = new Uint8Array(head.length + entries.length + tail.length);
  bytes.set(head);
  bytes.set(entries, head.length);
  bytes.set(tail, head.length + entries.length);
  return bytes;
}

/** Fabricated pages with text placed by hand, for layouts a plain list of lines cannot show. */
export function placedPdf(
  pages: { x: number; y: number; text: string }[][],
): Uint8Array<ArrayBuffer> {
  const escape = (line: string) => line.replace(/[\\()]/g, "\\$&");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((items, i) => {
      const stream = items
        .map(({ x, y, text }) => `BT /F1 10 Tf ${x} ${y} Td (${escape(text)}) Tj ET\n`)
        .join("");
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
        `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
      ];
    }),
  ];
  let text = "%PDF-1.4\n",
    xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, i) => {
    xref += `${String(text.length).padStart(10, "0")} 00000 n \n`;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const offset = text.length;
  return new TextEncoder().encode(
    `${text}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
  );
}
