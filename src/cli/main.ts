import { runCli } from "./cli.js";

process.exitCode = await runCli(process.argv.slice(2));
// Exit explicitly: a CLI invocation is finished when its command is.
// (Letting the event loop drain instead would linger on the SSE
// heartbeat of the in-process server long after the result printed.)
process.exit(process.exitCode ?? 0);
