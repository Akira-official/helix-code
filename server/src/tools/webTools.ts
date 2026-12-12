import type { ToolDef } from "../types.js";
import { loadConfig } from "../store/config.js";

function htmlToText(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const webFetch: ToolDef<{ url: string; format?: "text" | "raw" }> = {
  name: "web_fetch",
  description: "Fetch a URL and return its readable text (or raw body). Use for docs, changelogs, API references and JSON endpoints.",
  parameters: {
    type: "object",
    properties: { url: { type: "string" }, format: { type: "string", enum: ["text", "raw"] } },
    required: ["url"],
  },
  summarize: (i) => `Fetch ${(() => { try { return new URL(i.url).hostname; } catch { return i.url; } })()}`,
  async run(input, ctx) {
    const res = await fetch(input.url, {
      signal: ctx.signal,
      headers: { "user-agent": "Mozilla/5.0 (compatible; HelixHarness/0.1)", accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
      redirect: "follow",
    });
    const type = res.headers.get("content-type") ?? "";
    const body = await res.text();
    const text = input.format === "raw" || !/html/i.test(type) ? body : htmlToText(body);
    const clipped = text.slice(0, 120_000);
    return {
      output: `${res.status} ${input.url} (${type.split(";")[0]})\n\n${clipped}${text.length > clipped.length ? "\n\n[truncated]" : ""}`,
      isError: !res.ok,
      detail: { kind: "web", url: input.url, status: res.status, bytes: body.length },
    };
  },
};

export const webSearch: ToolDef<{ query: string; count?: number }> = {
  name: "web_search",
  description: "Search the web. Use when you need current information — library versions, API changes, error messages you do not recognise.",
  parameters: {
    type: "object",
    properties: { query: { type: "string" }, count: { type: "number" } },
    required: ["query"],
  },
  summarize: (i) => `Search "${i.query}"`,
  async run(input, ctx) {
    const n = Math.min(input.count ?? 8, 15);

    // Brave if the user supplied a key — in Settings or in .env — otherwise a
    // keyless fallback that works but parses a scraped page.
    const brave = loadConfig().braveApiKey || process.env.BRAVE_API_KEY;
    if (brave) {
      const res = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(input.query)}&count=${n}`, {
        signal: ctx.signal,
        headers: { "x-subscription-token": brave, accept: "application/json" },
      });
      if (res.ok) {
        const j: any = await res.json();
        const rows = (j.web?.results ?? []).map((r: any, i: number) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${htmlToText(r.description || "")}`);
        return { output: rows.join("\n\n") || "No results.", detail: { kind: "search", engine: "brave", count: rows.length } };
      }
    }

    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      signal: ctx.signal,
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "Mozilla/5.0 (compatible; HelixHarness/0.1)" },
      body: new URLSearchParams({ q: input.query }).toString(),
    });
    const html = await res.text();
    const results: string[] = [];
    const re = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    let mm: RegExpExecArray | null;
    while ((mm = re.exec(html)) && results.length < n) {
      let url = mm[1];
      const un = /uddg=([^&]+)/.exec(url);
      if (un) url = decodeURIComponent(un[1]);
      results.push(`${results.length + 1}. ${htmlToText(mm[2])}\n   ${url}`);
    }
    return {
      output: results.length
        ? results.join("\n\n") + "\n\nUse web_fetch on the promising URLs for detail."
        : "No results parsed. Add a Brave Search key in Settings for a reliable backend.",
      detail: { kind: "search", engine: "duckduckgo", count: results.length },
    };
  },
};

export const webTools = [webFetch, webSearch];
