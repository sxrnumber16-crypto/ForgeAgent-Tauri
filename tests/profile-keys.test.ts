import { describe, expect, test } from "bun:test";
import { ForgeService } from "../src/service/service.js";
import { ForgeStore } from "../src/storage/db.js";
import { makeTempWorkspace } from "./helpers.js";

const SECRET_KEY = "sk-test-KEY-that-must-never-leak-1234567890";

function makeService(): { service: ForgeService; store: ForgeStore } {
  const store = new ForgeStore(":memory:");
  const service = new ForgeService({ store });
  return { service, store };
}

async function addProfile(service: ForgeService): Promise<string> {
  const profile = {
    id: "p_test",
    name: "Test Provider",
    baseUrl: "http://127.0.0.1:9/v1",
    models: [],
    scannedAt: null,
  };
  service.setSettings({ "provider.profiles": JSON.stringify([profile]) });
  return profile.id;
}

describe("per-profile API keys (v1.7 behaviour)", () => {
  test("a saved key shows only as hasApiKey — never as a value", async () => {
    const { service, store } = makeService();
    try {
      const id = await addProfile(service);
      const res = service.setProfileApiKey({ profileId: id, apiKey: SECRET_KEY });
      expect(res.apiKeySet).toBe(true);

      const view = service.getSettings();
      expect(view.profiles[0]?.hasApiKey).toBe(true);
      expect(JSON.stringify(view)).not.toContain(SECRET_KEY);
      // Not in the raw settings table under any key-shaped name either:
      expect(store.getSetting("provider.profiles") ?? "").not.toContain(SECRET_KEY);

      const removed = service.setProfileApiKey({ profileId: id, apiKey: null });
      expect(removed.apiKeySet).toBe(false);
      expect(service.getSettings().profiles[0]?.hasApiKey).toBe(false);
    } finally {
      store.close();
    }
  });

  test("the key never reaches the audit log or a session export", async () => {
    const { service, store } = makeService();
    const ws = await makeTempWorkspace({ "a.txt": "hello" });
    try {
      const id = await addProfile(service);
      service.setProfileApiKey({ profileId: id, apiKey: SECRET_KEY });
      await service.openWorkspacePath({ path: ws.root });
      const exported = await service.exportSession({ format: "json" });
      expect(exported.content).not.toContain(SECRET_KEY);
      const exportedMd = await service.exportSession({ format: "markdown" });
      expect(exportedMd.content).not.toContain(SECRET_KEY);
      const auditJson = JSON.stringify(store.listAuditRecent(100));
      expect(auditJson).not.toContain(SECRET_KEY);
    } finally {
      store.close();
      await ws.cleanup();
    }
  });

  test("scanProfile uses the saved key automatically (no key in the request)", async () => {
    const { service, store } = makeService();
    const seenAuth: { value: string | null } = { value: null };
    const stub = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/v1/models") {
          seenAuth.value = req.headers.get("authorization");
          if (seenAuth.value !== `Bearer ${SECRET_KEY}`) {
            return new Response("unauthorized", { status: 401 });
          }
          return Response.json({ data: [{ id: "model-a" }, { id: "model-b" }] });
        }
        return new Response("nope", { status: 404 });
      },
    });
    try {
      const id = await addProfile(service);
      service.setProfileApiKey({ profileId: id, apiKey: SECRET_KEY });
      // Point the profile at the stub, still without handing the key over again.
      const profiles = service.getSettings().profiles.map((p) => ({
        ...p,
        baseUrl: `http://127.0.0.1:${stub.port}/v1`,
      }));
      service.setSettings({ "provider.profiles": JSON.stringify(profiles) });
      const data = await service.scanProfile({ baseUrl: `http://127.0.0.1:${stub.port}/v1`, profileId: id });
      expect(data.models).toEqual(["model-a", "model-b"]);
      expect(seenAuth.value).toBe(`Bearer ${SECRET_KEY}`);
    } finally {
      stub.stop(true);
      store.close();
    }
  });

  test("settings:set refuses api-key-shaped keys outright", async () => {
    const { service, store } = makeService();
    try {
      expect(() => service.setSettings({ "provider.apiKey": SECRET_KEY })).toThrow();
      expect(() => service.setSettings({ api_key: SECRET_KEY })).toThrow();
    } finally {
      store.close();
    }
  });
});
