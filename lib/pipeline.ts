// The pipeline: understand → plan → discover → classify → resolve/dedupe → enrich → score → explain.
import { http, mapLimit, robotsAllowed } from "./http";
import { llmCallCount, llmConfigured, llmJson, resetLlmBudget } from "./llm";
import { ClassifySchema, EnrichSchema, ExplainSchema, UnderstandSchema, classifyPrompt, enrichPrompt, explainPrompt, understandPrompt } from "./prompts";
import { rank, scoreCompany } from "./scoring";
import { DEFAULT_WEIGHTS, JOB_SIGNAL_TYPES, SIGNAL_BY_ID, SOURCE_RELIABILITY } from "./signals";
import { DISCOVERY_SOURCES, evId, type SourceQuery } from "./sources";
import { findAtsJobs, matchRoles } from "./sources/ats";
import { gatherContext } from "./context";
import { normalizeRubric } from "./rubric";
import { verifyEvents } from "./verify";
import { companyKey, hashString, htmlToText, lintAll, normTitle, normalizeDomain, normalizeName } from "./text";
import type {
  Company, Explanation, ICP, LogEntry, NearMiss, ProductProfile, RawEvent, RunInput, RunResult,
  ScoreBreakdown, SignalEvent, SignalTypeId, SourceStatus, StreamMsg,
} from "./types";

const DAY = 86_400_000;
const SOURCE_NAMES: Record<string, string> = { hn: "Hacker News (Algolia API)", remotive: "Remotive jobs API", remoteok: "Remote OK jobs API", gdelt: "GDELT news API", exa: "Exa search", ats: "Company job board", website: "Company website" };
const RUN_BUDGET_MS = Number(process.env.RUN_BUDGET_MS || 230_000); // leave headroom under Vercel's 300s limit
let runStarted = Date.now();
const timeLeft = () => RUN_BUDGET_MS - (Date.now() - runStarted);
const runCache = new Map<string, RunResult>();

type Emit = (m: StreamMsg) => void;

export async function runPipeline(input: RunInput, emit: Emit = () => {}): Promise<RunResult> {
  const cacheKey = hashString(JSON.stringify({ ...input, force: undefined }));
  if (!input.force && runCache.has(cacheKey)) {
    const cached = runCache.get(cacheKey)!;
    emit({ kind: "log", entry: { t: new Date().toISOString(), stage: "cache", level: "info", msg: `Returned cached run ${cached.runId} (same input). Use "force" to re-run.` } });
    return cached;
  }
  if (!llmConfigured()) throw new Error("No LLM key configured. Set ANTHROPIC_API_KEY and/or GEMINI_API_KEY (see README), or use the sample run.");
  resetLlmBudget();
  const t0 = Date.now();
  runStarted = t0;
  const log: LogEntry[] = [];
  const say = (stage: string, msg: string, level: LogEntry["level"] = "info") => {
    const entry = { t: new Date().toISOString(), stage, level, msg };
    log.push(entry);
    emit({ kind: "log", entry });
  };
  const stage = async <T>(name: string, fn: () => Promise<T>, detail?: (r: T) => string): Promise<T> => {
    emit({ kind: "stage", stage: name, status: "start" });
    const s = Date.now();
    const r = await fn();
    emit({ kind: "stage", stage: name, status: "done", detail: `${detail ? detail(r) + " · " : ""}${((Date.now() - s) / 1000).toFixed(1)}s` });
    return r;
  };

  const asOf = input.asOf ? new Date(input.asOf).toISOString() : new Date().toISOString();
  const windowDays = Math.max(7, Math.min(180, input.windowDays ?? 60));
  const minLeads = input.minLeads ?? 5;
  if (input.asOf) say("input", `Backtest mode: treating ${asOf.slice(0, 10)} as today. Live-only job feeds are skipped.`, "warn");

  // ---------- 0 + 1. Input check and Understand ----------
  const profile = await stage("Understand", () => understand(input, say), (p) => `${p.problems.length} problems, ${p.signalPlan.length} signal types`);

  // ---------- 2 + 3. Signal plan → Discover ----------
  const sourcesWanted = new Set<string>(input.sources ?? [...DISCOVERY_SOURCES.map((s) => s.id), "ats", "website"]);
  const sourceStatus: SourceStatus[] = [];
  let raw = await stage("Discover", () => discover(profile, asOf, windowDays, sourcesWanted, Boolean(input.asOf), sourceStatus, say), (r) => `${r.length} raw events`);

  // ---------- 4. Classify + resolve + dedupe ----------
  let { companies, events, droppedIrrelevant } = await stage("Classify & resolve", () => classifyAndResolve(raw, profile, say), (r) => `${r.events.length} relevant events, ${r.companies.length} companies`);

  // ---------- 5. Enrich ----------
  const excluded: NearMiss[] = [];
  const enriched = await stage("Enrich", () => enrich(companies, events, profile, asOf, sourcesWanted, Boolean(input.asOf), excluded, sourceStatus, say), (r) => `${r.companies.length} enriched`);
  companies = enriched.companies;
  events = enriched.events;

  // ---------- 6. Score (with widening if fewer than minLeads) ----------
  const widening: string[] = [];
  const rankOptions = { relaxFit: false, recencyLimitDays: 90 };
  const weights = { ...DEFAULT_WEIGHTS, ...profile.rubric.components };
  let ranked = rank(companies, events, profile, weights, asOf, rankOptions);
  if (ranked.leads.length < minLeads) {
    rankOptions.relaxFit = true;
    ranked = rank(companies, events, profile, weights, asOf, rankOptions);
    widening.push(`Step 1: relaxed ICP industry/size filters (only ${ranked.leads.length < minLeads ? "still " : ""}${ranked.leads.length} leads with strict ICP).`);
    say("widen", widening[widening.length - 1], "warn");
  }
  if (ranked.leads.length < minLeads && windowDays < 180 && timeLeft() > 150_000) {
    const wider = Math.min(180, windowDays * 2);
    widening.push(`Step 2: widened the signal window from ${windowDays} to ${wider} days and searched again.`);
    say("widen", widening[widening.length - 1], "warn");
    raw = await stage("Discover (wider)", () => discover(profile, asOf, wider, sourcesWanted, Boolean(input.asOf), sourceStatus, say), (r) => `${r.length} raw events`);
    const more = await classifyAndResolve(raw, profile, say);
    droppedIrrelevant += more.droppedIrrelevant;
    const merged = mergeCompanies(companies, events, more.companies, more.events);
    const enr2 = await enrich(merged.companies, merged.events, profile, asOf, sourcesWanted, Boolean(input.asOf), excluded, sourceStatus, say);
    companies = enr2.companies;
    events = enr2.events;
    rankOptions.recencyLimitDays = wider + 30;
    ranked = rank(companies, events, profile, weights, asOf, rankOptions);
  }
  if (ranked.leads.length < minLeads) say("widen", `Only ${ranked.leads.length} leads found after widening. Shown as-is; no padding with weak matches.`, "warn");

  // ---------- 7. Explain top leads ----------
  const explanations: Record<string, Explanation> = {};
  await stage("Explain", async () => {
    const top = ranked.leads.slice(0, 5);
    const pack = top.map((l) => ({ l, c: companies.find((x) => x.key === l.companyKey)!, ev: events.filter((e) => e.companyKey === l.companyKey) }));
    if (timeLeft() > 35_000) {
      try {
        const many = await explainMany(profile, pack.map((x) => ({ company: x.c, events: x.ev, score: x.l.score })));
        Object.assign(explanations, many);
      } catch (e) {
        say("explain", `AI explanations failed (${(e as Error).message.slice(0, 160)}); using evidence-only explanations`, "warn");
      }
    } else say("explain", "Time limit near: using evidence-only explanations", "warn");
    for (const x of pack) if (!explanations[x.c.key]) explanations[x.c.key] = templateExplanation(profile, x.c, x.ev, x.l.score);
    return top.length;
  }, (n) => `${n} leads explained`);

  // ---------- 8. Verify the links behind the top leads' signals ----------
  if (timeLeft() > 15_000) {
    await stage("Verify links", async () => {
      const keys = new Set(ranked.leads.slice(0, 10).map((l) => l.companyKey));
      const evs = events.filter((e) => keys.has(e.companyKey)).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
      const n = await verifyEvents(evs, (k) => companies.find((c) => c.key === k)?.name ?? "", 40);
      const counts = evs.reduce((m, e) => (e.verification ? { ...m, [e.verification.status]: (m[e.verification.status] ?? 0) + 1 } : m), {} as Record<string, number>);
      say("verify", `Checked ${n} signal links: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ")}`);
      return n;
    }, (n) => `${n} links checked`);
  } else say("verify", "Skipped link verification to stay inside the time limit; use Re-check links on a lead card", "warn");

  const result: RunResult = {
    runId: `run_${cacheKey}_${Date.now().toString(36)}`,
    input,
    asOf,
    generatedAt: new Date().toISOString(),
    profile,
    companies,
    events,
    explanations,
    excluded,
    sources: sourceStatus,
    log,
    widening,
    rankOptions,
    weights,
    stats: {
      rawEvents: raw.length,
      irrelevantDropped: droppedIrrelevant,
      relevantEvents: events.length,
      companies: companies.length,
      leads: ranked.leads.length,
      llmCalls: llmCallCount(),
      seconds: Math.round((Date.now() - t0) / 100) / 10,
    },
  };
  runCache.set(cacheKey, result);
  return result;
}

// ======================================================================
async function understand(input: RunInput, say: (s: string, m: string, l?: LogEntry["level"]) => void): Promise<ProductProfile> {
  if (!input.companyName?.trim() && !input.productUrl && !input.productDescription?.trim()) throw new Error("Give a company name, a product URL or a product description.");
  const ctx = await gatherContext({ name: input.companyName?.trim(), url: input.productUrl, description: input.productDescription }, say);
  const official = ctx.docs.filter((d) => d.kind === "official" && d.url !== "user-input");
  const third = ctx.docs.filter((d) => d.kind === "third_party");
  if (!official.length && !input.productDescription?.trim() && !third.length) throw new Error("Could not read the product's website or find other sources. Add a URL or a short description.");
  if (!official.length) say("understand", "No official pages could be read; relying on the description and third-party sources.", "warn");
  if (!third.length) say("understand", "No third-party sources found; understanding rests on the vendor's own claims.", "warn");

  const icpIn = input.icp ?? {};
  const icpGiven = Boolean(icpIn.industries?.length || icpIn.regions?.length || icpIn.buyerTitles?.length || icpIn.sizeMin || icpIn.sizeMax);
  const out = await llmJson(UnderstandSchema, "Product understanding, signal plan and custom rubric", understandPrompt({
    name: input.companyName,
    docs: ctx.docs.map((d) => ({ id: d.id, kind: d.kind, title: d.title, url: d.url, text: d.text })),
    icpGiven,
    icp: JSON.stringify({ industries: icpIn.industries, sizeMin: icpIn.sizeMin, sizeMax: icpIn.sizeMax, regions: icpIn.regions, buyerTitles: icpIn.buyerTitles }),
  }), 5000);

  const icp: ICP = {
    industries: icpIn.industries?.length ? icpIn.industries : out.icp.industries,
    sizeMin: icpIn.sizeMin ?? out.icp.sizeMin ?? undefined,
    sizeMax: icpIn.sizeMax ?? out.icp.sizeMax ?? undefined,
    regions: icpIn.regions?.length ? icpIn.regions : out.icp.regions,
    buyerTitles: icpIn.buyerTitles?.length ? icpIn.buyerTitles : out.icp.buyerTitles,
    exclusions: icpIn.exclusions ?? [],
    existingCustomers: icpIn.existingCustomers ?? [],
    competitors: [...new Set([...(icpIn.competitors ?? []), ...out.competitors])],
  };
  const warnings = [...out.icpWarnings];
  if (!icpGiven) warnings.unshift("No ICP was given, so the ICP shown is inferred from the product. Edit it if it's wrong.");
  for (const w of warnings) say("understand", w, "warn");

  const rubric = normalizeRubric(out.rubric, icp);
  say("rubric", `Custom rubric: ${rubric.dimensions.map((d) => `${d.label} ${d.points}`).join(", ")} · bands: ${rubric.bands.map((b) => b.label).join(", ")} · weights fit ${rubric.components.fit} / intent ${rubric.components.intent} / timing ${rubric.components.timing}`);
  for (const a of rubric.adjustments) say("rubric", a, "warn");

  const seen = new Set<SignalTypeId>();
  const signalPlan = out.signalPlan
    .filter((p): p is typeof p & { type: SignalTypeId } => p.type != null && SIGNAL_BY_ID[p.type]?.polarity === 1 && !seen.has(p.type) && Boolean(seen.add(p.type)))
    .map((p) => ({ ...p, halfLifeDays: SIGNAL_BY_ID[p.type].halfLifeDays, enabled: true }));
  if (!signalPlan.length) throw new Error("The model returned no usable signal types; please run again.");
  const docIds = new Set(ctx.docs.map((d) => d.id));

  return {
    name: out.name, oneLiner: out.oneLiner, officialUrl: ctx.officialUrl,
    sources: ctx.docs.map(({ text: _t, ...rest }) => rest),
    problems: out.problems.map((p) => ({ ...p, sourceIds: p.sourceIds.filter((x) => docIds.has(x)) })),
    buyerRoles: out.buyerRoles, signalPlan, poorFitSigns: out.poorFitSigns, icp, icpInferred: !icpGiven, warnings, rubric,
  };
}

// ======================================================================
async function discover(
  profile: ProductProfile, asOf: string, windowDays: number, wanted: Set<string>, backtest: boolean,
  status: SourceStatus[], say: (s: string, m: string, l?: LogEntry["level"]) => void,
): Promise<RawEvent[]> {
  const plan = profile.signalPlan.filter((p) => p.enabled);
  const uniq = (xs: string[], n: number) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))].slice(0, n);
  const queries: SourceQuery[] = [
    ...uniq(plan.flatMap((p) => p.queries.jobs), 8).map((q) => ({ kind: "jobs" as const, q })),
    ...uniq(plan.flatMap((p) => p.queries.news), 8).map((q) => ({ kind: "news" as const, q })),
    ...uniq(plan.flatMap((p) => p.queries.discussions), 5).map((q) => ({ kind: "discussions" as const, q })),
  ];
  say("discover", `Signal plan → ${queries.length} queries (${queries.map((q) => `${q.kind}:"${q.q}"`).join(", ")})`);
  const to = new Date(asOf);
  const ctx = { from: new Date(to.getTime() - windowDays * DAY), to, maxPerQuery: 15 };
  const adapters = DISCOVERY_SOURCES.filter((s) => wanted.has(s.id) && s.available() && (!backtest || s.supportsBacktest));
  for (const s of DISCOVERY_SOURCES) {
    if (!wanted.has(s.id)) continue;
    if (!s.available()) say("discover", `${s.policy.name}: skipped (needs ${s.policy.auth})`, "warn");
    else if (backtest && !s.supportsBacktest) say("discover", `${s.policy.name}: skipped in backtest (live listings only)`, "warn");
  }
  const results = await Promise.all(adapters.map(async (s) => {
    const t = Date.now();
    const qs = queries.filter((q) => s.kinds.includes(q.kind));
    try {
      const r = await s.search(qs, ctx);
      upsertStatus(status, { id: s.id, ok: r.errors.length < Math.max(1, r.calls), calls: r.calls, events: r.events.length, errors: r.errors.slice(0, 5), ms: Date.now() - t });
      say("discover", `${s.policy.name}: ${r.events.length} events from ${r.calls} calls${r.errors.length ? `, ${r.errors.length} errors` : ""}`, r.errors.length ? "warn" : "info");
      return r.events;
    } catch (e) {
      upsertStatus(status, { id: s.id, ok: false, calls: 1, events: 0, errors: [(e as Error).message], ms: Date.now() - t });
      say("discover", `${s.policy.name} failed: ${(e as Error).message}. Continuing with other sources.`, "error");
      return [];
    }
  }));
  const byUrl = new Map<string, RawEvent>();
  for (const e of results.flat()) if (!byUrl.has(e.url)) byUrl.set(e.url, e);
  const all = [...byUrl.values()].sort((a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!));
  if (all.length > 100) say("discover", `Capped ${all.length} events to the 100 most recent to fit the run time limit`);
  return all.slice(0, 100);
}

function upsertStatus(arr: SourceStatus[], s: SourceStatus) {
  const i = arr.findIndex((x) => x.id === s.id);
  if (i < 0) arr.push(s);
  else arr[i] = { ...s, calls: arr[i].calls + s.calls, events: arr[i].events + s.events, errors: [...arr[i].errors, ...s.errors].slice(0, 6), ms: arr[i].ms + s.ms };
}

// ======================================================================
type Classified = { id: string; relevant: boolean; company?: string | null; domain?: string | null; signalType?: SignalTypeId | null; problemId?: string | null; reason: string; staffingAgency: boolean };

const ROLE_ALIASES: [RegExp, string][] = [
  [/\bsdrs?\b/g, "sales development representative"], [/\bbdrs?\b/g, "business development representative"],
  [/\baes?\b/g, "account executive"], [/\bvp\b/g, "vice president"], [/\bcsm\b/g, "customer success manager"],
  [/\bhr\b/g, "human resources"], [/\bsre\b/g, "site reliability engineer"], [/\bml\b/g, "machine learning"],
];
const STOP = new Set(["of", "the", "and", "for", "a", "an", "to", "in", "at", "senior", "sr", "jr", "junior", "lead", "remote"]);
function roleWords(s: string) {
  let t = s.toLowerCase();
  for (const [re, full] of ROLE_ALIASES) t = t.replace(re, full);
  return t.replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
}
/** A job title matches a planned role when every significant word of the role appears in the title. */
export function titleMatchesRole(title: string, roles: string[]): string | undefined {
  const tw = new Set(roleWords(title.replace(/ at .*$/i, "")));
  return roles.find((r) => { const rw = roleWords(r); return rw.length > 0 && rw.every((w) => tw.has(w) || [...tw].some((x) => x.startsWith(w))); });
}

const STAFFING = /\b(staffing|recruit(ing|ment|er)s?|talent (partners|solutions)|headhunt|placement agency|on behalf of (our|a) client)\b/i;

/** Job posts from job boards already name the employer and the role: classify them by rule, no AI call needed. */
function classifyJobByRule(e: RawEvent, profile: ProductProfile): Classified | null {
  if (!["remotive", "remoteok", "ats"].includes(e.source) && !(e.source === "hn" && e.query.startsWith("jobs:"))) return null;
  const company = e.companyHint?.replace(/\s*\(.*?\)\s*/g, " ").trim();
  if (!company || company.length < 2) return { id: e.id, relevant: false, reason: "no employer name", staffingAgency: false };
  const plan = profile.signalPlan.filter((p) => p.enabled);
  const hay = `${e.title} ${e.snippet}`.toLowerCase();
  const competitorHit = profile.icp.competitors.find((c) => c.length > 2 && hay.includes(c.toLowerCase()));
  const toolPlan = plan.find((p) => p.type === "tool_pain_hiring");
  const rolePlan = plan.find((p) => p.type === "role_hiring") ?? toolPlan;
  if (!rolePlan) return null;
  const type: SignalTypeId = competitorHit && toolPlan ? "tool_pain_hiring" : rolePlan.type;
  const roles = plan.flatMap((p) => p.queries.jobs);
  const query = titleMatchesRole(e.title, roles);
  if (!query && !competitorHit) return { id: e.id, relevant: false, reason: "job title does not match a planned role", staffingAgency: false };
  return {
    id: e.id, relevant: true, company, domain: null, signalType: type, problemId: (type === "tool_pain_hiring" ? toolPlan : rolePlan)?.problemIds[0] ?? null,
    reason: competitorHit ? `Job post mentions ${competitorHit}, which suggests the team already works on this problem.` : `Open role matching "${query}" suggests the team this product serves is growing.`,
    staffingAgency: STAFFING.test(`${company} ${e.snippet.slice(0, 300)}`),
  };
}

async function classifyAndResolve(raw: RawEvent[], profile: ProductProfile, say: (s: string, m: string, l?: LogEntry["level"]) => void) {
  const planStr = profile.signalPlan.filter((p) => p.enabled).map((p) => `${p.type} → ${p.problemIds.join(",")} (${p.rationale})`).join("; ");
  const problems = profile.problems.map((p) => `${p.id}: ${p.problem}`).join("; ");
  const classified: Classified[] = [];
  const needAi: RawEvent[] = [];
  for (const e of raw) {
    const r = classifyJobByRule(e, profile);
    if (r) classified.push(r);
    else needAi.push(e);
  }
  say("classify", `${classified.length} job posts classified by rule; ${needAi.length} news/discussion items need AI`);
  // one AI call for the most recent non-job items (news, announcements, discussions)
  const batch = needAi.slice(0, 40);
  if (batch.length && timeLeft() > 60_000) {
    try {
      const r = await llmJson(ClassifySchema, "Event classification", classifyPrompt({ productSummary: `${profile.name}: ${profile.oneLiner}. Problems: ${problems}`, plan: planStr, events: batch }), 6000, "fast");
      classified.push(...(r.items as Classified[]));
    } catch (e) {
      say("classify", `News classification failed (${(e as Error).message.slice(0, 160)}); continuing with job signals only`, "warn");
    }
  } else if (batch.length) say("classify", "Skipped news classification to stay inside the time limit", "warn");

  const rawById = new Map(raw.map((e) => [e.id, e]));
  const companies = new Map<string, Company>();
  const events: SignalEvent[] = [];
  let dropped = 0, staffing = 0;
  for (const c of classified) {
    const r = rawById.get(c.id);
    if (!r) continue;
    if (!c.relevant || !c.company || !c.signalType) { dropped++; continue; }
    const name = c.company.trim();
    const key = companyKey(name); // name-keyed first; merged by domain after enrichment
    if (!companies.has(key)) companies.set(key, blankCompany(key, name, c.domain ?? undefined));
    const comp = companies.get(key)!;
    if (!comp.domain && c.domain) comp.domain = normalizeDomain(c.domain);
    if (c.staffingAgency) { if (!comp.flags.includes("staffing_agency")) comp.flags.push("staffing_agency"); staffing++; }
    events.push({
      id: r.id, companyKey: key, type: c.signalType, problemId: c.problemId ?? undefined, title: r.title, url: r.url, snippet: r.snippet,
      source: r.source, publishedAt: r.publishedAt!, discoveredAt: r.discoveredAt, repost: false, reliability: SOURCE_RELIABILITY[r.source],
      relevanceReason: c.reason, polarity: SIGNAL_BY_ID[c.signalType].polarity,
      foundVia: `${SOURCE_NAMES[r.source]} · search ${r.query.replace(/^(\w+):\s*/, '$1 "')}"`,
    });
  }
  say("classify", `${events.length} relevant events kept, ${dropped} dropped as irrelevant or unattributable${staffing ? `, ${staffing} from staffing agencies flagged` : ""}`);
  const deduped = dedupeEvents(events);
  if (deduped.removed) say("dedupe", `Merged ${deduped.removed} duplicate events (same job on several boards, reposts, or the same story from several outlets)`);
  return { companies: [...companies.values()], events: deduped.events, droppedIrrelevant: dropped };
}

export function blankCompany(key: string, name: string, domain?: string): Company {
  return { key, name, domain: normalizeDomain(domain), domainStatus: domain ? "inferred" : "unknown", matches: {}, flags: [], enrichedFrom: [] };
}

/** Same job across boards / reposts → keep the earliest date (true age). Same story across outlets → keep one, boost reliability. */
export function dedupeEvents(events: SignalEvent[]): { events: SignalEvent[]; removed: number } {
  const groups = new Map<string, SignalEvent[]>();
  for (const e of events) {
    const isJob = JOB_SIGNAL_TYPES.includes(e.type);
    const k = isJob ? `${e.companyKey}|job|${normTitle(e.title.replace(/ at .*$/i, ""))}` : `${e.companyKey}|${e.type}`;
    const arr = groups.get(k) ?? [];
    arr.push(e);
    groups.set(k, arr);
  }
  const out: SignalEvent[] = [];
  for (const [k, arr] of groups) {
    arr.sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
    if (k.includes("|job|")) {
      const first = arr[0];
      const last = arr[arr.length - 1];
      const spanDays = (Date.parse(last.publishedAt) - Date.parse(first.publishedAt)) / DAY;
      const best = arr.reduce((a, b) => (b.reliability > a.reliability ? b : a));
      out.push({ ...best, publishedAt: first.publishedAt, firstSeenAt: first.publishedAt, repost: spanDays > 7, reliability: Math.min(1, best.reliability + 0.05 * (arr.length - 1)) });
    } else {
      // cluster non-job events of the same type that happened within 5 days of each other
      let cluster: SignalEvent[] = [];
      const flush = () => {
        if (!cluster.length) return;
        const best = cluster.reduce((a, b) => (b.reliability > a.reliability ? b : a));
        out.push({ ...best, publishedAt: cluster[0].publishedAt, reliability: Math.min(1, best.reliability + 0.05 * (cluster.length - 1)), snippet: cluster.length > 1 ? `${best.snippet} · Also reported by ${cluster.length - 1} other source${cluster.length > 2 ? "s" : ""}.` : best.snippet });
        cluster = [];
      };
      for (const e of arr) {
        if (cluster.length && Date.parse(e.publishedAt) - Date.parse(cluster[0].publishedAt) > 5 * DAY) flush();
        cluster.push(e);
      }
      flush();
    }
  }
  return { events: out, removed: events.length - out.length };
}

function mergeCompanies(ca: Company[], ea: SignalEvent[], cb: Company[], eb: SignalEvent[]) {
  const map = new Map(ca.map((c) => [c.key, c]));
  for (const c of cb) if (!map.has(c.key)) map.set(c.key, c);
  const ids = new Set(ea.map((e) => e.id));
  return { companies: [...map.values()], events: dedupeEvents([...ea, ...eb.filter((e) => !ids.has(e.id))]).events };
}

// ======================================================================
async function enrich(
  companies: Company[], events: SignalEvent[], profile: ProductProfile, asOf: string, wanted: Set<string>, backtest: boolean,
  excluded: NearMiss[], status: SourceStatus[], say: (s: string, m: string, l?: LogEntry["level"]) => void,
) {
  // Preliminary intent-only ranking decides who is worth enriching (bounds cost)
  const prelim = companies
    .map((c) => ({ c, s: scoreCompany(c, events, profile, DEFAULT_WEIGHTS, asOf) }))
    .sort((a, b) => b.s.intent.raw - a.s.intent.raw);
  const MAX = 12;
  const already = companies.filter((c) => c.enrichedFrom.length);
  const todo = prelim.filter((x) => !x.c.enrichedFrom.length).slice(0, Math.max(0, MAX - already.length)).map((x) => x.c);
  const skipped = prelim.filter((x) => !x.c.enrichedFrom.length).slice(Math.max(0, MAX - already.length));
  for (const s of skipped) if (!excluded.some((e) => e.companyKey === s.c.key)) excluded.push({ companyKey: s.c.key, name: s.c.name, domain: s.c.domain, reason: "Weaker preliminary signals; not enriched (cost limit)", score: Math.round(s.s.intent.score) });

  // homepage fetch (robots-checked) for domain verification
  const homepages = new Map<string, string>();
  let fetched = 0;
  const t = Date.now();
  await mapLimit(todo, 4, async (c) => {
    if (!c.domain) return;
    const url = `https://${c.domain}`;
    try {
      if (!(await robotsAllowed(url))) return;
      const text = htmlToText(await http<string>(url, { as: "text", timeoutMs: 8000 }), 1500);
      homepages.set(c.key, text);
      fetched++;
      const tokens = normalizeName(c.name).split(" ").filter((w) => w.length > 2);
      if (tokens.length && tokens.some((w) => text.toLowerCase().includes(w))) c.domainStatus = "verified";
      c.enrichedFrom.push(url);
    } catch {
      /* unreachable homepage: domain stays inferred */
    }
  });
  upsertStatus(status, { id: "website", ok: true, calls: todo.filter((c) => c.domain).length, events: 0, errors: [], ms: Date.now() - t });
  say("enrich", `Fetched ${fetched} company homepages (robots.txt respected)`);

  // LLM profile + ICP judgement, 6 per call
  const groups: Company[][] = [];
  if (timeLeft() > 50_000) for (let i = 0; i < todo.length; i += 12) groups.push(todo.slice(i, i + 12));
  else say("enrich", "Skipped AI enrichment to stay inside the time limit; fit uses neutral priors", "warn");
  const icpStr = JSON.stringify({ industries: profile.icp.industries, sizeMin: profile.icp.sizeMin, sizeMax: profile.icp.sizeMax, regions: profile.icp.regions });
  await mapLimit(groups, 3, async (g) => {
    try {
      const r = await llmJson(EnrichSchema, "Company enrichment and ICP judgement", enrichPrompt({
        product: `${profile.name}: ${profile.oneLiner}`, icp: icpStr, poorFit: profile.poorFitSigns, competitors: profile.icp.competitors,
        dims: profile.rubric.dimensions.filter((d) => d.kind !== "size").map((d) => ({ id: d.id, question: d.question })),
        bands: profile.rubric.bands.map((b) => ({ id: b.id, description: b.description })),
        companies: g.map((c) => ({ key: c.key, name: c.name, domain: c.domain, homepage: homepages.get(c.key), eventTitles: events.filter((e) => e.companyKey === c.key).map((e) => e.title) })),
      }), 6000, "fast");
      for (const x of r.companies) {
        const c = g.find((y) => y.key === x.key);
        if (!c) continue;
        if (!c.domain && x.domain) { c.domain = normalizeDomain(x.domain); c.domainStatus = c.domain ? "inferred" : "unknown"; }
        c.description = x.description;
        c.industry = x.industry;
        c.sizeEstimate = x.sizeEstimate;
        c.region = x.region;
        c.stage = x.stage;
        const dimIds = new Set(profile.rubric.dimensions.map((d) => d.id));
        c.matches = Object.fromEntries(Object.entries(x.matches).filter(([k]) => dimIds.has(k)));
        c.band = profile.rubric.bands.some((b) => b.id === x.band) ? x.band : "other";
        if (x.sizeBasis) c.enrichedFrom.push(`size: ${x.sizeBasis}`);
        if (x.staffingAgency && !c.flags.includes("staffing_agency")) c.flags.push("staffing_agency");
        if (x.competitor && !c.flags.includes("competitor")) c.flags.push("competitor");
        if (!c.enrichedFrom.length) c.enrichedFrom.push("llm");
      }
    } catch (e) {
      say("enrich", `Enrichment batch failed: ${(e as Error).message}`, "warn");
      for (const c of g) if (!c.enrichedFrom.length) c.enrichedFrom.push("failed");
    }
  });

  // Input-driven flags (existing customers / competitors / exclusions)
  const listMatch = (c: Company, list: string[]) => list.some((x) => {
    const d = normalizeDomain(x);
    return (d && d === c.domain) || (normalizeName(x) && normalizeName(x) === normalizeName(c.name));
  });
  for (const c of companies) {
    if (listMatch(c, profile.icp.existingCustomers) && !c.flags.includes("existing_customer")) c.flags.push("existing_customer");
    if (listMatch(c, profile.icp.competitors) && !c.flags.includes("competitor")) c.flags.push("competitor");
    if ((listMatch(c, profile.icp.exclusions) || profile.icp.exclusions.some((x) => c.industry && c.industry.toLowerCase().includes(x.toLowerCase()))) && !c.flags.includes("excluded")) c.flags.push("excluded");
  }

  // Merge companies that turned out to share a domain
  const byDomain = new Map<string, Company>();
  const rekey = new Map<string, string>();
  for (const c of companies) {
    if (!c.domain) continue;
    const prev = byDomain.get(c.domain);
    if (prev) {
      rekey.set(c.key, prev.key);
      prev.flags = [...new Set([...prev.flags, ...c.flags])];
      prev.enrichedFrom = [...new Set([...prev.enrichedFrom, ...c.enrichedFrom])];
    } else byDomain.set(c.domain, c);
  }
  if (rekey.size) say("dedupe", `Merged ${rekey.size} company records that share a domain`);
  let merged = companies.filter((c) => !rekey.has(c.key));
  let evs = events.map((e) => (rekey.has(e.companyKey) ? { ...e, companyKey: rekey.get(e.companyKey)! } : e));

  // Confirm hiring on the company's own job board (ATS) and add dated postings as evidence
  const jobPlan = profile.signalPlan.filter((p) => p.enabled && JOB_SIGNAL_TYPES.includes(p.type));
  if (!backtest && wanted.has("ats") && jobPlan.length) {
    const roleQs = jobPlan.flatMap((p) => p.queries.jobs);
    const ta = Date.now();
    let found = 0, added = 0, calls = 0;
    const top = merged.filter((c) => todo.includes(c)).slice(0, 15);
    await mapLimit(top, 4, async (c) => {
      calls++;
      const r = await findAtsJobs(c.name, c.domain);
      if (!r) return;
      found++;
      c.enrichedFrom.push(`ats ${r.board}`);
      if (c.domainStatus !== "verified" && c.domain) c.domainStatus = "verified";
      const matches = matchRoles(r.jobs, roleQs).filter((j) => j.publishedAt && Date.parse(j.publishedAt) <= Date.parse(asOf));
      for (const j of matches.slice(0, 6)) {
        added++;
        evs.push({
          id: evId("ats", j.url), companyKey: c.key, type: "role_hiring", title: `${j.title} (company job board)`, url: j.url, snippet: `Listed on ${c.name}'s ${j.board} job board.`,
          source: "ats", publishedAt: j.publishedAt!, discoveredAt: new Date().toISOString(), repost: false, reliability: SOURCE_RELIABILITY.ats,
          relevanceReason: "Open role on the company's own job board that matches the product's buyer/user team.", polarity: 1,
          foundVia: `${c.name}'s own job board (${r.board.split(":")[0]}) · title matched a planned role`,
        });
      }
    });
    upsertStatus(status, { id: "ats", ok: true, calls, events: added, errors: [], ms: Date.now() - ta });
    say("enrich", `Company job boards: found ${found} of ${top.length}, added ${added} dated matching roles`);
    evs = dedupeEvents(evs).events;
  }

  // Negative-signal check for the strongest candidates
  if (wanted.has("gdelt") && timeLeft() > 90_000) {
    const top = merged.filter((c) => todo.includes(c)).slice(0, 12);
    const { gdelt } = await import("./sources/gdelt");
    const to = new Date(asOf);
    const ctx = { from: new Date(to.getTime() - 90 * DAY), to, maxPerQuery: 5 };
    const names = top.map((c) => `"${c.name.replace(/"/g, "")}"`).filter((n) => n.length > 5);
    const neg = names.length ? await gdelt.search([{ kind: "news" as const, q: `(${names.join(" OR ")}) (layoffs OR "hiring freeze" OR acquired OR "shuts down")` }], { ...ctx, maxPerQuery: 25 }) : { events: [], calls: 0, errors: [] };
    if (neg.events.length) {
      const r = await classifyAndResolve(neg.events, profile, say);
      let n = 0;
      for (const e of r.events) {
        if (e.polarity !== -1) continue;
        const target = top.find((c) => companyKey(c.name) === e.companyKey || normalizeName(c.name) === e.companyKey.slice(2));
        if (!target) continue;
        n++;
        evs.push({ ...e, companyKey: target.key });
        if (e.type === "acquired_or_shutdown" && !target.flags.includes("acquired_or_shutdown")) target.flags.push("acquired_or_shutdown");
      }
      say("enrich", `Negative-signal check on ${top.length} companies: ${n} negative events found`);
    } else say("enrich", `Negative-signal check on ${top.length} companies: none found`);
  }

  merged = merged.filter((c) => evs.some((e) => e.companyKey === c.key));
  return { companies: merged, events: evs };
}

// ======================================================================
export async function explainLead(profile: ProductProfile, c: Company, events: SignalEvent[], s: ScoreBreakdown): Promise<Explanation> {
  const top = [...events].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, 8);
  const out = await llmJson(ExplainSchema, "Lead explanation", explainPrompt({
    product: `${profile.name}: ${profile.oneLiner}`,
    problems: profile.problems.map((p) => `${p.id}: ${p.problem} (felt by ${p.whoFeelsIt})`).join("; "),
    company: `${c.name}${c.domain ? ` (${c.domain})` : ""}. ${c.description ?? ""} Industry: ${c.industry ?? "unknown"}. Size: ${c.sizeEstimate ?? "unknown"}. Region: ${c.region ?? "unknown"}. Industry band: ${profile.rubric.bands.find((b) => b.id === c.band)?.label ?? "other"}.`,
    score: `total ${s.total}/100, fit ${s.fit.score}, intent ${s.intent.score}, timing ${s.timing.score}, confidence ${s.confidence.score}; fit notes: ${s.fit.parts.map((p) => `${p.dim}: ${p.note}`).join("; ")}`,
    events: top.map((e) => ({ id: e.id, date: e.publishedAt.slice(0, 10), type: SIGNAL_BY_ID[e.type].label, title: e.title, url: e.url, reason: e.relevanceReason })),
  }), 2000);
  const ids = new Set(events.map((e) => e.id));
  const evidence = out.evidence.filter((x) => ids.has(x.eventId));
  const linted = lintAll({ ...out, evidence });
  return { ...linted.value, lintFlags: linted.flags };
}


/** One AI call that explains several leads at once (keeps free-tier runs inside the rate limit). */
export async function explainMany(profile: ProductProfile, items: { company: Company; events: SignalEvent[]; score: ScoreBreakdown }[]): Promise<Record<string, Explanation>> {
  if (!items.length) return {};
  const { z } = await import("zod");
  const schema = z.preprocess((v) => (Array.isArray(v) ? { leads: v } : v), z.object({ leads: z.array(ExplainSchema.extend({ key: z.string() })) }));
  const blocks = items.map(({ company: c, events, score: s }) => {
    const top = [...events].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, 5);
    return `### key=${c.key}\n${explainPrompt({
      product: `${profile.name}: ${profile.oneLiner}`, problems: "", company: `${c.name}${c.domain ? ` (${c.domain})` : ""}. ${c.description ?? ""} Industry: ${c.industry ?? "unknown"}. Size: ${c.sizeEstimate ?? "unknown"}. Region: ${c.region ?? "unknown"}.`,
      score: `total ${s.total}, fit ${s.fit.score}, intent ${s.intent.score}, timing ${s.timing.score}`,
      events: top.map((e) => ({ id: e.id, date: e.publishedAt.slice(0, 10), type: SIGNAL_BY_ID[e.type].label, title: e.title, url: e.url, reason: e.relevanceReason })),
    }).split("EVENTS (the only evidence you may cite):")[1]?.split("Rules:")[0] ?? ""}`;
  });
  const prompt = `Explain each lead below for this product and write an outreach angle.\n\nPRODUCT: ${profile.name}: ${profile.oneLiner}\nPROBLEMS: ${profile.problems.map((p) => `${p.id}: ${p.problem}`).join("; ")}\n\n${items.map((x, i) => `LEAD ${i + 1}: ${x.company.name}${x.company.domain ? ` (${x.company.domain})` : ""}, score ${x.score.total}\n${blocks[i]}`).join("\n")}\n\nRules: evidence = facts from that lead's events only, each with its eventId and date; inferences hedged ("suggests", "may"); never claim confirmed intent; angle ties one event to one problem; buyerRole is a role, not a person; draft max 90 words, references the public event, ends with a low-pressure question.\n\nReturn {"leads":[{"key","whyFit":[],"whyNow":[],"evidence":[{"text","eventId"}],"inferences":[],"angle","buyerRole","draft":{"subject","body"}}]} with one entry per lead key.`;
  const out = await llmJson(schema, "Lead explanations", prompt, 8000);
  const res: Record<string, Explanation> = {};
  for (const x of out.leads) {
    const item = items.find((i) => i.company.key === x.key);
    if (!item) continue;
    const ids = new Set(item.events.map((e) => e.id));
    const { key: _k, ...rest } = x;
    const linted = lintAll({ ...rest, evidence: rest.evidence.filter((e) => ids.has(e.eventId)) });
    res[x.key] = { ...linted.value, lintFlags: linted.flags };
  }
  return res;
}

/** Evidence-only explanation, built without AI, used when the AI step fails or time runs short. */
export function templateExplanation(profile: ProductProfile, c: Company, events: SignalEvent[], s: ScoreBreakdown): Explanation {
  const evs = [...events].filter((e) => e.polarity === 1).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, 4);
  const fresh = evs[0];
  const problem = profile.problems.find((p) => p.id === fresh?.problemId) ?? profile.problems[0];
  const fits = s.fit.parts.filter((p) => p.known && p.points >= p.max * 0.5).map((p) => `${p.dim}: ${p.note}`);
  return {
    whyFit: fits.length ? fits.slice(0, 3) : ["Fit is mostly unverified; dimensions without evidence use a neutral prior."],
    whyNow: evs.slice(0, 3).map((e) => `${SIGNAL_BY_ID[e.type].label} on ${e.publishedAt.slice(0, 10)}.`),
    evidence: evs.map((e) => ({ text: `${e.publishedAt.slice(0, 10)}: ${e.title}`, eventId: e.id })),
    inferences: [evs[0]?.relevanceReason || "These signals may indicate the problem the product solves.", `This suggests ${c.name} may be facing: ${problem?.problem ?? "the product's core problem"}.`],
    angle: fresh ? `Reference the ${SIGNAL_BY_ID[fresh.type].label.toLowerCase()} (${fresh.publishedAt.slice(0, 10)}) and how teams handle "${problem?.problem ?? "this"}" at that stage.` : "Open with the product's core problem.",
    buyerRole: profile.buyerRoles[0] ?? profile.icp.buyerTitles[0] ?? "Head of the relevant team",
    draft: {
      subject: `${c.name}: ${fresh ? SIGNAL_BY_ID[fresh.type].label.toLowerCase() : "a quick question"}`,
      body: `Hi, I noticed ${fresh ? `"${fresh.title}" (${fresh.publishedAt.slice(0, 10)})` : "your team's recent activity"}. Teams at that stage often run into ${problem?.problem.toLowerCase() ?? "this problem"}. ${profile.name} helps with exactly that. Would a short look be useful, or is the timing off?`,
    },
    lintFlags: ["evidence-only (no AI)"],
  };
}
