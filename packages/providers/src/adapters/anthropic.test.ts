import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { AnthropicProviderAdapter } from "./anthropic.js";
import type { ProviderStreamEvent } from "../contracts.js";

describe("AnthropicProviderAdapter contract tests", () => {
  it("streams thinking, text, tool_use blocks, and cached token usage", async () => {
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5", type: "model" }],
            has_more: false,
          }),
        );
        return;
      }

      if (req.url === "/v1/messages") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        const events = [
          {
            event: "message_start",
            data: {
              type: "message_start",
              message: {
                id: "msg_1",
                type: "message",
                role: "assistant",
                model: "claude-sonnet-4-5",
                content: [],
                stop_reason: null,
                usage: { input_tokens: 80, output_tokens: 0, cache_read_input_tokens: 30 },
              },
            },
          },
          {
            event: "content_block_start",
            data: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
          },
          {
            event: "content_block_delta",
            data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Step 1..." } },
          },
          {
            event: "content_block_stop",
            data: { type: "content_block_stop", index: 0 },
          },
          {
            event: "content_block_start",
            data: { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
          },
          {
            event: "content_block_delta",
            data: { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Answer ready." } },
          },
          {
            event: "content_block_stop",
            data: { type: "content_block_stop", index: 1 },
          },
          {
            event: "content_block_start",
            data: {
              type: "content_block_start",
              index: 2,
              content_block: { type: "tool_use", id: "toolu_1", name: "lookup", input: {} },
            },
          },
          {
            event: "content_block_delta",
            data: {
              type: "content_block_delta",
              index: 2,
              delta: { type: "input_json_delta", partial_json: '{"q":"nexvision"}' },
            },
          },
          {
            event: "content_block_stop",
            data: { type: "content_block_stop", index: 2 },
          },
          {
            event: "message_delta",
            data: {
              type: "message_delta",
              delta: { stop_reason: "tool_use", stop_sequence: null },
              usage: { output_tokens: 35 },
            },
          },
          {
            event: "message_stop",
            data: { type: "message_stop" },
          },
        ];

        for (const ev of events) {
          res.write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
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
      const adapter = new AnthropicProviderAdapter({ testAllowHttpLocalhost: true });
      const creds = {
        provider: "anthropic" as const,
        apiKey: "sk-ant-test-key-12345",
        baseUrl: `http://127.0.0.1:${port}`,
      };

      const models = await adapter.listModels(creds);
      expect(models[0]?.id).toBe("claude-sonnet-4-5");

      const out: ProviderStreamEvent[] = [];
      for await (const ev of adapter.streamChat(
        {
          model: "claude-sonnet-4-5",
          systemPrompt: "System prompt",
          messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
          tools: [{ name: "lookup", description: "Lookup", inputSchema: { type: "object" } }],
        },
        creds,
      )) {
        out.push(ev);
      }

      expect(out.some((e) => e.type === "thinking.delta" && e.delta === "Step 1...")).toBe(true);
      expect(out.some((e) => e.type === "text.delta" && e.delta === "Answer ready.")).toBe(true);
      expect(out.some((e) => e.type === "tool_call.done" && e.name === "lookup" && e.input.q === "nexvision")).toBe(true);
      const usage = out.find((e) => e.type === "usage");
      expect(usage?.type === "usage" ? usage.usage : null).toEqual({
        inputTokens: 80,
        outputTokens: 35,
        cachedInputTokens: 30,
        reasoningTokens: 0,
      });
      expect(out.at(-1)).toEqual({ type: "response.done", finishReason: "tool_calls" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
