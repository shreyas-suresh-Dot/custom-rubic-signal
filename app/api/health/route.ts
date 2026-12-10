import { z } from "zod";
import { adoptVercelOidc, cleanKey, llmConfigured, llmJson, resetLlmBudget } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Smoke test: one tiny LLM call and one call per free data source. No secrets are returned.
export async function GET(req: Request) {
  adoptVercelOidc(req);
  resetLlmBudget();
  const out: Record<string, unknown> = {
    keys: {
      anthropic: Boolean(process.env.ANTHROPIC_API_KEY), gemini: Boolean(process.env.GEMINI_API_KEY),
      exa: Boolean(process.env.EXA_API_KEY),
      // shape checks only (never the value): helps spot a wrong key pasted into the wrong slot
      anthropicLooksRight: cleanKey(process.env.ANTHROPIC_API_KEY)?.startsWith("sk-ant-") ?? false,
      anthropicHadWhitespaceOrQuotes: (process.env.ANTHROPIC_API_KEY ?? "") !== (cleanKey(process.env.ANTHROPIC_API_KEY) ?? ""),
      geminiKeyKind: (() => { const k = cleanKey(process.env.GEMINI_API_KEY) ?? ""; return !k ? "none" : k.startsWith("AIza") ? "api-key" : k.startsWith("AQ.") ? "AQ.-format (Google auth key)" : "unrecognised"; })(),
      gatewayOidc: Boolean(process.env.VERCEL_OIDC_TOKEN), llmConfigured: llmConfigured(),
    },
  };
  const t0 = Date.now();
  try {
    const r = await llmJson(z.object({ ok: z.boolean() }), "Health check", 'Return {"ok": true}', 50);
    out.llm = { ok: r.ok, ms: Date.now() - t0 };
  } catch (e) {
    out.llm = { ok: false, error: (e as Error).message.slice(0, 400) };
  }
  const probe = async (name: string, url: string) => {
    const t = Date.now();
    try {
      const res = await fetch(url, { headers: { "user-agent": "SignalLeadsBot/0.1" }, signal: AbortSignal.timeout(10000) });
      out[name] = { status: res.status, ms: Date.now() - t };
    } catch (e) {
      out[name] = { error: (e as Error).message };
    }
  };
  await Promise.all([
    probe("hn", "https://hn.algolia.com/api/v1/search?query=test&hitsPerPage=1"),
    probe("remotive", "https://remotive.com/api/remote-jobs?search=sales&limit=1"),
    probe("gdelt", "https://api.gdeltproject.org/api/v2/doc/doc?query=funding%20sourcelang:english&mode=artlist&format=json&maxrecords=1"),
  ]);
  return Response.json(out);
}
