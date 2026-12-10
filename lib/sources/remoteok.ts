import { http } from "../http";
import { sanitizeUntrusted } from "../text";
import type { RawEvent } from "../types";
import { evId, inWindow, type SourceAdapter } from "./index";

interface Item {
  id?: string;
  epoch?: number;
  date?: string;
  company?: string;
  position?: string;
  tags?: string[];
  description?: string;
  url?: string;
  legal?: string;
}

export const remoteok: SourceAdapter = {
  id: "remoteok",
  kinds: ["jobs"],
  supportsBacktest: false,
  policy: {
    name: "Remote OK jobs API",
    access: "Public JSON feed: remoteok.com/api (one call per run, filtered locally)",
    terms: "Public API; Remote OK's legal notice requires attribution and a link back to the job on Remote OK, which every event keeps.",
    auth: "None",
    notes: "Recent remote job listings. Live listings only, so not used in backtests.",
  },
  available: () => true,
  async search(queries, ctx) {
    const errors: string[] = [];
    const events: RawEvent[] = [];
    const jobQs = queries.filter((q) => q.kind === "jobs");
    if (!jobQs.length) return { events, calls: 0, errors };
    try {
      const items = await http<Item[]>("https://remoteok.com/api");
      const terms = jobQs.map((q) => q.q.toLowerCase().split(/\s+/).filter((w) => w.length > 2));
      for (const it of items) {
        if (!it.position || !it.company) continue;
        const published = it.date ?? (it.epoch ? new Date(it.epoch * 1000).toISOString() : null);
        if (!inWindow(published, ctx)) continue;
        const hay = it.position.toLowerCase(); // match on the job title only; tags are too broad
        const hit = terms.findIndex((ws) => ws.length && ws.every((w) => hay.includes(w)));
        if (hit < 0) continue;
        events.push({
          id: evId("remoteok", String(it.id ?? it.url)),
          source: "remoteok",
          url: it.url ?? "https://remoteok.com",
          title: `${it.position} at ${it.company}`,
          snippet: sanitizeUntrusted(it.description ?? "", 700),
          publishedAt: published!,
          discoveredAt: new Date().toISOString(),
          companyHint: it.company,
          query: `jobs: ${jobQs[hit].q}`,
        });
      }
    } catch (e) {
      errors.push((e as Error).message);
    }
    return { events, calls: 1, errors };
  },
};
