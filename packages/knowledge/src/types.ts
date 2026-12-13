export type DocumentFormat = "TXT" | "MARKDOWN" | "PDF" | "DOCX";

export interface ExtractedPageContent {
  readonly pageNumber: number | null;
  readonly sectionTitle: string | null;
  readonly text: string;
}

export interface ExtractedDocumentMetadata {
  readonly format: DocumentFormat;
  readonly pageCount: number | null;
  readonly title?: string;
  readonly author?: string;
  readonly createdAt?: string;
  readonly hasTables?: boolean;
  readonly headingCount?: number;
  readonly isScanned?: boolean;
  readonly warnings: readonly string[];
}

export interface ExtractedDocumentResult {
  readonly text: string;
  readonly pages: readonly ExtractedPageContent[];
  readonly metadata: ExtractedDocumentMetadata;
}

export interface DocumentChunkInput {
  readonly chunkIndex: number;
  readonly content: string;
  readonly pageNumber: number | null;
  readonly sectionTitle: string | null;
  readonly tokenEstimate: number;
}
