import { http } from "../http";
import { sanitizeUntrusted } from "../text";
import type { RawEvent } from "../types";
import { evId, inWindow, type SourceAdapter } from "./index";

interface R {
  id?: string;
  url: string;
  title?: string;
  publishedDate?: string;
  text?: string;
}

// Exa neural search (optional, needs EXA_API_KEY). Best single source for announcements and company job pages.
export const exa: SourceAdapter = {
  id: "exa",
  kinds: ["jobs", "news", "discussions"],
  supportsBacktest: true,
  policy: {
    name: "Exa search API (optional)",
    access: "Authorised API: api.exa.ai/search with the user's own key",
    terms: "Used under the key holder's Exa API terms.",
    auth: "EXA_API_KEY",
    notes: "Company announcements, press releases, job pages and blog posts with published dates.",
  },
  available: () => Boolean(process.env.EXA_API_KEY),
  async search(queries, ctx) {
    const events: RawEvent[] = [];
    const errors: string[] = [];
    let calls = 0;
    await Promise.all(queries.slice(0, 10).map(async (q) => {
      try {
        calls++;
        const r = await http<{ results: R[] }>("https://api.exa.ai/search", {
          method: "POST",
          headers: { "x-api-key": (process.env.EXA_API_KEY ?? "").trim().replace(/^["']+|["']+$/g, "") },
          body: {
            query: q.kind === "jobs" ? `job opening: ${q.q}` : q.q,
            numResults: ctx.maxPerQuery,
            type: "auto",
            ...(q.kind === "news" ? { category: "news" } : {}),
            startPublishedDate: ctx.from.toISOString(),
            endPublishedDate: new Date(ctx.to.getTime() + 86_399_000).toISOString(),
            contents: { text: { maxCharacters: 700 } },
          },
        });
        for (const x of r.results ?? []) {
          if (!inWindow(x.publishedDate ?? null, ctx)) continue;
          events.push({
            id: evId("exa", x.url),
            source: "exa",
            url: x.url,
            title: sanitizeUntrusted(x.title ?? x.url, 240),
            snippet: sanitizeUntrusted(x.text ?? "", 700),
            publishedAt: x.publishedDate!,
            discoveredAt: new Date().toISOString(),
            query: `${q.kind}: ${q.q}`,
          });
        }
      } catch (e) {
        errors.push(`${q.q}: ${(e as Error).message}`);
      }
    }));
    return { events, calls, errors };
  },
};
