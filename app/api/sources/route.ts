import { adoptVercelOidc, llmConfigured } from "@/lib/llm";
import { allPolicies } from "@/lib/sources";

export const runtime = "nodejs";
export async function GET(req: Request) {
  adoptVercelOidc(req);
  return Response.json({ llm: llmConfigured(), sources: allPolicies() });
}
