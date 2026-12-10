import type { SignalTypeId, SourceId, Weights } from "./types";

// Generic signal library: the pipeline only ever reasons in these types, which is what
// lets it work on a product it has never seen. Stage 1 picks and weights them per product.

export interface SignalTypeDef {
  id: SignalTypeId;
  label: string;
  polarity: 1 | -1;
  halfLifeDays: number;
  sources: SourceId[];
  description: string;
}

export const SIGNAL_LIBRARY: SignalTypeDef[] = [
  { id: "role_hiring", label: "Hiring for the role the product supports", polarity: 1, halfLifeDays: 21, sources: ["remotive", "remoteok", "hn", "ats", "exa"], description: "Open roles for the team that would use or buy the product (e.g. 3 SDR openings for a sales-automation tool)." },
  { id: "tool_pain_hiring", label: "Job post names a tool, migration or pain", polarity: 1, halfLifeDays: 30, sources: ["remotive", "remoteok", "hn", "ats", "exa"], description: "A job description mentions a competitor, a migration, or the exact problem the product solves." },
  { id: "leadership_hire", label: "New leader in the buying function", polarity: 1, halfLifeDays: 60, sources: ["gdelt", "exa"], description: "A new VP / Head of the function that buys the product; new leaders re-evaluate tools in their first 90 days." },
  { id: "funding", label: "Funding round", polarity: 1, halfLifeDays: 45, sources: ["gdelt", "exa", "hn"], description: "A raise that funds growth in the function the product serves." },
  { id: "expansion", label: "Expansion (office, market, product line)", polarity: 1, halfLifeDays: 30, sources: ["gdelt", "exa"], description: "New office, new country, new segment or product line that creates the problem." },
  { id: "launch", label: "Product launch", polarity: 1, halfLifeDays: 30, sources: ["hn", "exa", "gdelt"], description: "A launch that creates new workload the product addresses." },
  { id: "pain_discussion", label: "Public discussion of the pain", polarity: 1, halfLifeDays: 14, sources: ["hn", "exa"], description: "Someone at the company publicly describes the problem or asks for a solution." },
  { id: "usage_growth", label: "Usage / adoption growth", polarity: 1, halfLifeDays: 21, sources: ["exa", "hn"], description: "Fast growth in users, downloads or traffic that strains the function the product supports." },
  { id: "compliance", label: "Compliance or regulatory deadline", polarity: 1, halfLifeDays: 45, sources: ["gdelt", "exa", "remotive", "remoteok", "ats"], description: "A certification, audit or regulation that forces a change the product helps with." },
  { id: "layoffs", label: "Layoffs", polarity: -1, halfLifeDays: 60, sources: ["gdelt", "exa", "hn"], description: "Headcount cuts: budgets are likely frozen." },
  { id: "hiring_freeze", label: "Hiring freeze or cost cutting", polarity: -1, halfLifeDays: 60, sources: ["gdelt", "exa"], description: "Announced freeze or cost-cutting programme." },
  { id: "competitor_adopted", label: "Recently adopted a competitor", polarity: -1, halfLifeDays: 90, sources: ["gdelt", "exa", "hn"], description: "Just bought or rolled out a competing product: lower near-term intent (flag as a switch candidate later)." },
  { id: "acquired_or_shutdown", label: "Acquired or shutting down", polarity: -1, halfLifeDays: 120, sources: ["gdelt", "exa", "hn"], description: "Company is being acquired or closing." },
];

export const SHORT_LABEL: Record<SignalTypeId, string> = {
  role_hiring: "Hiring", tool_pain_hiring: "Tool/pain post", leadership_hire: "New leader", funding: "Funding", expansion: "Expansion",
  launch: "Launch", pain_discussion: "Discussion", usage_growth: "Growth", compliance: "Compliance", layoffs: "Layoffs",
  hiring_freeze: "Freeze", competitor_adopted: "Competitor", acquired_or_shutdown: "Acquired",
};

export const SIGNAL_BY_ID = Object.fromEntries(SIGNAL_LIBRARY.map((s) => [s.id, s])) as Record<SignalTypeId, SignalTypeDef>;
export const SIGNAL_IDS = SIGNAL_LIBRARY.map((s) => s.id) as [SignalTypeId, ...SignalTypeId[]];
export const JOB_SIGNAL_TYPES: SignalTypeId[] = ["role_hiring", "tool_pain_hiring"];

// How much we trust each source as evidence that an event happened on the stated date.
export const SOURCE_RELIABILITY: Record<SourceId, number> = {
  ats: 1.0, // the company's own job board
  website: 0.95,
  exa: 0.8,
  gdelt: 0.8,
  remotive: 0.85,
  remoteok: 0.75,
  hn: 0.7,
};

export const DEFAULT_WEIGHTS: Weights = {
  fit: 0.4,
  intent: 0.45,
  timing: 0.15,
  stackBonus: 0.15,
  unknownPrior: 0.4,
  diminishing: 0.6,
  intentSaturation: 1.0,
  negativePenalty: 30,
  highAt: 60,
  mediumAt: 40,
  freshDays: 21,
  highMinFit: 55,
};

export const FIT_DIMENSIONS = { industry: 35, size: 30, region: 20, poorFit: 15 } as const;
