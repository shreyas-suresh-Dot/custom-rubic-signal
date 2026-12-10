import { http } from "../http";
import { sanitizeUntrusted } from "../text";
import type { RawEvent } from "../types";
import { evId, inWindow, type SourceAdapter } from "./index";

interface Job {
  id: number;
  url: string;
  title: string;
  company_name: string;
  publication_date: string;
  description: string;
  candidate_required_location?: string;
}

export const remotive: SourceAdapter = {
  id: "remotive",
  kinds: ["jobs"],
  supportsBacktest: false,
  policy: {
    name: "Remotive remote jobs API",
    access: "Public REST API: remotive.com/api/remote-jobs?search=",
    terms: "Free public API; Remotive asks for attribution (we link every job back to Remotive) and low request volume (results cached 6h).",
    auth: "None",
    notes: "Remote job listings with company name and publication date. Live listings only, so not used in backtests.",
  },
  available: () => true,
  async search(queries, ctx) {
    const events: RawEvent[] = [];
    const errors: string[] = [];
    let calls = 0;
    await Promise.all(queries.filter((x) => x.kind === "jobs").slice(0, 6).map(async (q) => {
      try {
        calls++;
        const r = await http<{ jobs: Job[] }>(`https://remotive.com/api/remote-jobs?search=${encodeURIComponent(q.q)}&limit=${ctx.maxPerQuery * 2}`);
        for (const j of r.jobs ?? []) {
          const published = j.publication_date?.endsWith("Z") ? j.publication_date : `${j.publication_date}Z`;
          if (!inWindow(published, ctx)) continue;
          events.push({
            id: evId("remotive", String(j.id)),
            source: "remotive",
            url: j.url,
            title: `${j.title} at ${j.company_name}`,
            snippet: sanitizeUntrusted(j.description ?? "", 700),
            publishedAt: published,
            discoveredAt: new Date().toISOString(),
            companyHint: j.company_name,
            query: `jobs: ${q.q}`,
          });
        }
      } catch (e) {
        errors.push(`${q.q}: ${(e as Error).message}`);
      }
    }));
    return { events, calls, errors };
  },
};
