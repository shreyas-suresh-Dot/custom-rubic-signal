import { http } from "../http";
import { sanitizeUntrusted } from "../text";
import type { RawEvent } from "../types";
import { evId, inWindow, type SourceAdapter } from "./index";

interface Hit {
  objectID: string;
  created_at: string;
  title?: string | null;
  story_title?: string | null;
  comment_text?: string | null;
  story_text?: string | null;
  url?: string | null;
  author?: string;
}

// Hacker News via the public Algolia HN Search API.
export const hn: SourceAdapter = {
  id: "hn",
  kinds: ["jobs", "discussions", "news"],
  supportsBacktest: true,
  policy: {
    name: "Hacker News (Algolia HN Search API)",
    access: "Public REST API: hn.algolia.com/api/v1/search_by_date",
    terms: "Public API provided by Algolia for HN content; no authentication; rate-limited and cached here.",
    auth: "None",
    notes: "'Who is hiring' comments (jobs), Launch/Show HN posts, and public discussions of a problem.",
  },
  available: () => true,
  async search(queries, ctx) {
    const events: RawEvent[] = [];
    const errors: string[] = [];
    let calls = 0;
    const from = Math.floor(ctx.from.getTime() / 1000);
    const to = Math.floor(ctx.to.getTime() / 1000) + 86400;
    await Promise.all(queries.map(async (q) => {
      const tags = q.kind === "jobs" ? "comment" : q.kind === "news" ? "story" : "(story,comment)";
      const query = q.kind === "news" ? q.q : q.q;
      const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(query)}&tags=${encodeURIComponent(tags)}&numericFilters=${encodeURIComponent(`created_at_i>${from},created_at_i<${to}`)}&hitsPerPage=${Math.min(50, ctx.maxPerQuery * 2)}`;
      try {
        calls++;
        const r = await http<{ hits: Hit[] }>(url);
        for (const h of r.hits) {
          const isHiring = /who is hiring/i.test(h.story_title ?? "");
          if (q.kind === "jobs" && !isHiring) continue;
          if (!inWindow(h.created_at, ctx)) continue;
          const body = sanitizeUntrusted(h.comment_text ?? h.story_text ?? "", 900);
          const firstLine = body.split(/\n/)[0] ?? "";
          const title = isHiring ? firstLine.slice(0, 160) : (h.title ?? h.story_title ?? firstLine).slice(0, 200);
          events.push({
            id: evId("hn", h.objectID),
            source: "hn",
            url: `https://news.ycombinator.com/item?id=${h.objectID}`,
            title,
            snippet: body.slice(0, 600),
            publishedAt: h.created_at,
            discoveredAt: new Date().toISOString(),
            companyHint: isHiring ? firstLine.split("|")[0]?.trim().slice(0, 60) : undefined,
            query: `${q.kind}: ${q.q}`,
          });
          if (events.length > 400) break;
        }
      } catch (e) {
        errors.push(`${q.q}: ${(e as Error).message}`);
      }
    }));
    return { events, calls, errors };
  },
};
