import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { GeminiProviderAdapter } from "./gemini.js";
import type { ProviderStreamEvent } from "../contracts.js";

describe("GeminiProviderAdapter contract tests", () => {
  it("streams thought parts, text, functionCalls, and usageMetadata", async () => {
    const server = http.createServer((req, res) => {
      if (req.url?.includes("/models?") || req.url?.endsWith("/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-2.5-flash",
                displayName: "Gemini 2.5 Flash",
                inputTokenLimit: 1_048_576,
              },
            ],
          }),
        );
        return;
      }

      if (req.url?.includes("streamGenerateContent")) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        const chunks = [
          {
            modelVersion: "gemini-2.5-flash",
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [{ text: "Reasoning...", thought: true }, { text: "Hello from Gemini" }],
                },
              },
            ],
          },
          {
            modelVersion: "gemini-2.5-flash",
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [{ functionCall: { id: "g_call_1", name: "search_docs", args: { topic: "routing" } } }],
                },
                finishReason: "STOP",
              },
            ],
            usageMetadata: {
              promptTokenCount: 50,
              candidatesTokenCount: 25,
              cachedContentTokenCount: 10,
              thoughtsTokenCount: 8,
            },
          },
        ];

        for (const c of chunks) {
          res.write(`data: ${JSON.stringify(c)}\n\n`);
        }
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    try {
      const adapter = new GeminiProviderAdapter({ testAllowHttpLocalhost: true });
      const creds = {
        provider: "gemini" as const,
        apiKey: "AIzaSyTestGeminiKey12345",
        baseUrl: `http://127.0.0.1:${port}`,
      };

      const models = await adapter.listModels(creds);
      expect(models[0]?.id).toBe("gemini-2.5-flash");

      const out: ProviderStreamEvent[] = [];
      for await (const ev of adapter.streamChat(
        {
          model: "gemini-2.5-flash",
          systemPrompt: "Be helpful",
          messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
          tools: [{ name: "search_docs", description: "Search", inputSchema: { type: "object" } }],
        },
        creds,
      )) {
        out.push(ev);
      }

      expect(out.some((e) => e.type === "thinking.delta" && e.delta === "Reasoning...")).toBe(true);
      expect(out.some((e) => e.type === "text.delta" && e.delta === "Hello from Gemini")).toBe(true);
      expect(out.some((e) => e.type === "tool_call.done" && e.name === "search_docs" && e.input.topic === "routing")).toBe(true);
      const usage = out.find((e) => e.type === "usage");
      expect(usage?.type === "usage" ? usage.usage : null).toEqual({
        inputTokens: 50,
        outputTokens: 25,
        cachedInputTokens: 10,
        reasoningTokens: 8,
      });
      expect(out.at(-1)).toEqual({ type: "response.done", finishReason: "tool_calls" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
