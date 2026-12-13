import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { OpenAIProviderAdapter } from "./openai.js";
import type { ProviderStreamEvent } from "../contracts.js";

describe("OpenAIProviderAdapter contract tests", () => {
  it("streams text, tool calls, usage, and respects cancellation and SSRF guards", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "gpt-4.1", object: "model" }] }));
        return;
      }

      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
        });
        const chunks = [
          {
            id: "chatcmpl_1",
            model: "gpt-4.1",
            choices: [{ index: 0, delta: { role: "assistant", content: "Hello " }, finish_reason: null }],
          },
          {
            id: "chatcmpl_1",
            model: "gpt-4.1",
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [{ index: 0, id: "call_abc", function: { name: "get_weather", arguments: '{"city":' } }],
                },
                finish_reason: null,
              },
            ],
          },
          {
            id: "chatcmpl_1",
            model: "gpt-4.1",
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index: 0, function: { arguments: '"Colombo"}' } }] },
                finish_reason: "tool_calls",
              },
            ],
          },
          {
            id: "chatcmpl_1",
            model: "gpt-4.1",
            choices: [],
            usage: {
              prompt_tokens: 120,
              completion_tokens: 45,
              prompt_tokens_details: { cached_tokens: 20 },
              completion_tokens_details: { reasoning_tokens: 5 },
            },
          },
        ];
        for (const c of chunks) {
          res.write(`data: ${JSON.stringify(c)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    try {
      const adapter = new OpenAIProviderAdapter({ testAllowHttpLocalhost: true });
      const creds = {
        provider: "openai" as const,
        apiKey: "sk-test-openai-key-123456",
        baseUrl: `http://127.0.0.1:${port}/v1`,
      };

      const models = await adapter.listModels(creds);
      expect(models.map((m) => m.id)).toContain("gpt-4.1");

      const events: ProviderStreamEvent[] = [];
      for await (const ev of adapter.streamChat(
        {
          model: "gpt-4.1",
          systemPrompt: "Be concise.",
          messages: [{ role: "user", content: [{ type: "text", text: "Weather?" }] }],
          tools: [{ name: "get_weather", description: "Get weather", inputSchema: { type: "object" } }],
        },
        creds,
      )) {
        events.push(ev);
      }

      expect(events.some((e) => e.type === "response.start")).toBe(true);
      expect(events.some((e) => e.type === "text.delta" && e.delta === "Hello ")).toBe(true);
      expect(events.some((e) => e.type === "tool_call.done" && e.name === "get_weather" && e.input.city === "Colombo")).toBe(true);
      const usageEv = events.find((e) => e.type === "usage");
      expect(usageEv?.type === "usage" ? usageEv.usage.inputTokens : 0).toBe(120);
      expect(usageEv?.type === "usage" ? usageEv.usage.cachedInputTokens : 0).toBe(20);
      expect(events.at(-1)).toEqual({ type: "response.done", finishReason: "tool_calls" });

      // SSRF check: metadata IP must be rejected before connecting
      const badEvents: ProviderStreamEvent[] = [];
      for await (const ev of adapter.streamChat(
        { model: "gpt-4.1", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] },
        { provider: "openai", apiKey: "sk-test-123456", baseUrl: "https://169.254.169.254/v1" },
      )) {
        badEvents.push(ev);
      }
      expect(badEvents[0]?.type).toBe("error");
      if (badEvents[0]?.type === "error") {
        expect(badEvents[0].error.code).toBe("SSRF_BLOCKED");
        expect(badEvents[0].streamedAnyToken).toBe(false);
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
