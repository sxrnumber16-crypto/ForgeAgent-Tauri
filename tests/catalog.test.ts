import { describe, expect, test } from "bun:test";
import { PROVIDER_PRESETS } from "../src/providers/catalog.js";

describe("provider catalog (v1.7 parity)", () => {
  test("ships exactly 23 presets", () => {
    expect(PROVIDER_PRESETS.length).toBe(23);
  });

  test("ids are unique and well-formed", () => {
    const ids = PROVIDER_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
  });

  test("every preset has a name and an http(s) base URL", () => {
    for (const p of PROVIDER_PRESETS) {
      expect(p.name.length).toBeGreaterThan(0);
      expect(p.baseUrl).toMatch(/^https?:\/\//);
      expect(p.baseUrl.endsWith("/")).toBe(false);
    }
  });

  test("the well-known endpoints are the verified ones", () => {
    const byId = new Map(PROVIDER_PRESETS.map((p) => [p.id, p]));
    expect(byId.get("openai")?.baseUrl).toBe("https://api.openai.com/v1");
    expect(byId.get("anthropic")?.baseUrl).toBe("https://api.anthropic.com/v1");
    expect(byId.get("openrouter")?.baseUrl).toBe("https://openrouter.ai/api/v1");
    expect(byId.get("groq")?.baseUrl).toBe("https://api.groq.com/openai/v1");
    expect(byId.get("deepseek")?.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(byId.get("ollama")?.baseUrl).toBe("http://localhost:11434/v1");
    expect(byId.get("lmstudio")?.baseUrl).toBe("http://localhost:1234/v1");
  });

  test("local presets do not require a key; hosted ones do", () => {
    const byId = new Map(PROVIDER_PRESETS.map((p) => [p.id, p]));
    expect(byId.get("ollama")?.requiresKey).toBe(false);
    expect(byId.get("lmstudio")?.requiresKey).toBe(false);
    expect(byId.get("openai")?.requiresKey).toBe(true);
    expect(byId.get("anthropic")?.requiresKey).toBe(true);
  });
});
