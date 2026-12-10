import { adoptVercelOidc } from "@/lib/llm";
import { runPipeline } from "@/lib/pipeline";
import type { RunInput, StreamMsg } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

// Streams NDJSON: log lines and stage progress, then the final result.
export async function POST(req: Request) {
  adoptVercelOidc(req);
  let input: RunInput;
  try {
    input = (await req.json()) as RunInput;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), { status: 400 });
  }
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
