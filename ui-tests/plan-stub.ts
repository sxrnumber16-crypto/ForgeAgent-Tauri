/**
 * Stub provider for the plan-panel screenshot run (ui-tests/plan-shots.mjs).
 * One deterministic scenario: the model lays out a three-item plan
 * (one done, one in progress, one pending), then answers — leaving the
 * plan card on screen in its mixed state for the expanded/collapsed
 * screenshots.
 */
const port = Number(process.env["STUB_PORT"] ?? 4403);

function toolCalls(calls: Array<{ name: string; arguments: unknown }>) {
  return Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: calls.map((c, i) => ({
            id: `plan_call_${i}`,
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
      return Response.json({ data: [{ id: "stub-model" }] });
    }
    if (url.pathname !== "/v1/chat/completions") {
      return new Response("nope", { status: 404 });
    }
    const body = (await req.json()) as { messages: Msg[] };
    const hasPlan = (body.messages ?? []).some(
      (m) => m.role === "tool" && m.name === "update_plan",
    );
    if (!hasPlan) {
      return toolCalls([
        {
          name: "update_plan",
          arguments: {
            items: [
              { text: "Create professional portfolio index.html (responsive, single-file)", status: "done" },
              { text: "Verify the file is created and well-formed", status: "in_progress" },
              { text: "Polish the design and accessibility touches", status: "pending" },
            ],
          },
        },
      ]);
    }
    return text("Portfolio page created and verified — the design polish is the last step.");
  },
});

console.log(`plan stub provider listening on ${port}`);
