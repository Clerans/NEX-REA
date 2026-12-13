export type ArtifactKind = "HTML" | "REACT" | "MARKDOWN" | "CODE" | "DATA";

export interface ParsedArtifactCandidate {
  readonly externalId?: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language?: string;
  readonly content: string;
}

export interface ArtifactVersionSummary {
  readonly id: string;
  readonly artifactId: string;
  readonly versionNumber: number;
  readonly content: string;
  readonly language: string | null;
  readonly changeSummary: string | null;
  readonly createdById: string;
  readonly createdAt: string;
}

export interface ArtifactSummary {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly conversationId: string | null;
  readonly messageId: string | null;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly language: string | null;
  readonly latestVersionNumber: number;
  readonly latestContent: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SandboxBuildResult {
  readonly html: string;
  readonly csp: string;
  readonly sandboxFlags: "allow-scripts";
  readonly allowsScripts: boolean;
  readonly byteLength: number;
  readonly instanceId: string;
  readonly warnings: readonly string[];
}
