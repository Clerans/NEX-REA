import { describe, expect, it } from "vitest";
import { appError, err, ok } from "./result.js";

describe("Result algebra", () => {
  it("constructs ok results", () => {
    const res = ok({ id: "conv_1" });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.id).toBe("conv_1");
    }
  });

  it("constructs typed AppError failures", () => {
    const res = err(appError("SSRF_BLOCKED", "Private IP denied", 400, { retryable: false }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("SSRF_BLOCKED");
      expect(res.error.statusCode).toBe(400);
      expect(res.error.retryable).toBe(false);
    }
  });
});
