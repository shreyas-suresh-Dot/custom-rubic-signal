// Client-side exports: CSV (one row per lead with every field the brief asks for), JSON, Markdown report.
import { SIGNAL_BY_ID } from "./signals";
import type { Company, Explanation, Lead, RunResult, SignalEvent } from "./types";

function esc(v: unknown) {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function topEvent(events: SignalEvent[], lead: Lead): SignalEvent | undefined {
  const id = lead.score.intent.contributions[0]?.eventId;
  return events.find((e) => e.id === id);
}

export function leadsCsv(leads: Lead[], companies: Company[], events: SignalEvent[], ex: Record<string, Explanation>) {
  const head = ["rank", "company", "domain", "domain_status", "industry_band", "score", "fit", "intent", "timing", "confidence", "likelihood_30d_prediction", "likelihood_score", "top_signal", "top_signal_date", "top_signal_source_link", "top_signal_found_via", "top_signal_link_check", "all_signals", "why_fit", "why_now", "evidence", "inferences", "outreach_angle", "buyer_role"];
  const rows = leads.map((l) => {
    const c = companies.find((x) => x.key === l.companyKey)!;
    const t = topEvent(events, l);
    const e = ex[l.companyKey];
    const all = events.filter((x) => x.companyKey === l.companyKey).map((x) => `${x.publishedAt.slice(0, 10)} ${SIGNAL_BY_ID[x.type].label}: ${x.title} <${x.url}>`).join(" | ");
    return [l.rank, c.name, c.domain ?? "", c.domainStatus, c.band ?? "", l.score.total, l.score.fit.score, l.score.intent.score, l.score.timing.score, l.score.confidence.score, l.score.window30d, l.score.likelihood.score,
      t ? `${SIGNAL_BY_ID[t.type].label}: ${t.title}` : "", t?.publishedAt.slice(0, 10) ?? "", t?.url ?? "", t?.foundVia ?? "", t?.verification ? `${t.verification.status}: ${t.verification.note}` : "not checked", all,
      e?.whyFit.join(" ") ?? "", e?.whyNow.join(" ") ?? "", e?.evidence.map((x) => x.text).join(" ") ?? "", e?.inferences.join(" ") ?? "", e?.angle ?? "", e?.buyerRole ?? ""].map(esc).join(",");
  });
  return [head.join(","), ...rows].join("\n");
}

export function reportMarkdown(run: RunResult, leads: Lead[], ex: Record<string, Explanation>) {
  const p = run.profile;
  const lines: string[] = [];
  lines.push(`# Signal-based leads: ${p.name}`);
  if (run.sample) lines.push(`\n> SYNTHETIC SAMPLE: fictional companies and links.`);
  lines.push(`\nGenerated ${run.generatedAt.slice(0, 10)} · signals as of ${run.asOf.slice(0, 10)} · run ${run.runId}`);
  lines.push(`\n**Product:** ${p.oneLiner}`);
  lines.push(`\n**Problems it solves:**\n${p.problems.map((x) => `- ${x.problem} (${x.whoFeelsIt})`).join("\n")}`);
  lines.push(`\n**ICP${p.icpInferred ? " (inferred)" : ""}:** ${p.icp.industries.join(", ")}; ${p.icp.sizeMin ?? "?"}–${p.icp.sizeMax ?? "?"} employees; ${p.icp.regions.join(", ")}`);
  lines.push(`\n**Custom rubric:** ${p.rubric.dimensions.map((d) => `${d.label} (${d.points})`).join(", ")}. Weights: fit ${p.rubric.components.fit}, intent ${p.rubric.components.intent}, timing ${p.rubric.components.timing}. ${p.rubric.rationale}`);
  lines.push(`\n**Industry bands:**\n${p.rubric.bands.map((b) => `- ${b.label}: ${b.rationale}`).join("\n")}`);
  lines.push(`\n**Sources read about the product:**\n${p.sources.map((x) => `- ${x.id} (${x.kind === "official" ? "official" : "third-party"}) ${x.url.startsWith("http") ? `[${x.title}](${x.url})` : x.title}`).join("\n")}`);
  lines.push(`\n_The 30-day likelihood is a prediction from public signals, not confirmed purchase intent._`);
  for (const l of leads.slice(0, 15)) {
    const c = run.companies.find((x) => x.key === l.companyKey)!;
    const e = ex[l.companyKey];
    const evs = run.events.filter((x) => x.companyKey === l.companyKey).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    lines.push(`\n## ${l.rank}. ${c.name}${c.domain ? ` (${c.domain})` : ""}`);
    lines.push(`Score **${l.score.total}** (fit ${l.score.fit.score}, intent ${l.score.intent.score}, timing ${l.score.timing.score}) · confidence ${l.score.confidence.score} · 30-day likelihood: **${l.score.window30d}** (${l.score.likelihood.score}/100, prediction)`);
    lines.push(`\n**Signals**\n${evs.map((x) => `- ${x.publishedAt.slice(0, 10)} · ${SIGNAL_BY_ID[x.type].label}: [${x.title}](${x.url}) · found via ${x.foundVia ?? x.source} · link check: ${x.verification?.status ?? "not checked"}`).join("\n")}`);
    if (e) {
      lines.push(`\n**Why it fits:** ${e.whyFit.join(" ")}`);
      lines.push(`\n**Why now:** ${e.whyNow.join(" ")}`);
      lines.push(`\n**Evidence:**\n${e.evidence.map((x) => `- ${x.text}`).join("\n")}`);
      lines.push(`\n**Our inference:**\n${e.inferences.map((x) => `- ${x}`).join("\n")}`);
      lines.push(`\n**Outreach angle:** ${e.angle} (approach: ${e.buyerRole})`);
    }
  }
  return lines.join("\n");
}

export function download(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
