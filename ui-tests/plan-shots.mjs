/**
 * Plan-panel dropdown screenshots: drives the real UI (stub provider +
 * server) through a run that leaves a three-item plan on screen, then
 * captures the plan card expanded and collapsed into
 * ~/workspace/forgeagent-tauri-shots:
 *
 *   plan-expanded.png · plan-collapsed.png
 *
 * Run:  bun run build:ui && node ui-tests/plan-shots.mjs
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const shotsDir = process.env["SHOTS_DIR"] ?? join(repo, "..", "forgeagent-tauri-shots");
mkdirSync(shotsDir, { recursive: true });
const require = createRequire(join(repo, "ui-tests", "noop.js"));
const { chromium } = require(
  "/home/hatch/workspace/claude-animation-skills/kit/node_modules/playwright",
);

const SERVER_PORT = 4203;
const STUB_PORT = 4403;
const base = `http://127.0.0.1:${SERVER_PORT}`;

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

async function rpc(method, payload = {}) {
  const res = await fetch(`${base}/api/rpc/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  if (!body.ok) throw new Error(`${method}: ${body.error?.message ?? "RPC failed"}`);
  return body.data;
}

const tmp = mkdtempSync(join(tmpdir(), "forgeagent-plan-shots-"));
const wsDir = join(tmp, "portfolio");
mkdirSync(wsDir, { recursive: true });
writeFileSync(join(wsDir, "README.md"), "# portfolio\n", "utf8");

const stub = startProc("bun", ["run", "ui-tests/plan-stub.ts"], { STUB_PORT: String(STUB_PORT) }, "stub");
const server = startProc("bun", ["run", "src/server/main.ts"], {
  FORGEAGENT_PORT: String(SERVER_PORT),
  FORGEAGENT_DB: join(tmp, "plan-shots.sqlite"),
  FORGEAGENT_PROVIDER_URL: `http://127.0.0.1:${STUB_PORT}/v1`,
  FORGEAGENT_MODEL: "stub-model",
  FORGEAGENT_SKILLS_DIR: join(repo, "skills"),
}, "server");

let browser;
const shot = async (page, name) => {
  await page.screenshot({ path: join(shotsDir, name) });
  console.log(`shot  ${name}`);
};

try {
  await waitHttp(`${base}/api/health`);
  await rpc("workspace:openPath", { path: wsDir });

  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (err) => console.log(`[pageerror] ${err.message}`));
  await page.goto(base, { waitUntil: "load" });

  const composer = page.getByPlaceholder(/Ask anything/);
  await composer.waitFor({ state: "visible", timeout: 15000 });
  await composer.fill("make a professional portfolio for me named index.html");
  await composer.press("Enter");

  // The run finishes and the plan card stays on screen (mixed states).
  await page.getByText("Portfolio page created and verified").waitFor({ state: "visible", timeout: 20000 });
  await page.getByText("Verify the file is created and well-formed").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(500);
  await shot(page, "plan-expanded.png");

  // Collapse via the header chevron toggle (its title names the
  // action; a role/name match would hit the update_plan tool row
  // first): items hide, the one-line "n/total done" summary appears.
  await page.getByTitle("Collapse plan").click();
  await page.getByText("· 1/3 done").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(400);
  await shot(page, "plan-collapsed.png");

  // Expand again to prove the toggle is reversible.
  await page.getByTitle("Expand plan").click();
  await page.getByText("Verify the file is created and well-formed").waitFor({ state: "visible", timeout: 5000 });
  console.log("toggle round-trip OK");

  await browser.close();
  console.log("\nPlan screenshots captured.");
} finally {
  if (browser) await browser.close().catch(() => undefined);
  server.kill("SIGTERM");
  stub.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
}
