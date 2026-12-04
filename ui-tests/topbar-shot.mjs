/**
 * Integrated title-bar screenshot + session-tab close checks: drives
 * the real UI (stub provider + server) into the workspace view and
 * captures the slim integrated top strip into
 * ~/workspace/forgeagent-tauri-shots/topbar-after.png. Also verifies
 * the tab × behaviour: closing a tab hides it from the strip while
 * the session itself survives server-side (still listed afterwards).
 *
 * Run:  bun run build:ui && node ui-tests/topbar-shot.mjs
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

const SERVER_PORT = 4204;
const STUB_PORT = 4404;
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

const tmp = mkdtempSync(join(tmpdir(), "forgeagent-topbar-"));
const wsDir = join(tmp, "portfolio");
mkdirSync(wsDir, { recursive: true });
writeFileSync(join(wsDir, "README.md"), "# portfolio\n", "utf8");

const stub = startProc("bun", ["run", "ui-tests/plan-stub.ts"], { STUB_PORT: String(STUB_PORT) }, "stub");
const server = startProc("bun", ["run", "src/server/main.ts"], {
  FORGEAGENT_PORT: String(SERVER_PORT),
  FORGEAGENT_DB: join(tmp, "topbar.sqlite"),
  FORGEAGENT_PROVIDER_URL: `http://127.0.0.1:${STUB_PORT}/v1`,
  FORGEAGENT_MODEL: "stub-model",
  FORGEAGENT_SKILLS_DIR: join(repo, "skills"),
}, "server");

let browser;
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
  await page.getByText("Portfolio page created and verified").waitFor({ state: "visible", timeout: 20000 });

  // A second session so the strip shows two tabs.
  await page.getByTitle("New session").click();
  await page.waitForTimeout(600);

  const tabs = page.locator("[data-tauri-drag-region] div[role='button']");
  const tabCount = await tabs.count();
  console.log(`tabs in strip: ${tabCount}`);
  if (tabCount < 2) throw new Error("expected two session tabs in the strip");

  // Browser fallback: no window-control buttons outside Tauri.
  const winBtns = await page.getByTitle("Minimize").count();
  if (winBtns !== 0) throw new Error("window controls must not render in a plain browser");

  // Park the mouse away from the strip so the shot shows the resting
  // state (the inactive tab's × stays hidden until hover).
  await page.mouse.move(900, 400);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shotsDir, "topbar-after.png") });
  console.log("shot  topbar-after.png");

  // Close the ACTIVE (second) tab via its ×: the strip drops to one
  // tab, the view activates the neighbour, and the closed session
  // still exists server-side.
  const before = await rpc("sessions:list");
  await page.getByLabel("Close tab").last().click();
  await page.waitForTimeout(600);
  const after = await rpc("sessions:list");
  const tabsAfter = await page.locator("[data-tauri-drag-region] div[role='button']").count();
  console.log(`tabs after close: ${tabsAfter}; sessions before/after: ${before.length}/${after.length}`);
  if (tabsAfter !== tabCount - 1) throw new Error("closing a tab did not remove it from the strip");
  if (after.length !== before.length) throw new Error("closing a tab must not delete the session");

  await browser.close();
  console.log("\nTop bar screenshot + tab-close checks passed.");
} finally {
  if (browser) await browser.close().catch(() => undefined);
  server.kill("SIGTERM");
  stub.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
}
