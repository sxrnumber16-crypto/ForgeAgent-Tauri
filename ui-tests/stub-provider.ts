/**
 * Scripted OpenAI-compatible stub for the UI re-attach test
 * (ui-tests/reattach.mjs). It decides each completion from the request
 * history, so it drives two deterministic scenarios:
 *
 *  A. "read the hostname file" -> run_command referencing /etc/hostname
 *     (outside the workspace -> approval), then a Markdown final answer
 *     with a highlighted code block.
 *  B. "update hello" -> propose_file_edit -> apply_file_edit (proposal
 *     id read back from the tool result) -> short final answer.
 */
const port = Number(process.env["STUB_PORT"] ?? 4399);

function toolCalls(calls: Array<{ name: string; arguments: unknown }>) {
  return Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: calls.map((c, i) => ({
            id: `stub_call_${i}`,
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

const FINAL_MARKDOWN = [
  "## Done",
  "",
  "The command ran and printed **outside-ok**.",
  "",
  "```ts",
  "const answer = 42;",
  "console.log(answer);",
  "```",
].join("\n");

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
    const messages = body.messages ?? [];
    const toolResults = messages.filter((m) => m.role === "tool");
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const taskText = lastUser?.content ?? "";
    const toolResultFor = (name: string) =>
      toolResults.find((m) => m.name === name);

    if (taskText.includes("update hello")) {
      const proposal = toolResultFor("propose_file_edit");
      if (!proposal) {
        return toolCalls([
          {
            name: "propose_file_edit",
            arguments: { path: "hello.txt", newContent: "hello world\nsecond line\n" },
          },
        ]);
      }
      if (!toolResultFor("apply_file_edit")) {
        let proposalId = "";
        try {
          const parsed = JSON.parse(proposal.content ?? "{}") as {
            data?: { proposalId?: string };
          };
          proposalId = parsed.data?.proposalId ?? "";
        } catch {
          proposalId = "";
        }
        return toolCalls([{ name: "apply_file_edit", arguments: { proposalId } }]);
      }
      return text("Edited hello.txt — both lines are in.");
    }

    // Scenario A (default): outside-path command, then Markdown final.
    if (!toolResultFor("run_command")) {
      return toolCalls([
        {
          name: "run_command",
          arguments: {
            command: "node",
            args: ["-e", "console.log('outside-ok')", "/etc/hostname"],
          },
        },
      ]);
    }
    return text(FINAL_MARKDOWN);
  },
});

console.log(`stub provider listening on ${port}`);
