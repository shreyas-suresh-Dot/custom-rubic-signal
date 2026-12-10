// Confirms open roles on a discovered company's own job board (Greenhouse / Lever / Ashby public APIs).
import { http } from "../http";
import { slugCandidates } from "../text";

export interface AtsJob {
  title: string;
  url: string;
  publishedAt: string | null;
  board: "greenhouse" | "lever" | "ashby";
}

async function greenhouse(slug: string): Promise<AtsJob[]> {
  const r = await http<{ jobs: { title: string; absolute_url: string; first_published?: string; updated_at?: string }[] }>(
    `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`, { timeoutMs: 8000 });
  return r.jobs.map((j) => ({ title: j.title, url: j.absolute_url, publishedAt: j.first_published ?? null, board: "greenhouse" as const }));
}
async function lever(slug: string): Promise<AtsJob[]> {
  const r = await http<{ text: string; hostedUrl: string; createdAt?: number }[]>(`https://api.lever.co/v0/postings/${slug}?mode=json`, { timeoutMs: 8000 });
  return r.map((j) => ({ title: j.text, url: j.hostedUrl, publishedAt: j.createdAt ? new Date(j.createdAt).toISOString() : null, board: "lever" as const }));
}
async function ashby(slug: string): Promise<AtsJob[]> {
  const r = await http<{ jobs: { title: string; jobUrl: string; publishedAt?: string }[] }>(`https://api.ashbyhq.com/posting-api/job-board/${slug}`, { timeoutMs: 8000 });
  return r.jobs.map((j) => ({ title: j.title, url: j.jobUrl, publishedAt: j.publishedAt ?? null, board: "ashby" as const }));
}

/** Returns open jobs from the first ATS board found for this company, or null if none found. */
export async function findAtsJobs(name: string, domain?: string): Promise<{ jobs: AtsJob[]; board: string } | null> {
  for (const slug of slugCandidates(name, domain)) {
    for (const [board, fn] of [["greenhouse", greenhouse], ["lever", lever], ["ashby", ashby]] as const) {
      try {
        const jobs = await fn(slug);
        if (jobs.length) return { jobs, board: `${board}:${slug}` };
      } catch {
        /* not on this board */
      }
    }
  }
  return null;
}

export function matchRoles(jobs: AtsJob[], roleQueries: string[]): AtsJob[] {
  const terms = roleQueries.map((q) => q.toLowerCase().split(/\s+/).filter((w) => w.length > 2));
  return jobs.filter((j) => {
    const t = j.title.toLowerCase();
    return terms.some((ws) => ws.length && ws.every((w) => t.includes(w)));
  });
}
