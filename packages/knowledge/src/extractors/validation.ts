import path from "node:path";
import { KnowledgeError } from "../errors.js";
import type { DocumentFormat } from "../types.js";

export const MAX_DOCUMENT_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB hard ceiling
export const MAX_TEXT_DOCUMENT_BYTES = 5 * 1024 * 1024;

export const SUPPORTED_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".log",
  ".json",
  ".csv",
  ".tsv",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".html",
  ".css",
  ".yaml",
  ".yml",
  ".sql",
  ".xml",
]);

export const SUPPORTED_MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);

export const SUPPORTED_DOCUMENT_EXTENSIONS = new Set([
  ...SUPPORTED_TEXT_EXTENSIONS,
  ...SUPPORTED_MARKDOWN_EXTENSIONS,
  ".pdf",
  ".docx",
]);

const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const ZIP_LOCAL_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK\x03\x04
const ZIP_EMPTY_ARCHIVE = Buffer.from([0x50, 0x4b, 0x05, 0x06]); // PK\x05\x06

const EXECUTABLE_PREFIXES: ReadonlyArray<Buffer> = [
  Buffer.from([0x4d, 0x5a]), // PE/MZ Windows .exe/.dll
  Buffer.from([0x7f, 0x45, 0x4c, 0x46]), // ELF
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), // Mach-O 64-bit LE
  Buffer.from([0xfe, 0xed, 0xfa, 0xcf]), // Mach-O
];

export const sanitizeUploadFilename = (rawName: string): string => {
  const normalized = rawName.replaceAll("\\", "/");
  const base = path.posix.basename(normalized).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_").trim();
  if (!base || base === "." || base === "..") {
    return "document.txt";
  }
  return base.slice(0, 240);
};

export interface ValidatedDocumentInput {
  readonly safeFilename: string;
  readonly extension: string;
  readonly format: DocumentFormat;
  readonly normalizedMimeType: string;
}

export const validateDocumentContentAndMime = (params: {
  readonly originalFilename: string;
  readonly declaredMimeType: string;
  readonly buffer: Buffer;
}): ValidatedDocumentInput => {
  if (params.buffer.byteLength === 0) {
    throw new KnowledgeError("VALIDATION_ERROR", "Uploaded file is empty.", 400);
  }
  if (params.buffer.byteLength > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new KnowledgeError(
      "VALIDATION_ERROR",
      `File exceeds maximum allowed size (${MAX_DOCUMENT_UPLOAD_BYTES} bytes).`,
      400,
    );
  }

  for (const sig of EXECUTABLE_PREFIXES) {
    if (params.buffer.subarray(0, sig.byteLength).equals(sig)) {
      throw new KnowledgeError("VALIDATION_ERROR", "Executable binary uploads are forbidden.", 400);
    }
  }

  const safeFilename = sanitizeUploadFilename(params.originalFilename);
  const ext = path.extname(safeFilename).toLowerCase();
  const mime = params.declaredMimeType.trim().toLowerCase();

  if (!SUPPORTED_DOCUMENT_EXTENSIONS.has(ext)) {
    throw new KnowledgeError(
      "VALIDATION_ERROR",
      `Unsupported file extension '${ext || "(none)"}'. Supported formats: TXT, Markdown, PDF, DOCX, and UTF-8 code/structured text files.`,
      400,
    );
  }

  if (ext === ".pdf") {
    if (!params.buffer.subarray(0, PDF_MAGIC.byteLength).equals(PDF_MAGIC)) {
      throw new KnowledgeError(
        "VALIDATION_ERROR",
        "Invalid PDF file: binary header does not match %PDF- magic signature.",
        400,
      );
    }
    if (mime && mime !== "application/pdf" && mime !== "application/octet-stream") {
      throw new KnowledgeError(
        "VALIDATION_ERROR",
        `Mismatched MIME type '${mime}' for .pdf document.`,
        400,
      );
    }
    return {
      safeFilename,
      extension: ext,
      format: "PDF",
      normalizedMimeType: "application/pdf",
    };
  }

  if (ext === ".docx") {
    const isZip =
      params.buffer.subarray(0, ZIP_LOCAL_HEADER.byteLength).equals(ZIP_LOCAL_HEADER) ||
      params.buffer.subarray(0, ZIP_EMPTY_ARCHIVE.byteLength).equals(ZIP_EMPTY_ARCHIVE);
    if (!isZip) {
      throw new KnowledgeError(
        "VALIDATION_ERROR",
        "Invalid DOCX file: binary header does not match OOXML ZIP signature.",
        400,
      );
    }
    const allowedDocxMimes = new Set([
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/zip",
      "application/octet-stream",
      "",
    ]);
    if (!allowedDocxMimes.has(mime)) {
      throw new KnowledgeError(
        "VALIDATION_ERROR",
        `Mismatched MIME type '${mime}' for .docx document.`,
        400,
      );
    }
    return {
      safeFilename,
      extension: ext,
      format: "DOCX",
      normalizedMimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  }

  if (params.buffer.byteLength > MAX_TEXT_DOCUMENT_BYTES) {
    throw new KnowledgeError(
      "VALIDATION_ERROR",
      `Text document exceeds maximum allowed size (${MAX_TEXT_DOCUMENT_BYTES} bytes).`,
      400,
    );
  }

  // Validate strict UTF-8 without null bytes for TXT / Markdown / code formats
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(params.buffer);
  } catch {
    throw new KnowledgeError("VALIDATION_ERROR", "Uploaded text document is not valid UTF-8.", 400);
  }
  if (decoded.includes("\u0000")) {
    throw new KnowledgeError("VALIDATION_ERROR", "Binary null bytes detected in text document.", 400);
  }

  const format: DocumentFormat = SUPPORTED_MARKDOWN_EXTENSIONS.has(ext) ? "MARKDOWN" : "TXT";
  return {
    safeFilename,
    extension: ext,
    format,
    normalizedMimeType:
      format === "MARKDOWN" ? "text/markdown" : (mime || "text/plain").slice(0, 128),
  };
};
