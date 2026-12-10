import { adoptVercelOidc } from "@/lib/llm";
import { runPipeline } from "@/lib/pipeline";
import type { RunInput, StreamMsg } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

// GET /api/run?name=…&description=…&url=… runs with defaults (handy for smoke tests); returns the same stream.
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const input: RunInput = {
    companyName: q.get("name") ?? undefined, productDescription: q.get("description") ?? undefined, productUrl: q.get("url") ?? undefined,
    windowDays: q.get("window") ? Number(q.get("window")) : undefined, force: q.get("force") === "1",
  };
  return stream(req, input);
}

// Streams NDJSON: log lines and stage progress, then the final result.
export async function POST(req: Request) {
  let input: RunInput;
  try {
    input = (await req.json()) as RunInput;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400 });
  }
  return stream(req, input);
}

function stream(req: Request, input: RunInput) {
  adoptVercelOidc(req);
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (m: StreamMsg) => {
        if (m.kind === "log" && m.entry.level !== "info") console.warn(`[${m.entry.stage}] ${m.entry.msg}`);
        else if (m.kind === "stage" && m.status === "done") console.log(`[stage] ${m.stage}: ${m.detail ?? ""}`);
        controller.enqueue(enc.encode(JSON.stringify(m) + "\n"));
      };
      try {
        const result = await runPipeline(input, send);
        const { rank } = await import("@/lib/scoring");
        const top = rank(result.companies, result.events, result.profile, result.weights, result.asOf, result.rankOptions).leads.slice(0, 5);
        console.log(`[result] ${result.profile.name}: ${top.map((l) => { const c = result.companies.find((x) => x.key === l.companyKey)!; return `${c.name} ${l.score.total} (${l.score.window30d})`; }).join(" | ")} · ${result.stats.seconds}s, ${result.stats.llmCalls} AI calls`);
        send({ kind: "result", result });
      } catch (e) {
        console.error("[run failed]", (e as Error).stack ?? e);
        send({ kind: "error", message: (e as Error).message });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}
