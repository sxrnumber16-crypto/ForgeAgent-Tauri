/**
 * v1.2 screenshot run: drives the real UI (stub provider + server)
 * through the screens that mirror the owner's reference screenshots
 * and captures them at 1280x800 into ~/workspace/forgeagent-tauri-shots:
 *
 *   home.png · session-empty.png · composer-model-picker.png ·
 *   session-activity.png · settings-preferences.png ·
 *   settings-providers.png · connect-modal.png · settings-extensions.png
 *
 * Run:  bun run build:ui && node ui-tests/shots.mjs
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

const SERVER_PORT = 4201;
const STUB_PORT = 4401;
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

const tmp = mkdtempSync(join(tmpdir(), "forgeagent-shots-"));
const wsDir = join(tmp, "atelier-app");
mkdirSync(wsDir, { recursive: true });
writeFileSync(join(wsDir, "hello.txt"), "hello world\n", "utf8");
writeFileSync(join(wsDir, "README.md"), "# atelier-app\n", "utf8");

const stub = startProc("bun", ["run", "ui-tests/shots-stub.ts"], { STUB_PORT: String(STUB_PORT) }, "stub");
const server = startProc("bun", ["run", "src/server/main.ts"], {
  FORGEAGENT_PORT: String(SERVER_PORT),
  FORGEAGENT_DB: join(tmp, "shots.sqlite"),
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

  // Seed: a workspace (recent + session) and two provider profiles.
  await rpc("workspace:openPath", { path: wsDir });
  const profiles = [
    {
      id: "p_shots_openai",
      name: "OpenAI",
      // Points at the local stub so the screenshot run can execute;
      // the profile anatomy (chip, counts, key) is what is on show.
      baseUrl: `http://127.0.0.1:${STUB_PORT}/v1`,
      models: [
        { id: "gpt-5.1", enabled: true },
        { id: "gpt-5.1-mini", enabled: true },
        { id: "o4-mini", enabled: false },
      ],
      scannedAt: new Date().toISOString(),
      presetId: "openai",
    },
    {
      id: "p_shots_ollama",
      name: "Ollama",
      baseUrl: "http://localhost:11434/v1",
      models: [{ id: "llama3.3", enabled: true }],
      scannedAt: new Date().toISOString(),
      presetId: "ollama",
    },
  ];
  await rpc("settings:set", { "provider.profiles": JSON.stringify(profiles) });
  await rpc("provider:setProfileApiKey", { profileId: "p_shots_openai", apiKey: "sk-shots-demo" });
  await rpc("settings:set", {
    "provider.activeProfileId": "p_shots_openai",
    "provider.baseUrl": `http://127.0.0.1:${STUB_PORT}/v1`,
    "provider.model": "gpt-5.1",
  });

  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (err) => console.log(`[pageerror] ${err.message}`));
  await page.goto(base, { waitUntil: "load" });

  // The app auto-opens the seeded workspace: empty session hero.
  const composer = page.getByPlaceholder(/Ask anything/);
  await composer.waitFor({ state: "visible", timeout: 15000 });
  await page.waitForTimeout(600);
  await shot(page, "session-empty.png");

  // Model picker open (hero composer: the menu opens downward).
  await page.getByRole("button", { name: /gpt-5\.1/ }).first().click();
  await page.getByText("Manage models").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(300);
  await shot(page, "composer-model-picker.png");
  await page.mouse.click(8, 8); // backdrop closes the menu

  // Skill drill run -> activity transcript with the group expanded.
  await composer.fill("skill drill");
  await composer.press("Enter");
  // Poll: approve if the run parks on an approval card, else wait out.
  const done = page.getByText("Skill drill complete");
  const approval = page.getByText("Approval needed");
  const deadline = Date.now() + 30000;
  for (;;) {
    if (await done.isVisible().catch(() => false)) break;
    if (await approval.isVisible().catch(() => false)) {
      await page.getByRole("button", { name: "Approve" }).click();
    }
    if (Date.now() > deadline) throw new Error("skill drill run did not finish in 30s");
    await page.waitForTimeout(300);
  }
  await page.getByText(/Used 2 Skill/).click();
  await page.getByText("Unable to load skill no-such-skill").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(400);
  await shot(page, "session-activity.png");

  // Home with the project + session listed.
  await page.getByTitle("Home").click();
  await page.getByText("Recent sessions").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(500);
  await shot(page, "home.png");

  // Settings: Preferences (default page).
  await page.getByRole("button", { name: "Settings" }).first().click();
  await page.getByText("Auto-accept permissions").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(400);
  await shot(page, "settings-preferences.png");

  // Settings: Providers (connected + popular).
  await page.getByRole("button", { name: "Providers" }).click();
  await page.getByText("Connected providers").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(400);
  await shot(page, "settings-providers.png");

  // Connect modal.
  await page.getByRole("button", { name: "+ Add provider" }).click();
  await page.getByText("Custom OpenAI-compatible provider").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(300);
  await shot(page, "connect-modal.png");
  await page.keyboard.press("Escape");
  await page.mouse.click(8, 8);

  // Settings: Extensions (MCPs tab).
  await page.getByRole("button", { name: "Extensions" }).click();
  await page.getByText("Available to all projects").waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(400);
  await shot(page, "settings-extensions.png");

  await browser.close();
  console.log("\nAll screenshots captured.");
} finally {
  if (browser) await browser.close().catch(() => undefined);
  server.kill("SIGTERM");
  stub.kill("SIGTERM");
  rmSync(tmp, { recursive: true, force: true });
}
