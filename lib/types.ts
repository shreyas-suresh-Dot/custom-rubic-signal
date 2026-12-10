// Shared data model for the whole pipeline (server and client).

export type SourceId = "hn" | "remotive" | "remoteok" | "gdelt" | "exa" | "ats" | "website";

export type SignalTypeId =
  | "role_hiring"
  | "tool_pain_hiring"
  | "leadership_hire"
  | "funding"
  | "expansion"
  | "launch"
  | "pain_discussion"
  | "usage_growth"
  | "compliance"
  | "layoffs"
  | "hiring_freeze"
  | "competitor_adopted"
  | "acquired_or_shutdown";

export interface ICP {
  industries: string[];
  sizeMin?: number;
  sizeMax?: number;
  regions: string[];
  buyerTitles: string[];
  exclusions: string[]; // companies or segments to exclude
  existingCustomers: string[];
  competitors: string[];
}

export interface RunInput {
  companyName?: string; // the vendor's company or product name; the site and third-party sources are found from it
  productUrl?: string;
  productDescription?: string;
  icp?: Partial<ICP>;
  windowDays?: number; // how far back to look for signals (default 60)
  asOf?: string; // ISO date; backtest mode pretends "today" is this date
  sources?: SourceId[];
  minLeads?: number; // default 5
  force?: boolean; // bypass run cache
}

export interface Problem {
  id: string;
  problem: string;
  whoFeelsIt: string;
  sourceIds: string[]; // which product sources support this problem
}

export interface ProductSource {
  id: string; // s1, s2…
  url: string;
  title: string;
  kind: "official" | "third_party";
  origin: SourceId;
}

// ---------- Custom rubric (designed per product by the LLM, bounded and normalised in code) ----------
export type DimKind = "industry" | "size" | "region" | "custom" | "poor_fit";

export interface RubricDimension {
  id: string;
  label: string;
  kind: DimKind;
  points: number; // all dimensions sum to 100
  question: string; // what is judged for each prospect
}

export interface IndustryBand {
  id: string;
  label: string;
  description: string; // which prospects belong in this band
  signalMultipliers: Partial<Record<SignalTypeId, number>>; // 0.5–1.5
  dimensionMultipliers: Record<string, number>; // 0.5–1.5 per dimension id
  rationale: string;
}

export interface Rubric {
  dimensions: RubricDimension[];
  bands: IndustryBand[];
  components: { fit: number; intent: number; timing: number }; // sum to 1
  rationale: string;
  adjustments: string[]; // what code changed to keep the rubric in bounds
}

export interface PlannedSignal {
  type: SignalTypeId;
  problemIds: string[];
  relevance: number; // 0..1
  halfLifeDays: number;
  rationale: string;
  queries: { jobs: string[]; news: string[]; discussions: string[] };
  enabled: boolean;
}

export interface ProductProfile {
  name: string;
  officialUrl?: string;
  sources: ProductSource[];
  rubric: Rubric;
  oneLiner: string;
  problems: Problem[];
  buyerRoles: string[];
  signalPlan: PlannedSignal[];
  poorFitSigns: string[];
  icp: ICP;
  icpInferred: boolean;
  warnings: string[];
}

export interface RawEvent {
  id: string;
  source: SourceId;
  url: string;
  title: string;
  snippet: string;
  publishedAt: string | null;
  discoveredAt: string;
  companyHint?: string;
  query: string;
}

export type DomainStatus = "verified" | "inferred" | "unknown";

export interface SignalEvent {
  id: string;
  companyKey: string;
  type: SignalTypeId;
  problemId?: string;
  title: string;
  url: string;
  snippet: string;
  source: SourceId;
  publishedAt: string; // date the event happened / was published (drives decay)
  discoveredAt: string; // when we found it
  repost: boolean;
  firstSeenAt?: string;
  reliability: number; // 0..1, per source
  relevanceReason: string; // LLM's reason the event matters for this product (inference)
  polarity: 1 | -1;
  foundVia?: string; // provenance: which source and which search found it
  verification?: Verification;
}

export interface Verification {
  status: "verified" | "live" | "dead" | "unreachable" | "not_checked";
  note: string;
  checkedAt: string;
  httpStatus?: number;
}

export type Verdict = "yes" | "partial" | "no" | "unknown";

export interface Company {
  key: string;
  name: string;
  domain?: string;
  domainStatus: DomainStatus;
  description?: string;
  industry?: string;
  sizeEstimate?: number | null;
  region?: string;
  stage?: string;
  band?: string; // industry band id from the rubric
  matches: Record<string, { verdict: Verdict; reason: string }>; // per rubric dimension id; for poor_fit "yes" = none found
  flags: string[]; // e.g. staffing_agency, competitor, existing_customer
  enrichedFrom: string[]; // urls / sources used for enrichment
}

export interface Weights {
  fit: number;
  intent: number;
  timing: number;
  stackBonus: number; // multiplier added to intent when 2+ distinct positive signal types
  unknownPrior: number; // share of points given to unknown fit dimensions
  diminishing: number; // each extra event of the same type is multiplied by this^k
  intentSaturation: number; // raw intent that maps to ~63% of max
  negativePenalty: number; // max points removed by negative signals
  highAt: number; // 30-day likelihood score needed for High
  mediumAt: number; // … for Medium
  freshDays: number; // High also needs a relevant signal at most this many days old
  highMinFit: number; // High also needs fit at least this (unknown fit cannot be High)
}

export interface FitPart {
  id: string;
  kind: DimKind;
  dim: string;
  points: number;
  max: number;
  known: boolean;
  note: string;
}

export interface Contribution {
  eventId: string;
  type: SignalTypeId;
  ageDays: number;
  relevance: number; // plan relevance × band multiplier
  bandMultiplier: number;
  decay: number;
  reliability: number;
  sameTypeFactor: number;
  value: number;
  polarity: 1 | -1;
}

export type Window30 = "High" | "Medium" | "Low";

export interface ScoreBreakdown {
  fit: { score: number; parts: FitPart[]; band?: string };
  intent: { score: number; raw: number; stacked: boolean; distinctTypes: number; contributions: Contribution[]; byType: Partial<Record<SignalTypeId, number>> };
  timing: { score: number; freshestDays: number | null };
  negative: { penalty: number; contributions: Contribution[] };
  total: number;
  confidence: { score: number; notes: string[] };
  likelihood: { score: number; reason: string; missingForHigh: string[] };
  window30d: Window30;
}

export interface Explanation {
  whyFit: string[];
  whyNow: string[];
  evidence: { text: string; eventId: string }[];
  inferences: string[];
  angle: string;
  buyerRole: string;
  draft: { subject: string; body: string };
  lintFlags: string[];
}

export interface Lead {
  companyKey: string;
  rank: number;
  score: ScoreBreakdown;
}

export interface NearMiss {
  companyKey: string;
  name: string;
  domain?: string;
  reason: string;
  score?: number;
}

export interface SourceStatus {
  id: SourceId;
  ok: boolean;
  calls: number;
  events: number;
  errors: string[];
  ms: number;
}

export interface LogEntry {
  t: string;
  stage: string;
  level: "info" | "warn" | "error";
  msg: string;
}

export interface RunResult {
  runId: string;
  sample?: boolean;
  input: RunInput;
  asOf: string;
  generatedAt: string;
  profile: ProductProfile;
  companies: Company[];
  events: SignalEvent[];
  explanations: Record<string, Explanation>;
  excluded: NearMiss[]; // excluded before scoring (hard filters)
  sources: SourceStatus[];
  log: LogEntry[];
  widening: string[];
  rankOptions: { relaxFit: boolean; recencyLimitDays: number };
  weights: Weights;
  stats: Record<string, number>;
}

export type StreamMsg =
  | { kind: "log"; entry: LogEntry }
  | { kind: "stage"; stage: string; status: "start" | "done"; detail?: string }
  | { kind: "result"; result: RunResult }
  | { kind: "error"; message: string };
