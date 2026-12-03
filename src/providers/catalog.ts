/**
 * Built-in provider catalog (v1.7). The usual AI providers, with their
 * OpenAI-compatible base URLs baked in, so adding one takes nothing but
 * an API key: pick the provider, paste the key once, and ForgeAgent
 * scans every model the endpoint reports. Local servers (LM Studio,
 * Ollama) need no key. Anything not listed here can still be added as a
 * free-form Custom provider (name + base URL + optional key) — the
 * catalog is a convenience, never a whitelist: ForgeAgent talks only to
 * the endpoint the user picked, exactly as before.
 *
 * Every entry is an OpenAI-compatible endpoint (some are a provider's
 * official compatibility layer over their native API — noted on the
 * entry). Base URLs verified against the providers' official docs on
 * 2026-12-03.
 */
export interface ProviderPreset {
  /** Stable catalog id (also recorded on profiles created from it). */
  id: string;
  /** Display name shown in the picker and on the profile. */
  name: string;
  /** OpenAI-compatible base URL, prefilled (still editable per profile). */
  baseUrl: string;
  /** True when the endpoint needs an API key; false for local servers. */
  requiresKey: boolean;
  /** Honest caveat shown in the picker (compatibility layer, scan limits…). */
  note?: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    requiresKey: true,
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    baseUrl: "https://api.anthropic.com/v1",
    requiresKey: true,
    note: "OpenAI-compatibility layer — Chat Completions only.",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    requiresKey: true,
    note: "OpenAI-compatibility layer (beta).",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    requiresKey: true,
  },
  {
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    requiresKey: true,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    requiresKey: true,
  },
  {
    id: "mistral",
    name: "Mistral AI",
    baseUrl: "https://api.mistral.ai/v1",
    requiresKey: true,
  },
  {
    id: "xai",
    name: "xAI (Grok)",
    baseUrl: "https://api.x.ai/v1",
    requiresKey: true,
  },
  {
    id: "together",
    name: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    requiresKey: true,
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    requiresKey: true,
  },
  {
    id: "perplexity",
    name: "Perplexity",
    baseUrl: "https://api.perplexity.ai",
    requiresKey: true,
    note: "May not expose a model-list endpoint — if the scan fails, ForgeAgent says so instead of inventing models.",
  },
  {
    id: "cohere",
    name: "Cohere",
    baseUrl: "https://api.cohere.ai/compatibility/v1",
    requiresKey: true,
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    requiresKey: true,
  },
  {
    id: "cerebras",
    name: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    requiresKey: true,
  },
  {
    id: "sambanova",
    name: "SambaNova",
    baseUrl: "https://api.sambanova.ai/v1",
    requiresKey: true,
    note: "The model list may not be exposed by the endpoint — a failed scan is reported honestly.",
  },
  {
    id: "moonshot",
    name: "Moonshot (Kimi)",
    baseUrl: "https://api.moonshot.ai/v1",
    requiresKey: true,
  },
  {
    id: "qwen",
    name: "Alibaba Qwen (DashScope)",
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    requiresKey: true,
    note: "The model list may not be exposed by the endpoint — a failed scan is reported honestly.",
  },
  {
    id: "deepinfra",
    name: "DeepInfra",
    baseUrl: "https://api.deepinfra.com/v1/openai",
    requiresKey: true,
  },
  {
    id: "zai",
    name: "Z.ai (GLM)",
    baseUrl: "https://api.z.ai/api/paas/v4",
    requiresKey: true,
  },
  {
    id: "novita",
    name: "Novita AI",
    baseUrl: "https://api.novita.ai/openai",
    requiresKey: true,
  },
  {
    id: "hyperbolic",
    name: "Hyperbolic",
    baseUrl: "https://api.hyperbolic.xyz/v1",
    requiresKey: true,
  },
  {
    id: "lmstudio",
    name: "LM Studio (local)",
    baseUrl: "http://localhost:1234/v1",
    requiresKey: false,
  },
  {
    id: "ollama",
    name: "Ollama (local)",
    baseUrl: "http://localhost:11434/v1",
    requiresKey: false,
  },
];

/** Looks a preset up by its catalog id. */
export function findProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}
