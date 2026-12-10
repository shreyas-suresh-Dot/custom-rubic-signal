import { adoptVercelOidc, llmConfigured } from "@/lib/llm";
import { explainLead } from "@/lib/pipeline";
import type { Company, ProductProfile, ScoreBreakdown, SignalEvent } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

// Explains a lead that entered the top list after the user re-weighted the ranking.
export async function POST(req: Request) {
  adoptVercelOidc(req);
  if (!llmConfigured()) return Response.json({ error: "No LLM key configured" }, { status: 400 });
  const b = (await req.json()) as { profile: ProductProfile; company: Company; events: SignalEvent[]; score: ScoreBreakdown };
  try {
    return Response.json(await explainLead(b.profile, b.company, b.events, b.score));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 });
  }
}
