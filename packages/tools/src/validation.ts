import { appError } from "@nexvision/shared";
import { z } from "zod";
import type { JsonSchemaObject } from "./types.js";

export const DEFAULT_MAX_TOOL_SCHEMA_BYTES = 64 * 1024;
export const DEFAULT_MAX_TOOL_SCHEMA_DEPTH = 8;
export const DEFAULT_MAX_TOOL_OUTPUT_BYTES = 128 * 1024;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SECRET_REDACTION_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /sk-ant-[A-Za-z0-9_-]{16,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const inspectSchemaNode = (node: unknown, depth: number, maxDepth: number): void => {
  if (depth > maxDepth) {
    throw appError("VALIDATION_ERROR", `Tool schema nesting exceeds maximum depth (${maxDepth}).`, 400);
  }
  if (node === null || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      inspectSchemaNode(item, depth + 1, maxDepth);
    }
    return;
  }

  for (const key of Object.keys(node)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw appError("VALIDATION_ERROR", `Forbidden key '${key}' rejected in tool schema.`, 400);
    }
    inspectSchemaNode((node as Record<string, unknown>)[key], depth + 1, maxDepth);
  }
};

/** Validates and normalizes an untrusted JSON Schema object (e.g. from external MCP discovery). */
export const validateAndNormalizeJsonSchema = (
  raw: unknown,
  options?: { readonly maxBytes?: number; readonly maxDepth?: number },
): JsonSchemaObject => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw appError("VALIDATION_ERROR", "Tool inputSchema must be a valid JSON Schema object.", 400);
  }
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_TOOL_SCHEMA_BYTES;
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw appError("VALIDATION_ERROR", `Tool schema exceeds ${maxBytes} bytes limit.`, 400);
  }

  inspectSchemaNode(raw, 0, options?.maxDepth ?? DEFAULT_MAX_TOOL_SCHEMA_DEPTH);

  const obj = raw as Record<string, unknown>;
  const normalizedType = typeof obj.type === "string" ? obj.type : "object";
  if (normalizedType !== "object") {
    throw appError("VALIDATION_ERROR", "Top-level tool inputSchema.type must be 'object'.", 400);
  }

  const properties =
    obj.properties && typeof obj.properties === "object" && !Array.isArray(obj.properties)
      ? (obj.properties as Record<string, unknown>)
      : {};
  const required = Array.isArray(obj.required)
    ? obj.required.filter((item): item is string => typeof item === "string" && !FORBIDDEN_KEYS.has(item))
    : [];

  return {
    type: "object",
    properties,
    required,
    additionalProperties: obj.additionalProperties === true,
  };
};

const compilePropertySchema = (prop: unknown, depth: number): z.ZodTypeAny => {
  if (depth > DEFAULT_MAX_TOOL_SCHEMA_DEPTH || !prop || typeof prop !== "object") {
    return z.unknown();
  }
  const p = prop as Record<string, unknown>;
  if (Array.isArray(p.enum) && p.enum.length > 0 && p.enum.every((v) => typeof v === "string")) {
    const vals = p.enum as [string, ...string[]];
    return z.enum(vals);
  }

  switch (p.type) {
    case "string": {
      let s = z.string();
      if (typeof p.minLength === "number" && p.minLength >= 0) s = s.min(p.minLength);
      if (typeof p.maxLength === "number" && p.maxLength >= 1) s = s.max(Math.min(p.maxLength, 100_000));
      return s;
    }
    case "integer":
    case "number": {
      let n = z.number();
      if (p.type === "integer") n = n.int();
      if (typeof p.minimum === "number") n = n.min(p.minimum);
      if (typeof p.maximum === "number") n = n.max(p.maximum);
      return n;
    }
    case "boolean":
      return z.boolean();
    case "array": {
      const itemSchema = compilePropertySchema(p.items, depth + 1);
      return z.array(itemSchema).max(typeof p.maxItems === "number" ? Math.min(p.maxItems, 500) : 500);
    }
    case "object": {
      return compileBoundedJsonSchema(validateAndNormalizeJsonSchema(p), depth + 1);
    }
    default:
      return z.unknown();
  }
};

/** Builds a bounded runtime Zod validator from a sanitized JSON Schema object. */
export const compileBoundedJsonSchema = (
  schema: JsonSchemaObject,
  depth = 0,
): z.ZodObject<Record<string, z.ZodTypeAny>> => {
  const properties = schema.properties ?? {};
  const requiredSet = new Set(schema.required ?? []);
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, propDef] of Object.entries(properties)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const compiled = compilePropertySchema(propDef, depth + 1);
    shape[key] = requiredSet.has(key) ? compiled : compiled.optional();
  }

  const obj = z.object(shape);
  return schema.additionalProperties === true ? obj.passthrough() : obj.strict();
};

export const stripPrototypeKeys = (value: unknown, depth = 0): unknown => {
  if (depth > 16 || value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripPrototypeKeys(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!FORBIDDEN_KEYS.has(k)) {
      clean[k] = stripPrototypeKeys(v, depth + 1);
    }
  }
  return clean;
};

export const redactSensitiveText = (text: string): string => {
  let out = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  for (const pattern of SECRET_REDACTION_PATTERNS) {
    out = out.replace(pattern, "[REDACTED]");
  }
  return out;
};

/** Sanitizes, redacts secrets, and enforces maximum byte bounds on untrusted tool output. */
export const sanitizeAndBoundToolOutput = (
  output: unknown,
  maxBytes = DEFAULT_MAX_TOOL_OUTPUT_BYTES,
): { readonly value: unknown; readonly serializedText: string; readonly truncated: boolean; readonly byteSize: number } => {
  const stripped = stripPrototypeKeys(output);
  const rawSerialized = typeof stripped === "string" ? stripped : JSON.stringify(stripped ?? null);
  const redacted = redactSensitiveText(rawSerialized);
  const byteSize = Buffer.byteLength(redacted, "utf8");

  if (byteSize <= maxBytes) {
    if (typeof stripped === "string") {
      return { value: redacted, serializedText: redacted, truncated: false, byteSize };
    }
    try {
      return { value: JSON.parse(redacted) as unknown, serializedText: redacted, truncated: false, byteSize };
    } catch {
      return { value: redacted, serializedText: redacted, truncated: false, byteSize };
    }
  }

  const capped = Buffer.from(redacted, "utf8").subarray(0, Math.max(256, maxBytes - 64)).toString("utf8");
  const boundedText = `${capped}\n...[OUTPUT_TRUNCATED_AT_${maxBytes}_BYTES]`;
  return {
    value: { truncated: true, preview: boundedText, originalBytes: byteSize },
    serializedText: boundedText,
    truncated: true,
    byteSize,
  };
};
