import JSZip from "jszip";
import mammoth from "mammoth";
import { KnowledgeError } from "../errors.js";
import type { ExtractedDocumentResult, ExtractedPageContent } from "../types.js";

const MAX_ZIP_ENTRIES = 1000;
const MAX_DOCX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MB hard decompression cap
const MAX_COMPRESSION_RATIO = 100;
const DOCX_EXTRACT_TIMEOUT_MS = 15_000;

const decodeXmlEntities = (raw: string): string =>
  raw
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ");

const stripTags = (html: string): string => decodeXmlEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

const extractCoreMetadataXml = (xml: string): { title?: string; author?: string; createdAt?: string } => {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new KnowledgeError("VALIDATION_ERROR", "Unsafe XML DTD declaration rejected inside DOCX metadata.", 422);
  }
  const pick = (tag: string): string | undefined => {
    const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(xml);
    const val = match?.[1] ? decodeXmlEntities(match[1].trim()) : "";
    return val || undefined;
  };
  const title = pick("dc:title");
  const author = pick("dc:creator");
  const createdAt = pick("dcterms:created");
  return {
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
};

const parseMammothHtmlSections = (html: string): {
  readonly sections: ExtractedPageContent[];
  readonly hasTables: boolean;
  readonly headingCount: number;
} => {
  let currentHeading: string | null = null;
  let headingCount = 0;
  let hasTables = false;
  const sections: ExtractedPageContent[] = [];

  // Normalize tables into structured pipe-delimited rows before splitting block tags
  const normalizedHtml = html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_full, inner: string) => {
    hasTables = true;
    const rows: string[] = [];
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let rMatch: RegExpExecArray | null;
    while ((rMatch = rowRe.exec(inner)) !== null) {
      const cells: string[] = [];
      const cellRe = /<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi;
      let cMatch: RegExpExecArray | null;
      while ((cMatch = cellRe.exec(rMatch[1] ?? "")) !== null) {
        cells.push(stripTags(cMatch[1] ?? ""));
      }
      if (cells.length > 0) rows.push(`| ${cells.join(" | ")} |`);
    }
    return rows.length > 0 ? `<p>${rows.join("\n")}</p>` : "";
  });

  const blockRe = /<(h[1-6]|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  let bufferLines: string[] = [];

  const flushSection = () => {
    if (bufferLines.length > 0) {
      sections.push({
        pageNumber: null,
        sectionTitle: currentHeading,
        text: bufferLines.join("\n"),
      });
      bufferLines = [];
    }
  };

  while ((match = blockRe.exec(normalizedHtml)) !== null) {
    const tag = (match[1] ?? "").toLowerCase();
    const rawInner = match[2] ?? "";
    const text = tag === "p" && rawInner.includes("\n| ")
      ? rawInner
          .split("\n")
          .map((line) => stripTags(line))
          .filter(Boolean)
          .join("\n")
      : stripTags(rawInner);

    if (!text) continue;

    if (tag.startsWith("h")) {
      flushSection();
      headingCount += 1;
      currentHeading = text.slice(0, 180);
      bufferLines.push(`## ${text}`);
    } else if (tag === "li") {
      bufferLines.push(`- ${text}`);
    } else {
      bufferLines.push(text);
    }
  }
  flushSection();

  return { sections, hasTables, headingCount };
};

export async function extractDocxDocument(buffer: Buffer): Promise<ExtractedDocumentResult> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  } catch {
    throw new KnowledgeError("VALIDATION_ERROR", "DOCX archive is corrupted or not a valid ZIP container.", 422);
  }

  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new KnowledgeError(
      "VALIDATION_ERROR",
      `DOCX rejected: archive entry count (${entries.length}) exceeds security limit (${MAX_ZIP_ENTRIES}).`,
      422,
    );
  }

  let hasContentTypes = false;
  let hasMainDocument = false;
  let totalUncompressedBytes = 0;

  for (const entry of entries) {
    const lowerName = entry.name.toLowerCase();
    if (lowerName === "[content_types].xml") hasContentTypes = true;
    if (lowerName === "word/document.xml") hasMainDocument = true;

    // Forbid embedded VBA macros / ActiveX controls
    if (lowerName.includes("vbaproject") || lowerName.includes("activex")) {
      throw new KnowledgeError(
        "VALIDATION_ERROR",
        "DOCX contains embedded macros or ActiveX binaries, which are blocked by security policy.",
        422,
      );
    }

    if (!entry.dir) {
      const uncompressed = await entry.async("uint8array");
      totalUncompressedBytes += uncompressed.byteLength;
      if (totalUncompressedBytes > MAX_DOCX_UNCOMPRESSED_BYTES) {
        throw new KnowledgeError(
          "VALIDATION_ERROR",
          `DOCX rejected: decompressed content exceeds ${MAX_DOCX_UNCOMPRESSED_BYTES} byte security limit (potential ZIP bomb).`,
          422,
        );
      }
      if (lowerName.endsWith(".xml") && uncompressed.byteLength < 2 * 1024 * 1024) {
        const xmlSnippet = Buffer.from(uncompressed.subarray(0, Math.min(2048, uncompressed.byteLength))).toString("utf8");
        if (/<!DOCTYPE|<!ENTITY/i.test(xmlSnippet)) {
          throw new KnowledgeError("VALIDATION_ERROR", "DOCX rejected: external XML DTD/ENTITY declarations are forbidden.", 422);
        }
      }
    }
  }

  const ratioBaseline = Math.max(buffer.byteLength, 1024 * 1024);
  if (totalUncompressedBytes / buffer.byteLength > MAX_COMPRESSION_RATIO && totalUncompressedBytes > ratioBaseline) {
    throw new KnowledgeError(
      "VALIDATION_ERROR",
      "DOCX rejected: abnormal compression ratio detected (potential ZIP bomb).",
      422,
    );
  }

  if (!hasContentTypes || !hasMainDocument) {
    throw new KnowledgeError(
      "VALIDATION_ERROR",
      "Invalid DOCX archive: missing required [Content_Types].xml or word/document.xml.",
      422,
    );
  }

  let coreMeta: { title?: string; author?: string; createdAt?: string } = {};
  const coreFile = zip.file("docProps/core.xml");
  if (coreFile) {
    const coreXml = await coreFile.async("string");
    coreMeta = extractCoreMetadataXml(coreXml);
  }

  const converted = await Promise.race([
    mammoth.convertToHtml({ buffer }),
    new Promise<never>((_resolve, reject) => {
      const timer = setTimeout(
        () => reject(new KnowledgeError("VALIDATION_ERROR", "DOCX conversion exceeded worker timeout limit.", 422)),
        DOCX_EXTRACT_TIMEOUT_MS,
      );
      timer.unref();
    }),
  ]);

  const parsed = parseMammothHtmlSections(converted.value);
  const fullText = parsed.sections.map((s) => s.text).join("\n\n").trim();

  if (!fullText) {
    throw new KnowledgeError("VALIDATION_ERROR", "DOCX document contains no extractable text, headings, or tables.", 422);
  }

  const warnings = converted.messages
    .filter((m) => m.type === "warning" || m.type === "error")
    .slice(0, 10)
    .map((m) => m.message);

  return {
    text: fullText,
    pages: parsed.sections,
    metadata: {
      format: "DOCX",
      pageCount: null,
      ...coreMeta,
      hasTables: parsed.hasTables,
      headingCount: parsed.headingCount,
      warnings,
    },
  };
}
