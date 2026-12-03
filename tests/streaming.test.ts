import { describe, expect, test } from "bun:test";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";

function sse(events: string[]): Response {
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}
const chunk = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;

describe("OpenAI-compatible streaming parser", () => {
  test("assembles text deltas, fragmented tool calls, and usage", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/v1/chat/completions") {
          return sse([
            chunk({ choices: [{ delta: { content: "Hel" } }] }),
            chunk({ choices: [{ delta: { content: "lo" } }] }),
            chunk({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: "c1", function: { name: "read_file", arguments: "{\"pa" } },
                    ],
                  },
                },
              ],
            }),
            chunk({
              choices: [
                { delta: { tool_calls: [{ index: 0, function: { arguments: "th\":\"a.txt\"}" } }] } },
              ],
            }),
            chunk({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
            chunk({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }),
            "data: [DONE]\n\n",
          ]);
        }
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        model: "stub",
      });
      const deltas: string[] = [];
      const res = await provider.completeStreaming!(
        { messages: [{ role: "user", content: "hi" }] },
        undefined,
        (d) => deltas.push(d),
      );
      expect(deltas.join("")).toBe("Hello");
      expect(res.text).toBe("Hello");
      expect(res.toolCalls.length).toBe(1);
      expect(res.toolCalls[0]?.name).toBe("read_file");
      expect(res.toolCalls[0]?.arguments).toEqual({ path: "a.txt" });
      expect(res.usage?.totalTokens).toBe(10);
      expect(res.finishReason).toBe("tool_calls");
    } finally {
      server.stop(true);
    }
  });

  test("falls back gracefully when the endpoint answers plain JSON to a stream request", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/v1/chat/completions") {
          return Response.json({
            choices: [{ finish_reason: "stop", message: { content: "plain answer" } }],
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
          });
        }
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        model: "stub",
      });
      const res = await provider.completeStreaming!(
        { messages: [{ role: "user", content: "hi" }] },
        undefined,
        () => undefined,
      );
      expect(res.text).toBe("plain answer");
      expect(res.usage?.totalTokens).toBe(3);
    } finally {
      server.stop(true);
    }
  });

  test("testConnection lists models and classifies loopback as local", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/v1/models") {
          return Response.json({ data: [{ id: "m1" }, { id: "m2" }] });
        }
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        model: "m1",
      });
      const report = await provider.testConnection();
      expect(report.ok).toBe(true);
      expect(report.models).toEqual(["m1", "m2"]);
      expect(report.isLocal).toBe(true);
    } finally {
      server.stop(true);
    }
  });

  test("HTTP errors are reported without leaking the API key", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response("bad key hunter2", { status: 401 });
      },
    });
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `http://127.0.0.1:${server.port}/v1`,
        model: "m",
        apiKey: "hunter2",
      });
      const res = await provider.complete({ messages: [{ role: "user", content: "x" }] }).catch(
        (err: Error) => err,
      );
      const text = res instanceof Error ? res.message : JSON.stringify(res);
      expect(text).not.toContain("hunter2");
    } finally {
      server.stop(true);
    }
  });
});
