import { verifyEvent } from "@/lib/verify";
import type { SignalEvent } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

// Re-check the links behind one company's signals (button on the lead card).
export async function POST(req: Request) {
  const b = (await req.json()) as { companyName: string; events: SignalEvent[] };
  const out: Record<string, Awaited<ReturnType<typeof verifyEvent>>> = {};
  await Promise.all(b.events.slice(0, 12).map(async (e) => { out[e.id] = await verifyEvent(e, b.companyName); }));
  return Response.json(out);
}
