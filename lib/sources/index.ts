// Source allowlist. Only these adapters run; each one documents how it is accessed and under what terms.
import type { RawEvent, SourceId } from "../types";
import { hn } from "./hn";
import { remotive } from "./remotive";
import { remoteok } from "./remoteok";
import { gdelt } from "./gdelt";
import { exa } from "./exa";

export type QueryKind = "jobs" | "news" | "discussions";

export interface SourceQuery {
  kind: QueryKind;
  q: string;
}

export interface SourceCtx {
  from: Date;
  to: Date; // asOf
  maxPerQuery: number;
}

export interface SourcePolicy {
  name: string;
  access: string;
  terms: string;
  auth: string;
  notes: string;
}

export interface SourceAdapter {
  id: SourceId;
  policy: SourcePolicy;
  kinds: QueryKind[];
  supportsBacktest: boolean;
  available(): boolean;
  search(queries: SourceQuery[], ctx: SourceCtx): Promise<{ events: RawEvent[]; calls: number; errors: string[] }>;
}

export const DISCOVERY_SOURCES: SourceAdapter[] = [hn, remotive, remoteok, gdelt, exa];

// Enrichment-only sources (documented here so the policy page lists every source the tool touches)
export const ENRICHMENT_POLICIES: { id: SourceId; policy: SourcePolicy }[] = [
  {
    id: "ats",
    policy: {
      name: "Company job boards (Greenhouse, Lever, Ashby public posting APIs)",
      access: "Public JSON posting APIs: boards-api.greenhouse.io, api.lever.co/v0/postings, api.ashbyhq.com/posting-api",
      terms: "These endpoints are published by the ATS vendors for displaying a company's public job listings.",
      auth: "None",
      notes: "Used only to confirm open roles and their posting dates for companies already discovered.",
    },
  },
  {
    id: "website",
    policy: {
      name: "Company and product websites",
      access: "Single GET of the homepage / product URL",
      terms: "robots.txt is checked first; pages it disallows are skipped.",
      auth: "None",
      notes: "Used to understand the input product and to verify a discovered company's domain.",
    },
  },
];

export function allPolicies() {
  return [...DISCOVERY_SOURCES.map((s) => ({ id: s.id, policy: s.policy, available: s.available(), supportsBacktest: s.supportsBacktest })), ...ENRICHMENT_POLICIES.map((p) => ({ ...p, available: true, supportsBacktest: false }))];
}

export function inWindow(iso: string | null, ctx: SourceCtx): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && t >= ctx.from.getTime() && t <= ctx.to.getTime() + 86_400_000;
}

export function evId(source: SourceId, raw: string): string {
  let h = 0;
  for (let i = 0; i < raw.length; i++) h = (Math.imul(31, h) + raw.charCodeAt(i)) | 0;
  return `${source}-${(h >>> 0).toString(36)}`;
}
