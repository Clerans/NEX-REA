import { KnowledgeError } from "../errors.js";
import type { DocumentChunkInput, DocumentFormat, ExtractedDocumentResult, ExtractedPageContent } from "../types.js";
import { extractDocxDocument } from "./docxExtractor.js";
import { extractPdfDocument } from "./pdfExtractor.js";

const CHUNK_SIZE_CHARS = 1100;
const CHUNK_OVERLAP_CHARS = 150;

export function extractTextOrMarkdownDocument(
  buffer: Buffer,
  format: "TXT" | "MARKDOWN",
): ExtractedDocumentResult {
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/\r\n/g, "\n").trim();
  if (!decoded) {
    throw new KnowledgeError("VALIDATION_ERROR", "Uploaded document contains no extractable text.", 422);
  }

  if (format === "TXT") {
    return {
      text: decoded,
      pages: [{ pageNumber: null, sectionTitle: null, text: decoded }],
      metadata: {
        format: "TXT",
        pageCount: null,
        warnings: [],
      },
    };
  }

  // Split Markdown cleanly by headings while preserving section titles for citations
  const lines = decoded.split("\n");
  const pages: ExtractedPageContent[] = [];
  let currentHeading: string | null = null;
  let headingCount = 0;
  let buf: string[] = [];

  for (const line of lines) {
    const hMatch = /^#{1,6}\s+(.+)$/.exec(line);
    if (hMatch) {
      if (buf.length > 0) {
        pages.push({ pageNumber: null, sectionTitle: currentHeading, text: buf.join("\n").trim() });
        buf = [];
      }
      headingCount += 1;
      currentHeading = (hMatch[1] ?? "").trim().slice(0, 180) || null;
      buf.push(line);
    } else {
      buf.push(line);
    }
  }
  if (buf.length > 0) {
    const lastText = buf.join("\n").trim();
    if (lastText) pages.push({ pageNumber: null, sectionTitle: currentHeading, text: lastText });
  }

  return {
    text: decoded,
    pages: pages.length > 0 ? pages : [{ pageNumber: null, sectionTitle: null, text: decoded }],
    metadata: {
      format: "MARKDOWN",
      pageCount: null,
      headingCount,
      warnings: [],
    },
  };
}

export async function extractDocument(
  buffer: Buffer,
  format: DocumentFormat,
): Promise<ExtractedDocumentResult> {
  switch (format) {
    case "PDF":
      return extractPdfDocument(buffer);
    case "DOCX":
      return extractDocxDocument(buffer);
    case "TXT":
    case "MARKDOWN":
      return extractTextOrMarkdownDocument(buffer, format);
  }
}

export function chunkExtractedPages(pages: readonly ExtractedPageContent[]): DocumentChunkInput[] {
  const chunks: DocumentChunkInput[] = [];
  let chunkIndex = 0;

  for (const page of pages) {
    const text = page.text.trim();
    if (!text) continue;

    if (text.length <= CHUNK_SIZE_CHARS) {
      chunks.push({
        chunkIndex: chunkIndex++,
        content: text,
        pageNumber: page.pageNumber,
        sectionTitle: page.sectionTitle,
        tokenEstimate: Math.max(1, Math.ceil(text.length / 4)),
      });
      continue;
    }

    let cursor = 0;
    while (cursor < text.length) {
      let end = Math.min(cursor + CHUNK_SIZE_CHARS, text.length);
      if (end < text.length) {
        const breakAt = text.lastIndexOf("\n", end);
        if (breakAt > cursor + CHUNK_SIZE_CHARS / 2) {
          end = breakAt;
        }
      }
      const slice = text.slice(cursor, end).trim();
      if (slice) {
        chunks.push({
          chunkIndex: chunkIndex++,
          content: slice,
          pageNumber: page.pageNumber,
          sectionTitle: page.sectionTitle,
          tokenEstimate: Math.max(1, Math.ceil(slice.length / 4)),
        });
      }
      if (end >= text.length) break;
      cursor = Math.max(end - CHUNK_OVERLAP_CHARS, cursor + 1);
    }
  }

  return chunks;
}
