import { getDocumentProxy, extractText, getMeta } from "unpdf";
import { KnowledgeError } from "../errors.js";
import type { ExtractedDocumentResult, ExtractedPageContent } from "../types.js";

const PDF_EXTRACT_TIMEOUT_MS = 20_000;
const MAX_PDF_PAGES = 500;
const MIN_SCANNED_TEXT_CHARS = 20;

const withTimeout = <T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      const timer = setTimeout(() => reject(new KnowledgeError("VALIDATION_ERROR", timeoutMessage, 422)), ms);
      timer.unref();
    }),
  ]);

export async function extractPdfDocument(buffer: Buffer): Promise<ExtractedDocumentResult> {
  let pdfProxy: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    pdfProxy = await withTimeout(
      getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 }),
      PDF_EXTRACT_TIMEOUT_MS,
      "PDF loading exceeded worker timeout limit.",
    );

    const numPages = pdfProxy.numPages;
    if (!Number.isInteger(numPages) || numPages <= 0) {
      throw new KnowledgeError("VALIDATION_ERROR", "PDF document contains zero pages.", 422);
    }
    if (numPages > MAX_PDF_PAGES) {
      throw new KnowledgeError(
        "VALIDATION_ERROR",
        `PDF exceeds maximum supported page count (${MAX_PDF_PAGES} pages).`,
        422,
      );
    }

    const [{ text: pageTexts }, metaResult] = await Promise.all([
      withTimeout(
        extractText(pdfProxy, { mergePages: false }),
        PDF_EXTRACT_TIMEOUT_MS,
        "PDF text extraction exceeded processing timeout.",
      ),
      getMeta(pdfProxy).catch(() => ({ info: {}, metadata: null })),
    ]);

    const pages: ExtractedPageContent[] = pageTexts.map((raw, idx) => ({
      pageNumber: idx + 1,
      sectionTitle: null,
      text: raw.replace(/\r\n/g, "\n").trim(),
    }));

    const combinedText = pages
      .map((p) => (p.text ? `[Page ${p.pageNumber}]\n${p.text}` : ""))
      .filter(Boolean)
      .join("\n\n");

    const nonWhitespaceChars = combinedText.replace(/\s+/g, "").length;
    const isScanned = numPages > 0 && nonWhitespaceChars < MIN_SCANNED_TEXT_CHARS;

    if (isScanned) {
      throw new KnowledgeError(
        "VALIDATION_ERROR",
        `Scanned or image-only PDF detected (${numPages} page(s), ${nonWhitespaceChars} selectable characters). Optical Character Recognition (OCR) is not enabled in this deployment.`,
        422,
        { details: { isScanned: true, pageCount: numPages } },
      );
    }

    const info = (metaResult?.info ?? {}) as Record<string, unknown>;
    const title = typeof info.Title === "string" && info.Title.trim() ? info.Title.trim() : undefined;
    const author =
      typeof info.Author === "string" && info.Author.trim() ? info.Author.trim() : undefined;
    const createdAt =
      typeof info.CreationDate === "string" && info.CreationDate.trim()
        ? info.CreationDate.trim()
        : undefined;

    return {
      text: combinedText,
      pages,
      metadata: {
        format: "PDF",
        pageCount: numPages,
        ...(title ? { title } : {}),
        ...(author ? { author } : {}),
        ...(createdAt ? { createdAt } : {}),
        isScanned: false,
        warnings: [],
      },
    };
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && "statusCode" in err) {
      throw err;
    }
    throw new KnowledgeError(
      "VALIDATION_ERROR",
      "PDF file is corrupted, password-encrypted, or structurally invalid.",
      422,
    );
  } finally {
    const disposable = pdfProxy as { destroy?: () => Promise<void>; cleanup?: () => Promise<void> } | null;
    if (disposable && typeof disposable.destroy === "function") {
      await disposable.destroy().catch(() => undefined);
    } else if (disposable && typeof disposable.cleanup === "function") {
      await disposable.cleanup().catch(() => undefined);
    }
  }
}
