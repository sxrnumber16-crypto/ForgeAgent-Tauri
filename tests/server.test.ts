import { describe, expect, test } from "bun:test";
import { startServer } from "../src/server/main.js";
import { makeTempWorkspace } from "./helpers.js";

async function rpc(base: string, method: string, payload: unknown = {}, token?: string) {
  const res = await fetch(`${base}/api/rpc/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-forge-token": token } : {}),
    },
    body: JSON.stringify(payload),
  });
  return res.json() as Promise<{ ok: boolean; data?: unknown; error?: { code: string; message: string } }>;
}

describe("HTTP server (Hono) end-to-end", () => {
  test("health, RPC, token gate, and a full run over SSE", async () => {
    const stub = Bun.serve({
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/v1/chat/completions") {
          return Response.json({
            choices: [{ finish_reason: "stop", message: { content: "server says hi" } }],
            usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
          });
        }
        return new Response("nope", { status: 404 });
      },
    });
    process.env["FORGEAGENT_PROVIDER_URL"] = `http://127.0.0.1:${stub.port}/v1`;
    process.env["FORGEAGENT_MODEL"] = "stub-model";
    const ws = await makeTempWorkspace({ "x.txt": "x" });
    const dbPath = `${ws.root}/server-test.sqlite`;
    const server = await startServer({ port: 0, dbPath, token: "tok123" });
    try {
      const health = await (await fetch(`${server.url}/api/health`)).json() as { ok: boolean; version: string };
      expect(health.ok).toBe(true);
      expect(health.version).toBe("1.3.0");

      // RPC without the token is refused.
      const noTok = await rpc(server.url, "app:info");
      expect(noTok.ok).toBe(false);
      expect(noTok.error?.code).toBe("UNAUTHORIZED");

      // Unknown method is a typed 404.
      const unknown = await rpc(server.url, "nope:missing", {}, "tok123");
      expect(unknown.ok).toBe(false);
      expect(unknown.error?.code).toBe("NOT_FOUND");

      const opened = await rpc(server.url, "workspace:openPath", { path: ws.root }, "tok123");
      expect(opened.ok).toBe(true);

      // Subscribe to SSE first, then run.
      const sseRes = await fetch(`${server.url}/api/events?token=tok123`);
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const seen: { event: string; data: string }[] = [];
      const readLoop = (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const ev = /^event: (.+)$/m.exec(block)?.[1];
            const data = /^data: (.+)$/m.exec(block)?.[1];
            if (ev && data) seen.push({ event: ev, data });
          }
        }
      })();

      const run = await rpc(server.url, "agent:run", { task: "say hi" }, "tok123");
      expect(run.ok).toBe(true);

      const deadline = Date.now() + 30000;
      let donePayload: { result: { stopReason: string; finalText: string } } | undefined;
      while (Date.now() < deadline) {
        const doneEvt = seen.find((s) => s.event === "agent:done");
        if (doneEvt) {
          donePayload = JSON.parse(doneEvt.data) as typeof donePayload;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(donePayload?.result.stopReason).toBe("final");
      expect(donePayload?.result.finalText).toContain("server says hi");
      expect(seen.some((s) => s.event === "ready")).toBe(true);
      await reader.cancel();
      await readLoop.catch(() => undefined);
    } finally {
      server.stop();
      stub.stop(true);
      await ws.cleanup();
      delete process.env["FORGEAGENT_PROVIDER_URL"];
      delete process.env["FORGEAGENT_MODEL"];
    }
  });
});
