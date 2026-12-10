// Product understanding context: from a company name and/or URL, read the official site
// (several pages, robots.txt checked) and credible third-party sources (Exa news and reviews, HN, GDELT).
import { http, robotsAllowed } from "./http";
import { htmlToText, normalizeDomain, sanitizeUntrusted } from "./text";
import type { ProductSource, SourceId } from "./types";

export interface ContextDoc extends ProductSource {
  text: string;
}

type Say = (stage: string, msg: string, level?: "info" | "warn" | "error") => void;

const EXTRA_PATHS = ["/product", "/pricing", "/customers", "/about"];

interface ExaResult { url: string; title?: string; publishedDate?: string; text?: string }

async function exaSearch(body: Record<string, unknown>): Promise<ExaResult[]> {
  const r = await http<{ results: ExaResult[] }>("https://api.exa.ai/search", {
    method: "POST",
    headers: { "x-api-key": (process.env.EXA_API_KEY ?? "").trim().replace(/^["']+|["']+$/g, "") },
    body: { type: "auto", numResults: 6, contents: { text: { maxCharacters: 1200 } }, ...body },
  });
  return r.results ?? [];
}

/** Resolve the vendor's official website from its name. */
export async function resolveOfficialUrl(name: string, hint: string | undefined, say: Say): Promise<string | undefined> {
  if (process.env.EXA_API_KEY) {
    try {
      const res = await exaSearch({ query: `${name} ${hint ?? ""} official website`.trim(), numResults: 5, category: "company" });
      const tokens = name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length > 2);
      const hit = res.find((r) => {
        const d = normalizeDomain(r.url) ?? "";
        return tokens.some((t) => d.includes(t));
      }) ?? res[0];
      if (hit) {
        const d = normalizeDomain(hit.url);
        if (d) {
          say("understand", `Resolved "${name}" to https://${d} (Exa company search)`);
          return `https://${d}`;
        }
      }
    } catch (e) {
      say("understand", `Exa could not resolve the official site: ${(e as Error).message}`, "warn");
    }
  }
  // Fallback: try the obvious domain and accept it only if the page mentions the name
  const guess = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const tld of ["com", "io", "ai", "co"]) {
    const url = `https://${guess}.${tld}`;
    try {
      const html = await http<string>(url, { as: "text", timeoutMs: 6000 });
      if (html.toLowerCase().includes(name.toLowerCase().split(" ")[0])) {
        say("understand", `Resolved "${name}" to ${url} (domain guess confirmed by page content)`, "warn");
        return url;
      }
    } catch { /* try next */ }
  }
  say("understand", `Could not find an official website for "${name}"`, "warn");
  return undefined;
}

export async function gatherContext(args: { name?: string; url?: string; description?: string }, say: Say): Promise<{ officialUrl?: string; docs: ContextDoc[] }> {
  const docs: ContextDoc[] = [];
  let n = 0;
  const add = (d: Omit<ContextDoc, "id">) => {
    if (docs.some((x) => x.url === d.url) || !d.text.trim()) return;
    docs.push({ ...d, id: `s${++n}` });
  };

  let officialUrl = args.url ? (/^https?:\/\//.test(args.url) ? args.url : `https://${args.url}`) : undefined;
  if (!officialUrl && args.name) officialUrl = await resolveOfficialUrl(args.name, args.description, say);
  const officialDomain = normalizeDomain(officialUrl);

  // ---- official pages ----
  if (officialUrl) {
    const origin = new URL(officialUrl).origin;
    const pages = [officialUrl, ...EXTRA_PATHS.map((p) => origin + p)];
    let read = 0;
    for (const url of pages) {
      if (read >= 4) break;
      try {
        if (!(await robotsAllowed(url))) { say("understand", `robots.txt disallows ${url}; skipped`, "warn"); continue; }
        const html = await http<string>(url, { as: "text", timeoutMs: 9000 });
        const text = htmlToText(html, url === officialUrl ? 5000 : 2500);
        const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? url).trim().slice(0, 120);
        add({ url, title: sanitizeUntrusted(title, 120), kind: "official", origin: "website", text });
        read++;
      } catch { /* page missing */ }
    }
    say("understand", `Read ${read} official page${read === 1 ? "" : "s"} from ${origin}`);
  }

  // ---- credible third-party sources ----
  const name = args.name || (officialDomain ? officialDomain.split(".")[0] : undefined);
  if (name) {
    let third = 0;
    if (process.env.EXA_API_KEY) {
      for (const q of [
        { query: `${name} ${officialDomain ?? ""} product review what it does`, category: undefined },
        { query: `${name} ${officialDomain ?? ""}`, category: "news" },
      ]) {
        try {
          const res = await exaSearch({ query: q.query, ...(q.category ? { category: q.category } : {}), ...(officialDomain ? { excludeDomains: [officialDomain] } : {}) });
          for (const r of res.slice(0, 4)) {
            add({ url: r.url, title: sanitizeUntrusted(r.title ?? r.url, 160), kind: "third_party", origin: "exa", text: sanitizeUntrusted(r.text ?? "", 1200) });
            third++;
          }
        } catch (e) {
          say("understand", `Exa third-party search failed: ${(e as Error).message}`, "warn");
        }
      }
    }
    try {
      const hn = await http<{ hits: { objectID: string; title?: string; story_text?: string; url?: string }[] }>(
        `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(`"${name}"`)}&tags=story&hitsPerPage=4`);
      for (const h of hn.hits.filter((x) => x.title)) {
        add({ url: `https://news.ycombinator.com/item?id=${h.objectID}`, title: sanitizeUntrusted(h.title ?? "", 160), kind: "third_party", origin: "hn" as SourceId, text: sanitizeUntrusted(`${h.title}. ${h.story_text ?? ""}`, 600) });
        third++;
      }
    } catch { /* optional */ }
    say("understand", `Collected ${third} third-party source${third === 1 ? "" : "s"} about ${name}`);
  }

  if (args.description?.trim()) add({ url: "user-input", title: "Description given by the user", kind: "official", origin: "website", text: args.description.trim() });
  return { officialUrl, docs };
}
