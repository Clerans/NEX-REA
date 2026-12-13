import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password.js";

describe("scrypt password hashing", () => {
  it("hashes with random salts and verifies matching password", async () => {
    const h1 = await hashPassword("correct-horse-battery-staple");
    const h2 = await hashPassword("correct-horse-battery-staple");
    expect(h1).not.toBe(h2);
    expect(h1.startsWith("scrypt$16384$8$1$")).toBe(true);
    await expect(verifyPassword("correct-horse-battery-staple", h1)).resolves.toBe(true);
    await expect(verifyPassword("wrong-password", h1)).resolves.toBe(false);
  });

  it("rejects malformed stored hash formats", async () => {
    await expect(verifyPassword("abc", "invalid-format")).resolves.toBe(false);
    await expect(verifyPassword("abc", "bcrypt$10$abc$def$123$456")).resolves.toBe(false);
    await expect(verifyPassword("abc", "scrypt$16384$8$1$zz$zz")).resolves.toBe(false);
  });
});
