import { describe, expect, it } from "vitest";
import { buildThreadPath, listAlternativeResponses, toCanonicalMessages } from "./branching.js";
import type { MessageRecord } from "./ports.js";

const makeMsg = (overrides: Partial<MessageRecord> & { id: string }): MessageRecord => ({
  id: overrides.id,
  conversationId: "conv_1",
  branchId: "br_main",
  parentId: overrides.parentId ?? null,
  sequenceNumber: overrides.sequenceNumber ?? 1,
  role: overrides.role ?? "USER",
  status: overrides.status ?? "COMPLETED",
  contentBlocks: overrides.contentBlocks ?? [{ type: "text", text: overrides.textContent ?? "" }],
  textContent: overrides.textContent ?? "",
  providerSlug: null,
  modelId: null,
  finishReason: null,
  isEdited: false,
  createdById: "user_1",
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe("Conversation branching and tree traversal", () => {
  it("walks parent pointers chronologically and excludes sibling alternatives", () => {
    const u1 = makeMsg({ id: "u1", role: "USER", parentId: null, sequenceNumber: 1, textContent: "Hello" });
    const a1 = makeMsg({ id: "a1", role: "ASSISTANT", parentId: "u1", sequenceNumber: 2, textContent: "Draft 1" });
    const a1Alt = makeMsg({ id: "a1_alt", role: "ASSISTANT", parentId: "u1", sequenceNumber: 3, textContent: "Draft 2" });
    const u2 = makeMsg({ id: "u2", role: "USER", parentId: "a1_alt", sequenceNumber: 4, textContent: "Follow up" });

    const all = [u1, a1, a1Alt, u2];
    const path = buildThreadPath(all, "u2");
    expect(path.map((m) => m.id)).toEqual(["u1", "a1_alt", "u2"]);

    const alts = listAlternativeResponses(all, "u1");
    expect(alts.map((m) => m.id)).toEqual(["a1", "a1_alt"]);

    const canonical = toCanonicalMessages(path);
    expect(canonical).toHaveLength(3);
    expect(canonical[1]?.role).toBe("assistant");
  });

  it("guards against cycles in message parent pointers", () => {
    const m1 = makeMsg({ id: "m1", parentId: "m2", sequenceNumber: 1 });
    const m2 = makeMsg({ id: "m2", parentId: "m1", sequenceNumber: 2 });
    expect(() => buildThreadPath([m1, m2], "m2")).toThrow(/Cycle detected/);
  });
});
