import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ForgeService } from "../src/service/service.js";
import { ForgeStore } from "../src/storage/db.js";
import type { ForgeConfig } from "../src/shared/config.js";
import { makeTempWorkspace } from "./helpers.js";

/**
 * Regression test for the owner report against v1.2.1 (Windows): "the
 * agent is unable to create file or do anything in selected workspace
 * or selected folder."
 *
 * This drives the exact chain the desktop app uses — a folder is
 * SELECTED (workspace:openPath), a session is created against it, a
 * run starts, and the agent must (a) create a new file inside the
 * selected folder via propose/apply and (b) execute run_command with
 * its working directory inside that same folder. If the selected path
 * is lost, mis-stored, or mis-validated anywhere along the chain, the
 * file does not land in the folder and this test fails.
 */

interface Push {
  channel: string;
  payload: never;
}

function toolCallResponse(name: string, args: unknown, id = "c1"): Response {
  return Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }],
        },
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  });
}
function textResponse(text: string): Response {
  return Response.json({
    choices: [{ finish_reason: "stop", message: { content: text } }],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  });
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 30000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("selected workspace chain (v1.2.1 owner-report regression)", () => {
  test("a run in the selected folder creates the file there and commands run with that cwd", async () => {
    const stub = Bun.serve({
      port: 0,
      async fetch(req) {
        if (new URL(req.url).pathname !== "/v1/chat/completions") {
          return new Response("nope", { status: 404 });
        }
        const body = (await req.json()) as {
          messages: Array<{ role: string; name?: string; content?: string }>;
        };
        const toolResults = body.messages.filter((m) => m.role === "tool");
        const forTool = (n: string) => toolResults.find((m) => m.name === n);
        if (!forTool("propose_file_edit")) {
          return toolCallResponse("propose_file_edit", {
            path: "hello.txt",
            newContent: "hello\n",
          });
        }
        if (!forTool("apply_file_edit")) {
          const proposed = JSON.parse(forTool("propose_file_edit")?.content ?? "{}") as {
            data?: { proposalId?: string };
          };
          return toolCallResponse("apply_file_edit", {
            proposalId: proposed.data?.proposalId ?? "missing",
          });
        }
        if (!forTool("run_command")) {
          return toolCallResponse("run_command", { command: "pwd", args: [] });
        }
        return textResponse("created hello.txt");
      },
    });
    const pushes: Push[] = [];
    const store = new ForgeStore(":memory:");
    const config: ForgeConfig = {
      provider: {
        baseUrl: `http://127.0.0.1:${stub.port}/v1`,
        model: "stub-model",
        timeoutMs: 30000,
      },
      dbPath: ":memory:",
      maxAgentIterations: 25,
    };
    const service = new ForgeService({
      store,
      baseConfig: config,
      emit: (channel, payload) => pushes.push({ channel, payload: payload as never }),
    });
    const ws = await makeTempWorkspace();
    try {
      // The folder is selected exactly as the desktop UI selects it.
      const info = await service.openWorkspacePath({ path: ws.root });
      expect(info.root).toBe(ws.root);

      const started = await service.runAgent({
        task: "create hello.txt with the text hello",
      });
      expect(started.runId).toBeTruthy();

      const done = await waitFor(() => {
        const d = pushes.find((p) => p.channel === "agent:done");
        return d?.payload as
          | { result: { stopReason: string; toolCalls: Array<{ name: string; ok: boolean }> } }
          | undefined;
      });
      expect(done.result.stopReason).toBe("final");
      expect(done.result.toolCalls).toEqual([
        { name: "propose_file_edit", ok: true },
        { name: "apply_file_edit", ok: true },
        { name: "run_command", ok: true },
      ]);

      // The file was actually created INSIDE the selected folder.
      const helloPath = join(ws.root, "hello.txt");
      expect(existsSync(helloPath)).toBe(true);
      expect(readFileSync(helloPath, "utf8")).toBe("hello\n");

      // And the command executed with the selected folder as its cwd:
      // the persisted transcript's run_command result reports it. Compare
      // path-spelling-agnostically: on Windows the shell is Git Bash, whose
      // pwd prints the MSYS form (/c/Users/…) of the same directory.
      const detail = await service.sessionMessages({});
      const toolMsg = detail.messages.find((m) => m.role === "tool" && m.name === "run_command");
      const content = (toolMsg?.content ?? "").replace(/\\/g, "/");
      const winRoot = ws.root.replace(/\\/g, "/");
      const msysRoot = winRoot.replace(/^([A-Za-z]):\//, (_m, d: string) => `/${d.toLowerCase()}/`);
      expect(content.includes(winRoot) || content.includes(msysRoot)).toBe(true);
    } finally {
      service.shutdown();
      store.close();
      stub.stop(true);
      await ws.cleanup();
    }
  });
});
