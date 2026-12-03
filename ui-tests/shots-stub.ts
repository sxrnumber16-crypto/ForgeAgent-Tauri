/**
 * Stub provider for the v1.2 screenshot run (ui-tests/shots.mjs).
 * One deterministic scenario, "skill drill": two load_skill calls in a
 * single completion (one real skill, one that does not exist), then a
 * plain in-workspace command, then a short final answer — so the
 * transcript shows a skill group with a loaded and a failed row, plus
 * a regular tool row.
 */
const port = Number(process.env["STUB_PORT"] ?? 4401);

function toolCalls(calls: Array<{ name: string; arguments: unknown }>) {
  return Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: calls.map((c, i) => ({
            id: `shots_call_${i}`,
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        },
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  });
}

function text(t: string) {
  return Response.json({
    choices: [{ finish_reason: "stop", message: { content: t } }],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  });
}

interface Msg {
  role: string;
  content?: string | null;
  name?: string;
}

Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/v1/models") {
      return Response.json({
        data: [{ id: "stub-model" }, { id: "stub-model-mini" }, { id: "stub-reasoning-1" }],
      });
    }
    if (url.pathname !== "/v1/chat/completions") {
      return new Response("nope", { status: 404 });
    }
    const body = (await req.json()) as { messages: Msg[] };
    const messages = body.messages ?? [];
    const toolResults = messages.filter((m) => m.role === "tool");
    const hasResult = (name: string) => toolResults.some((m) => m.name === name);

    if (!hasResult("load_skill")) {
      return toolCalls([
        { name: "load_skill", arguments: { name: "debugging-methodically" } },
        { name: "load_skill", arguments: { name: "no-such-skill" } },
      ]);
    }
    if (!hasResult("run_command")) {
      return toolCalls([
        { name: "run_command", arguments: { command: "echo", args: ["drill-ok"] } },
      ]);
    }
    return text(
      "Skill drill complete — one skill loaded, one missing, and the drill command ran.",
    );
  },
});

console.log(`shots stub provider listening on ${port}`);
