import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { OllamaProviderAdapter } from "./ollama.js";
import type { ProviderStreamEvent } from "../contracts.js";

describe("OllamaProviderAdapter contract tests", () => {
  it("lists tags, streams NDJSON responses + tool calls, and blocks cloud metadata SSRF", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            models: [{ name: "qwen3:8b", model: "qwen3:8b", size: 1000 }],
          }),
        );
        return;
      }

      if (req.url === "/api/chat") {
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.write(
          `${JSON.stringify({
            model: "qwen3:8b",
            created_at: new Date().toISOString(),
            message: { role: "assistant", content: "Local answer ", thinking: "Thinking locally" },
            done: false,
          })}\n`,
        );
        res.write(
          `${JSON.stringify({
            model: "qwen3:8b",
            created_at: new Date().toISOString(),
            message: {
              role: "assistant",
              content: "",
              tool_calls: [{ function: { name: "read_note", arguments: { id: "n1" } } }],
            },
            done: true,
            done_reason: "stop",
            prompt_eval_count: 32,
            eval_count: 14,
          })}\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    try {
      const adapter = new OllamaProviderAdapter({ allowLocalProviderUrls: true });
      const creds = {
        provider: "ollama" as const,
        apiKey: null,
        baseUrl: `http://127.0.0.1:${port}`,
      };

      const models = await adapter.listModels(creds);
      expect(models[0]?.id).toBe("qwen3:8b");

      const events: ProviderStreamEvent[] = [];
      for await (const ev of adapter.streamChat(
        {
          model: "qwen3:8b",
          messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        },
        creds,
      )) {
        events.push(ev);
      }

      expect(events.some((e) => e.type === "thinking.delta" && e.delta === "Thinking locally")).toBe(true);
      expect(events.some((e) => e.type === "text.delta" && e.delta === "Local answer ")).toBe(true);
      expect(events.some((e) => e.type === "tool_call.done" && e.name === "read_note" && e.input.id === "n1")).toBe(true);
      const usage = events.find((e) => e.type === "usage");
      expect(usage?.type === "usage" ? usage.usage : null).toEqual({
        inputTokens: 32,
        outputTokens: 14,
        cachedInputTokens: 0,
        reasoningTokens: 0,
      });
      expect(events.at(-1)).toEqual({ type: "response.done", finishReason: "tool_calls" });

      // Cloud metadata SSRF must remain blocked even for Ollama with allowLocalProviderUrls=true
      const badEvents: ProviderStreamEvent[] = [];
      for await (const ev of adapter.streamChat(
        { model: "qwen3:8b", messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] },
        { provider: "ollama", apiKey: null, baseUrl: "http://169.254.169.254" },
      )) {
        badEvents.push(ev);
      }
      expect(badEvents[0]?.type).toBe("error");
      if (badEvents[0]?.type === "error") {
        expect(badEvents[0].error.code).toBe("SSRF_BLOCKED");
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
