// Deterministic scoring. Pure functions: run on the server and again in the browser
// whenever the user edits weights, so re-ranking is instant and reproducible.
import { SIGNAL_BY_ID } from "./signals";
import type {
  Company, Contribution, FitPart, ICP, IndustryBand, Lead, NearMiss, PlannedSignal, ProductProfile, Rubric,
  ScoreBreakdown, SignalEvent, SignalTypeId, Verdict, Weights, Window30,
} from "./types";

const DAY = 86_400_000;

export function ageDays(publishedAt: string, asOf: string): number {
  return Math.max(0, (Date.parse(asOf) - Date.parse(publishedAt)) / DAY);
}

export function decay(age: number, halfLife: number): number {
  return Math.pow(0.5, age / Math.max(1, halfLife));
}

const VERDICT_VALUE: Record<Exclude<Verdict, "unknown">, number> = { yes: 1, partial: 0.5, no: 0 };

export function sizeVerdict(size: number | null | undefined, icp: ICP): { verdict: Verdict; reason: string } {
  if (size == null || !Number.isFinite(size)) return { verdict: "unknown", reason: "Headcount not found" };
  const { sizeMin, sizeMax } = icp;
  if (sizeMin == null && sizeMax == null) return { verdict: "yes", reason: `~${size} employees; ICP sets no size range` };
  const lo = sizeMin ?? 0, hi = sizeMax ?? Infinity;
  const range = `${lo}–${hi === Infinity ? "∞" : hi}`;
  if (size >= lo && size <= hi) return { verdict: "yes", reason: `~${size} employees, inside ${range}` };
  const near = size >= lo * 0.5 && size <= (hi === Infinity ? Infinity : hi * 1.5);
  return near ? { verdict: "partial", reason: `~${size} employees, just outside ${range}` } : { verdict: "no", reason: `~${size} employees, outside ${range}` };
}

export function bandOf(c: Company, rubric: Rubric): IndustryBand {
  return rubric.bands.find((b) => b.id === c.band) ?? rubric.bands.find((b) => b.id === "other") ?? rubric.bands[0];
}

/** Fit 0–100 from the product's custom rubric; the company's industry band re-weights dimensions (renormalised to 100). */
export function scoreFit(c: Company, profile: ProductProfile, w: Weights): { score: number; parts: FitPart[]; band?: string } {
  const band = bandOf(c, profile.rubric);
  const eff = profile.rubric.dimensions.map((d) => ({ d, m: band?.dimensionMultipliers[d.id] ?? 1 }));
  const scale = 100 / eff.reduce((s, x) => s + x.d.points * x.m, 0);
  const parts: FitPart[] = eff.map(({ d, m }) => {
    const max = round(d.points * m * scale, 1);
    const v = d.kind === "size" ? sizeVerdict(c.sizeEstimate, profile.icp) : c.matches[d.id] ?? { verdict: "unknown" as const, reason: "" };
    if (v.verdict === "unknown") return { id: d.id, kind: d.kind, dim: d.label, max, points: round(max * w.unknownPrior, 1), known: false, note: v.reason || "No evidence; neutral prior applied" };
    return { id: d.id, kind: d.kind, dim: d.label, max, points: round(max * VERDICT_VALUE[v.verdict], 1), known: true, note: v.reason };
  });
  return { score: round(parts.reduce((s, p) => s + p.points, 0)), parts, band: band?.id };
}

export interface ScoreOptions {
  allowedTypes?: SignalTypeId[]; // restrict to these signal types (single-signal comparison)
}

function planFor(plan: PlannedSignal[], type: SignalTypeId): PlannedSignal | undefined {
  return plan.find((p) => p.type === type && p.enabled);
}

export function scoreCompany(
  c: Company, events: SignalEvent[], profile: ProductProfile, w: Weights, asOf: string, opts: ScoreOptions = {},
): ScoreBreakdown {
  const fit = scoreFit(c, profile, w);
  const band = bandOf(c, profile.rubric);
  // allowedTypes isolates or mixes positive signal types; negative signals always count
  const mine = events.filter((e) => e.companyKey === c.key && (!opts.allowedTypes || e.polarity === -1 || opts.allowedTypes.includes(e.type)));

  // Per-event contribution = relevance × recency decay × source reliability × same-type diminishing factor
  const byType = new Map<SignalTypeId, Contribution[]>();
  for (const e of mine) {
    const p = planFor(profile.signalPlan, e.type);
    const def = SIGNAL_BY_ID[e.type];
    if (!def) continue;
    if (def.polarity === 1 && !p) continue; // signal type not in this product's plan (or disabled)
    const bandMultiplier = band?.signalMultipliers[e.type] ?? 1;
    const relevance = Math.min(1.2, (p ? p.relevance : 0.8) * bandMultiplier); // negatives count even if not planned
    const half = p ? p.halfLifeDays : def.halfLifeDays;
    const age = ageDays(e.publishedAt, asOf);
    const d = decay(age, half);
    const base = relevance * d * e.reliability;
    const arr = byType.get(e.type) ?? [];
    arr.push({ eventId: e.id, type: e.type, ageDays: round(age, 1), relevance: round(relevance, 3), bandMultiplier, decay: round(d, 3), reliability: e.reliability, sameTypeFactor: 1, value: base, polarity: def.polarity });
    byType.set(e.type, arr);
  }
  const positives: Contribution[] = [];
  const negatives: Contribution[] = [];
  for (const arr of byType.values()) {
    arr.sort((a, b) => b.value - a.value);
    arr.forEach((ct, k) => {
      ct.sameTypeFactor = round(Math.pow(w.diminishing, k), 3);
      ct.value = round(ct.value * ct.sameTypeFactor, 4);
      (ct.polarity === 1 ? positives : negatives).push(ct);
    });
  }
  positives.sort((a, b) => b.value - a.value);

  const raw = positives.reduce((s, c2) => s + c2.value, 0);
  const intentByType: Partial<Record<SignalTypeId, number>> = {};
  for (const p of positives) intentByType[p.type] = round((intentByType[p.type] ?? 0) + p.value, 4);
  const distinctTypes = new Set(positives.filter((p) => p.value >= 0.05).map((p) => p.type)).size;
  const stacked = distinctTypes >= 2;
  let intent = 100 * (1 - Math.exp(-raw / Math.max(0.1, w.intentSaturation)));
  if (stacked) intent = Math.min(100, intent * (1 + w.stackBonus));

  const relevantFresh = positives.filter((p) => p.relevance >= 0.3).map((p) => p.ageDays);
  const freshest = relevantFresh.length ? Math.min(...relevantFresh) : null;
  const timing = freshest == null ? 0 : freshest < 14 ? 100 : freshest < 30 ? 65 : freshest < 60 ? 30 : 0;

  const negRaw = negatives.reduce((s, n) => s + n.value, 0);
  const penalty = round(Math.min(w.negativePenalty, negRaw * w.negativePenalty));

  const total = clamp(round(fit.score * w.fit + intent * w.intent + timing * w.timing - penalty), 0, 100);

  // Confidence: how much of this score rests on evidence (kept separate from the score itself)
  const knownDims = fit.parts.filter((p) => p.known).length / fit.parts.length;
  const distinctSources = new Set(mine.map((e) => e.source)).size;
  const avgRel = mine.length ? mine.reduce((s, e) => s + e.reliability, 0) / mine.length : 0;
  const conf = round(knownDims * 40 + (Math.min(3, distinctSources) / 3) * 30 + avgRel * 20 + (c.domainStatus === "verified" ? 10 : 0));
  const notes: string[] = [];
  notes.push(`${Math.round(knownDims * 4)}/4 fit dimensions backed by evidence`);
  notes.push(`${distinctSources} independent source${distinctSources === 1 ? "" : "s"}`);
  notes.push(c.domainStatus === "verified" ? "Domain verified" : c.domainStatus === "inferred" ? "Domain inferred, not verified" : "Domain unknown");

  const like = likelihood30(fit.score, round(intent), timing, freshest, stacked, w);
  return {
    fit,
    intent: { score: round(intent), raw: round(raw, 3), stacked, distinctTypes, contributions: positives, byType: intentByType },
    timing: { score: timing, freshestDays: freshest == null ? null : round(freshest, 1) },
    negative: { penalty, contributions: negatives },
    total,
    confidence: { score: conf, notes },
    likelihood: { score: like.score, reason: like.reason, missingForHigh: like.missing },
    window30d: like.label,
  };
}

/**
 * 30-day likelihood: driven by intent and timing (is something happening now?), with fit as a smaller factor.
 * score = 0.5·intent + 0.35·timing + 0.15·fit. High needs score ≥ highAt, a relevant signal ≤ freshDays old, and fit ≥ highMinFit.
 * It is a prediction from public signals, never confirmed purchase intent.
 */
export function likelihood30(fit: number, intent: number, timing: number, freshestDays: number | null, stacked: boolean, w: Weights) {
  const score = round(0.5 * intent + 0.35 * timing + 0.15 * fit);
  const fresh = freshestDays != null && freshestDays <= w.freshDays;
  const missing: string[] = [];
  if (score < w.highAt) missing.push(`likelihood score ${score} < ${w.highAt}`);
  if (!fresh) missing.push(freshestDays == null ? "no relevant signal" : `freshest signal is ${Math.round(freshestDays)} days old (needs ≤ ${w.freshDays})`);
  const minFit = w.highMinFit ?? 55;
  if (fit < minFit) missing.push(`fit ${fit} < ${minFit}: not enough evidence the company matches the ICP`);
  if (intent < 50 && !stacked) missing.push("only one signal type, or weak intent: a second, independent signal would help");
  const label: Window30 = score >= w.highAt && fresh && fit >= minFit ? "High" : score >= w.mediumAt ? "Medium" : "Low";
  const reason = `${score}/100 = 0.5×intent ${intent} + 0.35×timing ${timing} + 0.15×fit ${fit}${freshestDays != null ? `; freshest signal ${Math.round(freshestDays)}d` : ""}`;
  return { score, label, reason, missing: label === "High" ? [] : missing };
}

export interface RankOptions extends ScoreOptions {
  relaxFit?: boolean;
  recencyLimitDays?: number; // drop companies with no positive event this recent (default 90)
}

export function rank(
  companies: Company[], events: SignalEvent[], profile: ProductProfile, w: Weights, asOf: string, opts: RankOptions = {},
): { leads: Lead[]; nearMisses: NearMiss[] } {
  const leads: Lead[] = [];
  const nearMisses: NearMiss[] = [];
  const limit = opts.recencyLimitDays ?? 90;
  for (const c of companies) {
    const s = scoreCompany(c, events, profile, w, asOf, opts);
    const reason = hardFilter(c, s, limit, opts.relaxFit);
    if (reason) nearMisses.push({ companyKey: c.key, name: c.name, domain: c.domain, reason, score: s.total });
    else leads.push({ companyKey: c.key, rank: 0, score: s });
  }
  leads.sort((a, b) => b.score.total - a.score.total || b.score.confidence.score - a.score.confidence.score || a.companyKey.localeCompare(b.companyKey));
  leads.forEach((l, i) => (l.rank = i + 1));
  nearMisses.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return { leads, nearMisses };
}

function hardFilter(c: Company, s: ScoreBreakdown, limitDays: number, relaxFit?: boolean): string | null {
  if (c.flags.includes("existing_customer")) return "Existing customer (excluded by input)";
  if (c.flags.includes("competitor")) return "Competitor (excluded by input)";
  if (c.flags.includes("excluded")) return "Matches an ICP exclusion";
  if (c.flags.includes("staffing_agency")) return "Staffing / recruiting agency posting on behalf of others";
  if (c.flags.includes("acquired_or_shutdown")) return "Acquired or shutting down";
  const pos = s.intent.contributions;
  if (!pos.length) return "No relevant positive signal";
  if (Math.min(...pos.map((p) => p.ageDays)) > limitDays) return `Freshest signal older than ${limitDays} days`;
  if (!relaxFit) {
    const ind = s.fit.parts.find((p) => p.kind === "industry" && p.known && p.points === 0);
    if (ind) return `Outside ICP industry: ${ind.note}`;
    const size = s.fit.parts.find((p) => p.kind === "size" && p.known && p.points === 0);
    if (size) return `Outside ICP size range: ${size.note}`;
  }
  return null;
}

/** Intent of each lead with every positive signal type isolated, plus the lift from mixing them. */
export function mixLift(c: Company, events: SignalEvent[], profile: ProductProfile, w: Weights, asOf: string, mix: SignalTypeId[]) {
  const mixed = scoreCompany(c, events, profile, w, asOf, { allowedTypes: mix });
  const solos = mix.map((t) => ({ type: t, s: scoreCompany(c, events, profile, w, asOf, { allowedTypes: [t] }) }));
  const best = solos.reduce((a, b) => (b.s.total > a.s.total ? b : a), solos[0]);
  return { mixed: mixed.total, bestSingle: best?.s.total ?? 0, bestType: best?.type, lift: round(mixed.total - (best?.s.total ?? 0), 1) };
}

export function rankDelta(a: Lead[], b: Lead[]): Record<string, number | null> {
  const pos = new Map(b.map((l) => [l.companyKey, l.rank]));
  const out: Record<string, number | null> = {};
  for (const l of a) {
    const r = pos.get(l.companyKey);
    out[l.companyKey] = r == null ? null : r - l.rank; // positive = moved up when using all signals
  }
  return out;
}

export function compare(a: ScoreBreakdown, b: ScoreBreakdown, w: Weights) {
  const rows = [
    { label: "Fit (weighted)", a: a.fit.score * w.fit, b: b.fit.score * w.fit },
    { label: "Intent (weighted)", a: a.intent.score * w.intent, b: b.intent.score * w.intent },
    { label: "Timing (weighted)", a: a.timing.score * w.timing, b: b.timing.score * w.timing },
    { label: "Negative penalty", a: -a.negative.penalty, b: -b.negative.penalty },
  ].map((r) => ({ ...r, a: round(r.a, 1), b: round(r.b, 1), diff: round(r.a - r.b, 1) }));
  const fitDims = a.fit.parts.map((p) => { const q = b.fit.parts.find((x) => x.id === p.id)?.points ?? 0; return { label: p.dim, a: p.points, b: q, diff: round(p.points - q, 1) }; });
  return { rows, fitDims, totalDiff: round(a.total - b.total, 1) };
}

export function round(n: number, dp = 0) {
  const f = Math.pow(10, dp);
  return Math.round(n * f) / f;
}
function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n));
}
