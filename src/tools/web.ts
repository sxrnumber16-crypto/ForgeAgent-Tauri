import { z } from "zod";
import { networkApprovalPolicy } from "../agent/approval-policy.js";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import type { Tool, ToolContext } from "./types.js";

/**
 * Web tools (v1.4): web_fetch (#17) and web_search (#18). Both belong to
 * the NETWORK approval category: leaving the machine asks first under
 * the smart approval policy (like installs and publishing), and Strict
 * mode asks as it does for everything gated. Responses are hard-capped
 * (512 KB, 15 s) and HTML is reduced to readable text — raw markup,
 * scripts and styles never reach the model. Failures are typed
 * NETWORK_ERROR results, never silent empty successes.
 */

const USER_AGENT = "ForgeAgent/1.5 (+local-first coding agent)";

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number(dec)));
}

/** Reduces an HTML document to readable plain text. */
export function htmlToText(html: string): string {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const withBreaks = withoutScripts
    .replace(/<\/(p|div|section|article|header|footer|li|tr|h[1-6]|blockquote|pre)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ");
  const text = decodeEntities(withBreaks.replace(/<[^>]+>/g, " "));
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line, i, arr) => line !== "" || (i > 0 && arr[i - 1] !== ""))
    .join("\n")
    .trim();
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Unwraps a DuckDuckGo redirect href (//duckduckgo.com/l/?uddg=…) to the real URL. */
export function unwrapDdgHref(href: string): string {
  try {
    const u = new URL(href.startsWith("//") ? `https:${href}` : href);
    const uddg = u.searchParams.get("uddg");
    if (uddg) return uddg;
    return u.toString();
  } catch {
    return href;
  }
}

/**
 * Parses the DuckDuckGo HTML endpoint's results page: result anchors
 * (class result__a) in document order, paired with snippet anchors
 * (class result__snippet) in the same order.
 */
export function parseDdgResults(html: string, max = LIMITS.maxWebSearchResults): WebSearchResult[] {
  const anchors: Array<{ href: string; title: string }> = [];
  const anchorRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  const hrefRe = /href="([^"]+)"/i;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html)) !== null) {
    const tag = m[0].slice(0, m[0].indexOf(">") + 1);
    const href = hrefRe.exec(tag)?.[1] ?? "";
    const title = htmlToText(m[1] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (href && title) anchors.push({ href, title });
    if (anchors.length >= max) break;
  }
  const snippets: string[] = [];
  const snippetRe = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = snippetRe.exec(html)) !== null) {
    snippets.push(
      htmlToText(m[1] ?? "")
        .replace(/\s+/g, " ")
        .trim(),
    );
    if (snippets.length >= max) break;
  }
  return anchors.map((a, i) => ({
    title: a.title,
    url: unwrapDdgHref(decodeEntities(a.href)),
    snippet: snippets[i] ?? "",
  }));
}

/** Reads a response body with a hard byte cap; keeps draining nothing beyond it. */
async function readCapped(
  res: Response,
  cap: number,
): Promise<{ text: string; bytes: number; truncated: boolean }> {
  if (!res.body) {
    const text = await res.text();
    const bytes = Buffer.byteLength(text, "utf8");
    return { text: text.slice(0, cap), bytes, truncated: bytes > cap };
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let kept = 0;
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (kept < cap) {
      const room = cap - kept;
      const slice = value.length > room ? value.subarray(0, room) : value;
      chunks.push(Buffer.from(slice));
      kept += slice.length;
      if (value.length > room) truncated = true;
    } else {
      truncated = true;
    }
    if (total > cap * 4) {
      // The peer is streaming far past the cap; stop reading entirely.
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return { text: Buffer.concat(chunks, kept).toString("utf8"), bytes: total, truncated };
}

async function fetchWithTimeout(
  ctx: ToolContext,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.webTimeoutMs);
  const onAbort = () => controller.abort();
  if (ctx.signal) {
    if (ctx.signal.aborted) controller.abort();
    else ctx.signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: "follow",
      headers: { "user-agent": USER_AGENT, ...(init.headers ?? {}) },
    });
  } catch (err) {
    if (ctx.signal?.aborted) {
      throw new ForgeError("ABORTED", `Request to ${url} was cancelled.`);
    }
    const timedOut = controller.signal.aborted;
    throw new ForgeError(
      "NETWORK_ERROR",
      timedOut
        ? `Request to ${url} timed out after ${LIMITS.webTimeoutMs} ms.`
        : `Request to ${url} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * The NETWORK-category approval gate shared by both web tools. Records
 * the decision (asked/granted/denied) in the audit trail, exactly like
 * run_command records its policy decisions.
 */
async function gateNetwork(ctx: ToolContext, tool: string, summary: string): Promise<void> {
  const outcome = networkApprovalPolicy({ strict: ctx.policy?.strictApprovals ?? false });
  if (!outcome.needsApproval) return;
  const approved = await ctx.approvals({
    tool,
    kind: "network",
    summary,
    detail: `Approval required: ${outcome.reasons.join("; ")}`,
  });
  ctx.store.recordAudit({
    sessionId: ctx.sessionId,
    kind: "approval",
    tool,
    summary: approved ? `Approved network access: ${summary}` : `Denied network access: ${summary}`,
    ok: approved,
    detail: { decision: "user", granted: approved, policy: outcome.reasons, category: "network" },
  });
  if (!approved) {
    throw new ForgeError(
      "APPROVAL_DENIED",
      `The user did not approve network access for ${tool}. Nothing was fetched.`,
    );
  }
}

const fetchSchema = z
  .object({ url: z.string().min(1).max(4000) })
  .strict()
  .superRefine((v, c) => {
    let u: URL;
    try {
      u = new URL(v.url);
    } catch {
      c.addIssue({ code: "custom", message: "url must be a valid absolute URL" });
      return;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      c.addIssue({ code: "custom", message: "only http:// and https:// URLs can be fetched" });
    }
  });

type FetchInput = z.infer<typeof fetchSchema>;

export const webFetchTool: Tool<FetchInput, unknown> = {
  name: "web_fetch",
  description:
    "Fetch a web page (GET, http/https only) and return its readable text: HTML is reduced to text, scripts/styles dropped, body capped at 512 KB, 15 s timeout. Network access asks the user for approval first (network category).",
  risk: "read",
  schema: fetchSchema,
  parameters: {
    type: "object",
    properties: { url: { type: "string", description: "Absolute http(s) URL to fetch" } },
    required: ["url"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    await gateNetwork(ctx, "web_fetch", `Fetch web page: ${input.url}`);
    const res = await fetchWithTimeout(ctx, input.url);
    const capped = await readCapped(res, LIMITS.maxWebFetchBytes);
    const contentType = res.headers.get("content-type") ?? "";
    const isHtml = /text\/html|application\/xhtml/i.test(contentType);
    const text = isHtml ? htmlToText(capped.text) : capped.text;
    return {
      url: input.url,
      finalUrl: res.url || input.url,
      status: res.status,
      contentType,
      text,
      truncated: capped.truncated,
      bytes: capped.bytes,
    };
  },
};

const searchSchema = z.object({ query: z.string().min(1).max(500) }).strict();

type SearchInput = z.infer<typeof searchSchema>;

export const webSearchTool: Tool<SearchInput, unknown> = {
  name: "web_search",
  description:
    "Search the web via DuckDuckGo's HTML endpoint and return the top results (title, URL, snippet, at most 8). Network access asks the user for approval first (network category). If DuckDuckGo blocks the request, the failure is returned as a typed NETWORK_ERROR.",
  risk: "read",
  schema: searchSchema,
  parameters: {
    type: "object",
    properties: { query: { type: "string", description: "Search query" } },
    required: ["query"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    await gateNetwork(ctx, "web_search", `Web search: ${input.query}`);
    // The search endpoint defaults to DuckDuckGo's HTML endpoint; the
    // FORGEAGENT_SEARCH_URL environment variable can point it at a
    // mirror (and is how the test-suite runs it against a local stub).
    const base = process.env["FORGEAGENT_SEARCH_URL"] ?? "https://html.duckduckgo.com/html/";
    const url = `${base}?q=${encodeURIComponent(input.query)}`;
    const res = await fetchWithTimeout(ctx, url, {
      headers: { accept: "text/html" },
    });
    if (!res.ok) {
      throw new ForgeError(
        "NETWORK_ERROR",
        `DuckDuckGo search request was blocked or failed (HTTP ${res.status}). No results were returned.`,
      );
    }
    const capped = await readCapped(res, LIMITS.maxWebFetchBytes);
    const results = parseDdgResults(capped.text);
    if (results.length === 0) {
      throw new ForgeError(
        "NETWORK_ERROR",
        "DuckDuckGo returned a page with no parseable results (it may be blocking automated requests). No results were returned.",
      );
    }
    return { query: input.query, results };
  },
};
