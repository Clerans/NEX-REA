import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  chunkExtractedPages,
  extractDocxDocument,
  extractPdfDocument,
  LocalObjectStorage,
  sanitizeUploadFilename,
  validateDocumentContentAndMime,
} from "../index.js";

/** Build a valid single-page PDF in memory with real PDF object offsets. */
function buildMinimalPdf(textLines: readonly string[]): Buffer {
  const escaped = textLines
    .map((line, i) => `BT /F1 12 Tf 50 ${740 - i * 18} Td (${line.replace(/[()\\]/g, "\\$&")}) Tj ET`)
    .join("\n");

  const objects: string[] = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >> endobj\n",
    "4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    `5 0 obj << /Length ${Buffer.byteLength(escaped, "utf8")} >> stream\n${escaped}\nendstream endobj\n`,
  ];

  let out = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, "utf8"));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, "utf8");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
}

async function buildMinimalDocx(options: {
  bodyXml: string;
  title?: string;
  includeMacro?: boolean;
  includeEntity?: boolean;
}): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`,
  );
  const doctype = options.includeEntity ? `<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>\n` : "";
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?>${doctype}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${options.bodyXml}</w:body></w:document>`,
  );
  zip.file(
    "docProps/core.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>${options.title ?? "Phase 4 Architecture"}</dc:title>
      <dc:creator>NEXVISION Architect</dc:creator>
    </cp:coreProperties>`,
  );
  if (options.includeMacro) {
    zip.file("word/vbaProject.bin", Buffer.from("FAKE_VBA_MACRO"));
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("@nexvision/knowledge Document Intelligence & Security", () => {
  it("sanitizes traversal filenames and rejects spoofed PDF/executable magic headers", () => {
    expect(sanitizeUploadFilename("../../etc/passwd")).toBe("passwd");

    expect(() =>
      validateDocumentContentAndMime({
        originalFilename: "malware.pdf",
        declaredMimeType: "application/pdf",
        buffer: Buffer.from("MZ\x90\x00not a pdf"),
      }),
    ).toThrow();

    expect(() =>
      validateDocumentContentAndMime({
        originalFilename: "spoof.pdf",
        declaredMimeType: "application/pdf",
        buffer: Buffer.from("plain text pretending to be pdf"),
      }),
    ).toThrow(/magic signature/i);

    const okPdf = validateDocumentContentAndMime({
      originalFilename: "spec.pdf",
      declaredMimeType: "application/pdf",
      buffer: buildMinimalPdf(["NEXVISION AI Phase 4 PDF extraction test content."]),
    });
    expect(okPdf.format).toBe("PDF");
  });

  it("extracts page-aware PDF text and rejects scanned/empty PDFs honestly", async () => {
    const validPdf = buildMinimalPdf([
      "NEXVISION AI Technical Architecture",
      "Hybrid vector search preserves page numbers and document citations.",
    ]);
    const extracted = await extractPdfDocument(validPdf);
    expect(extracted.metadata.format).toBe("PDF");
    expect(extracted.metadata.pageCount).toBe(1);
    expect(extracted.pages[0]?.pageNumber).toBe(1);
    expect(extracted.text).toContain("Hybrid vector search");

    const chunks = chunkExtractedPages(extracted.pages);
    expect(chunks[0]?.pageNumber).toBe(1);

    const scannedPdf = buildMinimalPdf([""]);
    await expect(extractPdfDocument(scannedPdf)).rejects.toThrow(/Optical Character Recognition \(OCR\) is not enabled/i);
  });

  it("extracts DOCX headings, paragraphs, tables, metadata and blocks macros & XXE", async () => {
    const docx = await buildMinimalDocx({
      title: "Knowledge Design",
      bodyXml: `
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Hybrid Retrieval</w:t></w:r></w:p>
        <w:p><w:r><w:t>NEXVISION combines PostgreSQL full-text search with pgvector HNSW.</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      `,
    });
    const res = await extractDocxDocument(docx);
    expect(res.metadata.format).toBe("DOCX");
    expect(res.metadata.title).toBe("Knowledge Design");
    expect(res.metadata.author).toBe("NEXVISION Architect");
    expect(res.metadata.hasTables).toBe(true);
    expect(res.text).toContain("pgvector HNSW");
    expect(res.text).toContain("| Metric | Target |");

    const macroDocx = await buildMinimalDocx({
      bodyXml: `<w:p><w:r><w:t>Hello</w:t></w:r></w:p>`,
      includeMacro: true,
    });
    await expect(extractDocxDocument(macroDocx)).rejects.toThrow(/macros/i);

    const xxeDocx = await buildMinimalDocx({
      bodyXml: `<w:p><w:r><w:t>Hello</w:t></w:r></w:p>`,
      includeEntity: true,
    });
    await expect(extractDocxDocument(xxeDocx)).rejects.toThrow(/DTD\/ENTITY/i);
  });

  it("enforces path traversal protection on LocalObjectStorage", async () => {
    const storage = new LocalObjectStorage();
    await expect(storage.putObject({ key: "../escape.txt", body: Buffer.from("x") })).rejects.toThrow();
  });
});
