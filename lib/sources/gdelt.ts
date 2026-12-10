import { http } from "../http";
import { sanitizeUntrusted } from "../text";
import type { RawEvent } from "../types";
import { evId, inWindow, type SourceAdapter } from "./index";

interface Art {
  url: string;
  title: string;
  seendate: string; // 20261201T101500Z
  domain: string;
  language?: string;
}

function gdeltDate(d: Date) {
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}
function parseSeen(s: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

// GDELT DOC 2.0: global news index, rolling ~3 month window.
export const gdelt: SourceAdapter = {
  id: "gdelt",
  kinds: ["news"],
  supportsBacktest: true,
  policy: {
    name: "GDELT DOC 2.0 news API",
    access: "Public REST API: api.gdeltproject.org/api/v2/doc/doc (article list mode)",
    terms: "GDELT data is free and open for any use with attribution to the GDELT Project.",
    auth: "None",
    notes: "News headlines: funding, expansion, leadership hires, launches, layoffs. Covers roughly the last 3 months.",
  },
  available: () => true,
  async search(queries, ctx) {
    const events: RawEvent[] = [];
    const errors: string[] = [];
    let calls = 0;
    const from = new Date(Math.max(ctx.from.getTime(), ctx.to.getTime() - 89 * 86_400_000));
    for (const q of queries.filter((x) => x.kind === "news").slice(0, 4)) {
      const words = q.q.replace(/["()]/g, " ").split(/\s+/).filter((w) => w.length >= 3);
      if (!words.length) continue;
      const query = `${/["()]/.test(q.q) ? q.q : words.join(" ")} sourcelang:english`;
      const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=artlist&format=json&maxrecords=${Math.min(75, ctx.maxPerQuery * 3)}&sort=datedesc&startdatetime=${gdeltDate(from)}&enddatetime=${gdeltDate(new Date(ctx.to.getTime() + 86_399_000))}`;
      try {
        calls++;
        const r = await http<{ articles?: Art[] }>(url, { timeoutMs: 12000 });
        for (const a of r.articles ?? []) {
          const published = parseSeen(a.seendate);
          if (!inWindow(published, ctx)) continue;
          events.push({
            id: evId("gdelt", a.url),
            source: "gdelt",
            url: a.url,
            title: sanitizeUntrusted(a.title, 240),
            snippet: `Reported by ${a.domain}`,
            publishedAt: published!,
            discoveredAt: new Date().toISOString(),
            query: `news: ${q.q}`,
          });
        }
      } catch (e) {
        errors.push(`${q.q}: ${(e as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, 5200)); // GDELT allows one request every 5 seconds
    }
    return { events, calls, errors };
  },
};
