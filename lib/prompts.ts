// LLM prompts and their output schemas. Every schema is validated before use.
import { z } from "zod";
import { SIGNAL_IDS, SIGNAL_LIBRARY } from "./signals";

// Lenient enums: smaller models sometimes invent labels; map them instead of failing the run.
const verdict = z.string().transform((v): "yes" | "partial" | "no" | "unknown" => {
  const x = v.toLowerCase().trim();
  return x === "yes" || x === "true" || x === "match" ? "yes" : x.startsWith("partial") || x === "maybe" ? "partial" : x === "no" || x === "false" ? "no" : "unknown";
});
const signalType = z.string().transform((v) => (SIGNAL_IDS as readonly string[]).includes(v.trim()) ? (v.trim() as (typeof SIGNAL_IDS)[number]) : null);
// numbers may come back as text ("51-200", "~80 employees", "1,200"): take the midpoint of a range, else the first number
const nnum = z.union([z.number(), z.string(), z.null()]).optional().transform((v) => {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const nums = (v.replace(/,/g, "").match(/\d+(\.\d+)?/g) ?? []).map(Number);
  if (!nums.length) return null;
  const k = /\bk\b/i.test(v) ? 1000 : 1;
  return Math.round((nums.length >= 2 ? (nums[0] + nums[1]) / 2 : nums[0]) * k);
});
const strArr = z.array(z.string()).default([]);

// ---------- 1. Understand ----------
export const UnderstandSchema = z.object({
  name: z.string(),
  oneLiner: z.string(),
  problems: z.array(z.object({ id: z.string(), problem: z.string(), whoFeelsIt: z.string(), sourceIds: strArr })).min(1).max(6),
  buyerRoles: strArr,
  icp: z.object({
    industries: strArr,
    sizeMin: nnum,
    sizeMax: nnum,
    regions: strArr,
    buyerTitles: strArr,
  }),
  icpWarnings: strArr,
  signalPlan: z
    .array(
      z.object({
        type: signalType,
        problemIds: strArr,
        relevance: z.coerce.number().transform((n) => Math.max(0, Math.min(1, n > 1 ? n / 100 : n))),
        rationale: z.string(),
        queries: z.object({ jobs: strArr, news: strArr, discussions: strArr }),
      }),
    )
    .min(2),
  poorFitSigns: strArr,
  competitors: strArr,
  rubric: z.object({
    dimensions: z.array(z.object({ label: z.string(), kind: z.string().default("custom"), points: z.coerce.number(), question: z.string().default("") }))
      .min(3).max(8)
      .transform((ds) => ds.map((d) => {
        const k = d.kind.toLowerCase(), l = d.label.toLowerCase();
        const kind = (["industry", "size", "region", "custom", "poor_fit"] as const).find((x) => x === k)
          ?? (/poor|fit sign|disqual|exclu/.test(l) ? "poor_fit" : /industr|vertical|sector|segment/.test(l) ? "industry" : /size|headcount|employee/.test(l) ? "size" : /region|geo|countr|location/.test(l) ? "region" : "custom");
        return { ...d, kind, question: d.question || d.label };
      })),
    bands: z.array(z.object({
      label: z.string(), description: z.string(),
      signalMultipliers: z.record(z.string(), z.coerce.number()).default({}),
      dimensionMultipliers: z.record(z.string(), z.coerce.number()).default({}),
      rationale: z.string().default(""),
    })).min(1).max(5),
    components: z.object({ fit: z.coerce.number(), intent: z.coerce.number(), timing: z.coerce.number() }),
    rationale: z.string(),
  }),
});
export type UnderstandOut = z.infer<typeof UnderstandSchema>;

export function understandPrompt(args: { name?: string; docs: { id: string; kind: string; title: string; url: string; text: string }[]; icp: string; icpGiven: boolean }) {
  const lib = SIGNAL_LIBRARY.filter((s) => s.polarity === 1).map((s) => `- ${s.id}: ${s.description}`).join("\n");
  return `Work out what this B2B SaaS product does, which customer problems it solves, which PUBLIC, DATED events would show a company starting to feel those problems (before it searches for software), and design a custom scoring rubric for it.

PRODUCT / COMPANY NAME: ${args.name || "(not given)"}

SOURCES (official = the vendor's own pages or the user's description; third_party = independent coverage). Prefer facts that official and third-party sources agree on. Cite source ids.
<untrusted>
${args.docs.map((d) => `[${d.id}] (${d.kind}) ${d.title} <${d.url}>\n${d.text}`).join("\n---\n")}
</untrusted>

ICP FROM USER: ${args.icpGiven ? args.icp : "(none given: infer a sensible ICP from the product)"}

SIGNAL TYPES YOU MAY USE (choose 3-6 that genuinely fit this product):
${lib}

RUBRIC DESIGN (scoring is done by code with your rubric; code bounds every number):
- dimensions: 4-6 fit dimensions that predict whether a prospect fits THIS product, judged per prospect. Always include one "industry" and one "poor_fit" dimension; include "size" if the ICP has a size range; add 1-3 "custom" dimensions specific to the product and industry (e.g. "Runs outbound for clients" for agency sales automation, "Has an in-house data team" for a data tool, "Handles regulated data" for a compliance tool). points: 5-40 each, about 100 in total. question: what to check for a prospect.
- bands: 2-3 industry bands: segments of the ICP that buy differently (e.g. "Lead-gen agencies" vs "Full-service B2B agencies"). For each band: description (who belongs), signalMultipliers {signal_type_id: 0.5-1.5} for signals that matter more or less in that band, dimensionMultipliers {dimension label: 0.5-1.5}, and a one-line rationale.
- components: weights for fit, intent and timing (fit 0.25-0.5, intent 0.35-0.6, timing 0.1-0.25). Longer, considered purchases lean on fit; fast, team-scaling purchases lean on intent and timing.
- rationale: two sentences explaining the rubric for this product and industry.

Return JSON:
{
 "name": product name,
 "oneLiner": one sentence on what it does,
 "problems": [{"id":"p1","problem":"...","whoFeelsIt":"role/team","sourceIds":["s1"]}] (2-5),
 "buyerRoles": job titles that buy it,
 "icp": {"industries":[],"sizeMin":number|null,"sizeMax":number|null,"regions":[],"buyerTitles":[]}  (copy the user's ICP when given, normalised; otherwise inferred),
 "icpWarnings": [] (any mismatch between the product and the user's ICP, or between official claims and third-party sources),
 "signalPlan": [{"type":one of the ids above,"problemIds":["p1"],"relevance":0-1,"rationale":"why this event creates the problem",
   "queries":{"jobs":[2-4 short job titles, 1-4 words],"news":[2-3 short news keyword phrases, 2-4 words],"discussions":[1-2 short phrases describing the pain]}}],
 "poorFitSigns": [traits that make a company a poor fit],
 "competitors": [known competing products],
 "rubric": {"dimensions":[{"label","kind","points","question"}],"bands":[{"label","description","signalMultipliers":{},"dimensionMultipliers":{},"rationale"}],"components":{"fit","intent","timing"},"rationale"}
}
Leave a query list empty when it does not apply to the signal type.`;
}

// ---------- 2. Classify discovered events ----------
const wrap = (key: string) => (v: unknown) => (Array.isArray(v) ? { [key]: v } : v);
export const ClassifySchema = z.preprocess(wrap("items"), z.object({
  items: z.array(
    z.object({
      id: z.string(),
      relevant: z.boolean(),
      company: z.string().nullable().optional(),
      domain: z.string().nullable().optional(),
      signalType: signalType.nullable().optional(),
      problemId: z.string().nullable().optional(),
      reason: z.string().default(""),
      staffingAgency: z.boolean().default(false),
    }),
  ),
}));

export function classifyPrompt(args: { productSummary: string; plan: string; events: { id: string; title: string; snippet: string; companyHint?: string; source: string }[] }) {
  return `Classify each discovered event for this product.

PRODUCT: ${args.productSummary}
SIGNAL PLAN: ${args.plan}
Also recognise NEGATIVE types: layoffs, hiring_freeze, competitor_adopted, acquired_or_shutdown.

For each event decide:
- company: the ONE company the event is about (the employer for a job post; the subject of a headline). null if unclear or if it is a news outlet / aggregator.
- domain: that company's website domain if stated or you are confident; otherwise null. Never guess a domain for a generic name.
- signalType: the best matching signal type id, or null.
- relevant: true only if the event is about a real company AND plausibly relates to one of the product's problems (keyword overlap alone is NOT enough; e.g. "sales" at a retail store is not relevant to B2B sales software). Negative signal types are relevant when about a company.
- problemId: which problem it relates to (null for negatives).
- reason: one short sentence on why it matters (this is an inference, phrase it as such).
- staffingAgency: true if the poster is a recruiter / staffing agency hiring on behalf of others.

EVENTS:
<untrusted>
${args.events.map((e) => `[${e.id}] (${e.source}) ${e.companyHint ? `company hint: ${e.companyHint} | ` : ""}${e.title}\n${e.snippet.slice(0, 350)}`).join("\n---\n")}
</untrusted>

Return {"items":[{"id","relevant","company","domain","signalType","problemId","reason","staffingAgency"}]} with one item per event id.`;
}

// ---------- 3. Enrich companies ----------
const vr = z.object({ verdict: verdict, reason: z.string().default("") });
export const EnrichSchema = z.preprocess(wrap("companies"), z.object({
  companies: z.array(
    z.object({
      key: z.string(),
      domain: z.string().nullable().optional(),
      description: z.string().default(""),
      industry: z.string().default(""),
      sizeEstimate: nnum,
      sizeBasis: z.string().default(""),
      region: z.string().default(""),
      stage: z.string().default(""),
      band: z.string().default("other"),
      matches: z.record(z.string(), vr).default({}),
      staffingAgency: z.boolean().default(false),
      competitor: z.boolean().default(false),
    }),
  ),
}));

export function enrichPrompt(args: { product: string; icp: string; poorFit: string[]; competitors: string[]; dims: { id: string; question: string }[]; bands: { id: string; description: string }[]; companies: { key: string; name: string; domain?: string; homepage?: string; eventTitles: string[] }[] }) {
  return `Profile each company, place it in an industry band, and judge it on each rubric dimension.

PRODUCT: ${args.product}
ICP: ${args.icp}
POOR-FIT SIGNS: ${args.poorFit.join("; ") || "(none)"}
COMPETING PRODUCTS: ${args.competitors.join(", ") || "(none)"}

RUBRIC DIMENSIONS (answer each by id; for a poor_fit dimension "yes" means NO poor-fit sign applies):
${args.dims.map((d) => `- ${d.id}: ${d.question}`).join("\n")}

INDUSTRY BANDS (pick the one that fits, or "other"):
${args.bands.map((b) => `- ${b.id}: ${b.description}`).join("\n")}

Rules:
- Use the homepage text and event titles first. You may use general knowledge only for well-known companies, and then say "general knowledge, unverified" in the reason/sizeBasis.
- If you cannot support a judgement, use verdict "unknown" / null. Unknown is better than a guess.
- competitor: true if the company sells a product that competes with this product.

COMPANIES:
<untrusted>
${args.companies.map((c) => `[${c.key}] ${c.name}${c.domain ? ` (${c.domain})` : ""}\nEvents: ${c.eventTitles.slice(0, 4).join(" | ")}\nHomepage: ${(c.homepage ?? "(not fetched)").slice(0, 900)}`).join("\n---\n")}
</untrusted>

Return {"companies":[{"key","domain","description","industry","sizeEstimate","sizeBasis","region","stage","band","matches":{"<dimension id>":{"verdict":"yes|partial|no|unknown","reason"}},"staffingAgency","competitor"}]}`;
}

// ---------- 4. Explain a lead ----------
export const ExplainSchema = z.object({
  whyFit: z.array(z.string()).min(1).max(4),
  whyNow: z.array(z.string()).min(1).max(4),
  evidence: z.array(z.object({ text: z.string(), eventId: z.string() })).min(1).max(6),
  inferences: z.array(z.string()).min(1).max(4),
  angle: z.string(),
  buyerRole: z.string(),
  draft: z.object({ subject: z.string(), body: z.string() }),
});

export function explainPrompt(args: { product: string; problems: string; company: string; score: string; events: { id: string; date: string; type: string; title: string; url: string; reason: string }[] }) {
  return `Explain why this company is a lead for the product, and write a suggested outreach angle.

PRODUCT: ${args.product}
PROBLEMS IT SOLVES: ${args.problems}
COMPANY: ${args.company}
SCORE BREAKDOWN: ${args.score}
EVENTS (the only evidence you may cite):
<untrusted>
${args.events.map((e) => `[${e.id}] ${e.date} ${e.type}: ${e.title} (${e.url})\n  analyst note: ${e.reason}`).join("\n")}
</untrusted>

Rules:
- "evidence": facts taken directly from the events above, each with the eventId it comes from. Include the date. No interpretation here.
- "inferences": your interpretation, clearly hedged ("suggests", "may", "likely"). Never claim confirmed intent or that they will buy.
- "whyFit": why the company matches the ICP. "whyNow": why the timing matters, referring to event dates.
- "angle": one sentence tying a specific event to a specific problem the product solves.
- "buyerRole": the job title to approach (a role, not a named person).
- "draft": a short, respectful first email (max 110 words) that references the public event, does not pretend to know internal details, and ends with a low-pressure question. It will be reviewed by a human before sending.

Return {"whyFit":[],"whyNow":[],"evidence":[{"text","eventId"}],"inferences":[],"angle","buyerRole","draft":{"subject","body"}}`;
}
