// Custom rubric: the LLM proposes fit dimensions, industry bands and component weights for each product.
// Code then bounds and normalises everything, so scoring stays deterministic, comparable and explainable.
import { SIGNAL_BY_ID } from "./signals";
import type { DimKind, ICP, IndustryBand, Rubric, RubricDimension, SignalTypeId } from "./types";

export const BOUNDS = {
  dimPoints: [5, 40] as const,
  dims: [3, 7] as const,
  bands: [1, 4] as const,
  multiplier: [0.5, 1.5] as const,
  fit: [0.25, 0.5] as const,
  intent: [0.35, 0.6] as const,
  timing: [0.1, 0.25] as const,
};

const clamp = (n: number, [lo, hi]: readonly [number, number]) => Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : lo));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "dim";

export interface RawRubric {
  dimensions: { label: string; kind: DimKind; points: number; question: string }[];
  bands: { label: string; description: string; signalMultipliers: Record<string, number>; dimensionMultipliers: Record<string, number>; rationale: string }[];
  components: { fit: number; intent: number; timing: number };
  rationale: string;
}

export function defaultRubric(icp: ICP): Rubric {
  return normalizeRubric({
    dimensions: [
      { label: "Industry match", kind: "industry", points: 35, question: `Is the company in one of: ${icp.industries.join(", ") || "the target industries"}?` },
      { label: "Company size", kind: "size", points: 30, question: "Is headcount inside the ICP range?" },
      { label: "Region", kind: "region", points: 20, question: `Is it based in: ${icp.regions.join(", ") || "a target region"}?` },
      { label: "No poor-fit signs", kind: "poor_fit", points: 15, question: "Is it free of the product's poor-fit signs?" },
    ],
    bands: [{ label: "All prospects", description: "Every company", signalMultipliers: {}, dimensionMultipliers: {}, rationale: "Default single band." }],
    components: { fit: 0.4, intent: 0.45, timing: 0.15 },
    rationale: "Default rubric (no product-specific rubric available).",
  }, icp);
}

export function normalizeRubric(raw: RawRubric, icp: ICP): Rubric {
  const adjustments: string[] = [];

  // ---- dimensions ----
  const seen = new Set<string>();
  let dims: RubricDimension[] = raw.dimensions.slice(0, BOUNDS.dims[1]).map((d) => {
    let id = slug(d.label);
    while (seen.has(id)) id += "_2";
    seen.add(id);
    const pts = clamp(d.points, BOUNDS.dimPoints);
    if (pts !== d.points) adjustments.push(`"${d.label}" points clamped from ${d.points} to ${pts}`);
    return { id, label: d.label, kind: d.kind, points: pts, question: d.question };
  });
  const ensure = (kind: DimKind, label: string, points: number, question: string) => {
    if (!dims.some((d) => d.kind === kind)) {
      dims.push({ id: slug(label), label, kind, points, question });
      adjustments.push(`Added required dimension "${label}"`);
    }
  };
  ensure("industry", "Industry match", 25, `Is the company in one of the ICP industries (${icp.industries.join(", ") || "inferred"})?`);
  ensure("poor_fit", "No poor-fit signs", 10, "Is it free of the product's poor-fit signs?");
  if (icp.sizeMin != null || icp.sizeMax != null) ensure("size", "Company size", 20, "Is headcount inside the ICP range?");
  // only one size dimension (it is computed, not judged)
  const sizeDims = dims.filter((d) => d.kind === "size");
  if (sizeDims.length > 1) { dims = dims.filter((d) => d.kind !== "size" || d === sizeDims[0]); adjustments.push("Kept one size dimension"); }
  while (dims.length < BOUNDS.dims[0]) {
    dims.push({ id: `region${dims.length}`, label: "Region", kind: "region", points: 15, question: "Is it in an ICP region?" });
    adjustments.push("Added region to reach the minimum of 3 dimensions");
  }
  const total = dims.reduce((s, d) => s + d.points, 0);
  dims = dims.map((d) => ({ ...d, points: Math.round((d.points / total) * 100) }));
  const drift = 100 - dims.reduce((s, d) => s + d.points, 0);
  if (drift) dims.sort((a, b) => b.points - a.points)[0].points += drift;
  const ids = new Set(dims.map((d) => d.id));

  // ---- bands ----
  const bseen = new Set<string>();
  const bands: IndustryBand[] = raw.bands.slice(0, BOUNDS.bands[1]).map((b) => {
    let id = slug(b.label);
    while (bseen.has(id)) id += "_2";
    bseen.add(id);
    const sm: Partial<Record<SignalTypeId, number>> = {};
    for (const [k, v] of Object.entries(b.signalMultipliers ?? {})) {
      if (!SIGNAL_BY_ID[k as SignalTypeId]) continue;
      const c = clamp(v, BOUNDS.multiplier);
      if (c !== v) adjustments.push(`Band "${b.label}": ${k} multiplier clamped to ${c}`);
      sm[k as SignalTypeId] = c;
    }
    const dm: Record<string, number> = {};
    for (const [k, v] of Object.entries(b.dimensionMultipliers ?? {})) {
      const key = ids.has(k) ? k : ids.has(slug(k)) ? slug(k) : dims.find((d) => d.label.toLowerCase() === k.toLowerCase())?.id;
      if (!key) continue;
      dm[key] = clamp(v, BOUNDS.multiplier);
    }
    return { id, label: b.label, description: b.description, signalMultipliers: sm, dimensionMultipliers: dm, rationale: b.rationale };
  });
  if (!bands.some((b) => b.id === "other")) bands.push({ id: "other", label: "Other / unclassified", description: "Companies that fit no band above", signalMultipliers: {}, dimensionMultipliers: {}, rationale: "Neutral weights." });

  // ---- component weights ----
  let { fit, intent, timing } = raw.components;
  const c0 = { fit, intent, timing };
  fit = clamp(fit, BOUNDS.fit); intent = clamp(intent, BOUNDS.intent); timing = clamp(timing, BOUNDS.timing);
  const sum = fit + intent + timing;
  const components = { fit: round2(fit / sum), intent: round2(intent / sum), timing: 0 };
  components.timing = round2(1 - components.fit - components.intent);
  if (Math.abs(c0.fit - components.fit) > 0.02 || Math.abs(c0.intent - components.intent) > 0.02) adjustments.push(`Component weights bounded and normalised to fit ${components.fit}, intent ${components.intent}, timing ${components.timing}`);

  return { dimensions: dims, bands, components, rationale: raw.rationale, adjustments };
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}
