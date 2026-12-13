import type { CanonicalMessage } from "@nexvision/providers";
import type { MessageRecord } from "./ports.js";

/**
 * Walks parent pointers backward from `headMessageId` to root, returning
 * chronological messages on the active branch while guarding against cycles.
 */
export const buildThreadPath = (
  allMessages: readonly MessageRecord[],
  headMessageId: string | null,
): readonly MessageRecord[] => {
  if (!headMessageId) return [];
  const byId = new Map(allMessages.map((m) => [m.id, m]));
  const visited = new Set<string>();
  const reversed: MessageRecord[] = [];

  let cursorId: string | null = headMessageId;
  while (cursorId) {
    if (visited.has(cursorId)) {
      throw new Error(`Cycle detected in conversation message tree at ${cursorId}`);
    }
    visited.add(cursorId);
    const msg = byId.get(cursorId);
    if (!msg) break;
    reversed.push(msg);
    cursorId = msg.parentId;
  }

  return reversed.reverse();
};

export const listAlternativeResponses = (
  allMessages: readonly MessageRecord[],
  parentMessageId: string,
): readonly MessageRecord[] =>
  allMessages
    .filter((m) => m.parentId === parentMessageId)
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber);

export const toCanonicalMessages = (thread: readonly MessageRecord[]): CanonicalMessage[] =>
  thread
    .filter((m) => m.status !== "PENDING" && (m.textContent.length > 0 || m.contentBlocks.length > 0))
    .map((m) => ({
      role: m.role.toLowerCase() as CanonicalMessage["role"],
      content: m.contentBlocks.length > 0 ? [...m.contentBlocks] : [{ type: "text", text: m.textContent }],
    }));
