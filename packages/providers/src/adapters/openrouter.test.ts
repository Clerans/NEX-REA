import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { OpenRouterProviderAdapter } from "./openrouter.js";
import type { ProviderStreamEvent } from "../contracts.js";

describe("OpenRouterProviderAdapter contract tests", () => {
  it("parses model pricing micros, streams chat, and captures provider-reported cost", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/api/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "anthropic/claude-sonnet-4.5",
                name: "Claude Sonnet 4.5",
                context_length: 200_000,
                pricing: { prompt: "0.000003", completion: "0.000015" },
                supported_parameters: ["tools", "reasoning"],
                architecture: { modality: "text+image->text" },
              },
            ],
          }),
        );
        return;
      }

      if (req.url === "/api/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(
          `data: ${JSON.stringify({
            id: "or_1",
            model: "anthropic/claude-sonnet-4.5",
            choices: [{ index: 0, delta: { content: "Routed via OpenRouter" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 40, completion_tokens: 10, cost: 0.00027 },
          })}\n\n`,
        );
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
      const adapter = new OpenRouterProviderAdapter({ testAllowHttpLocalhost: true });
      const creds = {
        provider: "openrouter" as const,
        apiKey: "sk-or-v1-test-123456",
        baseUrl: `http://127.0.0.1:${port}/api/v1`,
      };

      const models = await adapter.listModels(creds);
      expect(models[0]?.pricingMicros).toEqual({
        inputPer1MTokensMicros: 3_000_000,
        outputPer1MTokensMicros: 15_000_000,
      });

      const events: ProviderStreamEvent[] = [];
      for await (const ev of adapter.streamChat(
        {
          model: "anthropic/claude-sonnet-4.5",
          messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
        },
        creds,
      )) {
        events.push(ev);
      }

      expect(events.some((e) => e.type === "text.delta" && e.delta === "Routed via OpenRouter")).toBe(true);
      const usage = events.find((e) => e.type === "usage");
      expect(usage?.type === "usage" ? usage.usage.providerReportedCostMicros : undefined).toBe(270);
      expect(events.at(-1)).toEqual({ type: "response.done", finishReason: "stop" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    }
  });
});
