/**
 * UI-level regression test for the v1.0.1 Settings bug (v1.1):
 * start a run that asks for approval, click into Settings, click Back,
 * and prove the transcript is intact, the approval card is back, and
 * the run can be approved to completion. Also captures the release
 * screenshots (markdown + highlighted code, expanded edit diff,
 * command palette, the re-attach state).
 *
 * Run:  bun run build:ui && node ui-tests/reattach.mjs
 * Uses the Playwright install from the local animation kit.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const shotsDir = process.env["SHOTS_DIR"] ?? join(repo, "..", "forgeagent-tauri-shots");
const require = createRequire(join(repo, "ui-tests", "noop.js"));
const { chromium } = require(
  "/home/hatch/workspace/claude-animation-skills/kit/node_modules/playwright",
);

const SERVER_PORT = 4199;
const STUB_PORT = 4399;
const base = `http://127.0.0.1:${SERVER_PORT}`;

const failures = [];
function check(name, ok) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failures.push(name);
}

function startProc(cmd, args, env, label) {
  const proc = spawn(cmd, args, {
    cwd: repo,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => process.stdout.write(`[${label}] ${d}`));
  proc.stderr.on("data", (d) => process.stdout.write(`[${label}!] ${d}`));
  return proc;
}

async function waitHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${url}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

const tmp = mkdtempSync(join(tmpdir(), "forgeagent-ui-test-"));
const wsDir = join(tmp, "project");
await import("node:fs").then((fs) => fs.mkdirSync(wsDir, { recursive: true }));
writeFileSync(join(wsDir, "hello.txt"), "hello world\n", "utf8");

const stub = startProc("bun", ["run", "ui-tests/stub-provider.ts"], { STUB_PORT: String(STUB_PORT) }, "stub");
const server = startProc("bun", ["run", "src/server/main.ts"], {
  FORGEAGENT_PORT: String(SERVER_PORT),
  FORGEAGENT_DB: join(tmp, "ui-test.sqlite"),
  FORGEAGENT_PROVIDER_URL: `http://127.0.0.1:${STUB_PORT}/v1`,
  FORGEAGENT_MODEL: "stub-model",
  FORGEAGENT_SKILLS_DIR: join(repo, "skills"),
}, "server");

let browser;
try {
  await waitHttp(`${base}/api/health`);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (err) => console.log(`[pageerror] ${err.message}`));

  // Not networkidle: the app holds a permanent SSE stream open.
  await page.goto(base, { waitUntil: "load" });
  await page.getByPlaceholder("/path/to/your/project").fill(wsDir);
  await page.getByRole("button", { name: "Open project" }).click();
  const composer = page.getByPlaceholder(/Describe the task/);
  await composer.waitFor({ state: "visible", timeout: 15000 });
  check("workspace opens with a composer", true);

  // --- Scenario A: approval, Settings -> Back, approve, Markdown -----
  await composer.fill("read the hostname file");
  await composer.press("Enter");
  await page.getByText("Approval needed").waitFor({ state: "visible", timeout: 20000 });
  check("approval card appears for the outside-path command", true);
  const stopVisible = await page.getByRole("button", { name: "Stop" }).isVisible().catch(() => false);
  check("composer stays in running state while the run is parked", stopVisible);

  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.getByRole("button", { name: "Providers" }).waitFor({ state: "visible", timeout: 10000 });
  check("settings opens mid-run", true);

  await page.getByRole("button", { name: "← Back" }).click();
  await page.getByText("Approval needed").waitFor({ state: "visible", timeout: 10000 });
  check("approval card is back after Settings -> Back", true);
  const transcriptText = await page.locator("body").innerText();
  check("transcript (task + tool row) survived navigation", transcriptText.includes("read the hostname file") && transcriptText.includes("run_command"));
  await page.screenshot({ path: join(shotsDir, "workspace-reattach.png") });

  await page.getByRole("button", { name: "Approve" }).click();
  // Wait for the final answer itself (its Markdown code block), not
  // just the command output — the tool row prints "outside-ok" first.
  await page.waitForSelector(".md-pre code.hljs", { state: "visible", timeout: 30000 });
  check("run completes after approval", true);
  const codeInfo = await page.evaluate(() => {
    const code = document.querySelector(".md-pre code.hljs");
    return {
      hasCode: !!code,
      highlighted: !!document.querySelector(".md-pre code .hljs-keyword, .md-pre code .hljs-number"),
      text: code?.textContent ?? "",
    };
  });
  check("final answer renders as Markdown with a code block", codeInfo.hasCode && codeInfo.text.includes("const answer = 42"));
  check("code block is syntax-highlighted", codeInfo.highlighted);
  await page.screenshot({ path: join(shotsDir, "workspace-markdown.png") });

  // --- Scenario B: edit diff ------------------------------------------
  await composer.fill("update hello");
  await composer.press("Enter");
  await page.getByText("Edited hello.txt").waitFor({ state: "visible", timeout: 30000 });
  check("edit run completes", true);
  const diffInfo = await page.evaluate(() => {
    const body = document.body.innerText;
    return {
      hasDiff: body.includes("+second line") || body.includes("second line"),
      hasPropose: body.includes("propose_file_edit"),
    };
  });
  check("propose_file_edit row renders its diff", diffInfo.hasPropose && diffInfo.hasDiff);
  // Make sure the diff row is expanded for the screenshot.
  const proposeRow = page.locator("div", { hasText: "propose_file_edit" }).last();
  await proposeRow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shotsDir, "tool-edit-diff.png") });

  // --- Command palette --------------------------------------------------
  await page.keyboard.press("Control+k");
  const paletteInput = page.getByPlaceholder("Type a session, command, or action…");
  await paletteInput.waitFor({ state: "visible", timeout: 5000 });
  await paletteInput.fill("settings");
  await page.getByText("Open settings").waitFor({ state: "visible", timeout: 5000 });
  check("command palette opens and fuzzy-matches actions", true);
  await page.screenshot({ path: join(shotsDir, "command-palette.png") });
  await page.keyboard.press("Escape");

  await browser.close();
} catch (err) {
  check(`harness completed without exception (${err.message})`, false);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  server.kill("SIGTERM");
  stub.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n${failures.length} check(s) FAILED`);
  process.exit(1);
}
console.log("\nAll UI re-attach checks passed.");
