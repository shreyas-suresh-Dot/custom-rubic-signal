// Backtest: rank as if today were N days ago, then save leads for later outcome checks.
// Usage: npx tsx scripts/backtest.ts "AI sales automation for B2B agencies" 60
import { writeFileSync } from "node:fs";
import { runPipeline } from "../lib/pipeline";
import { rank } from "../lib/scoring";

const [desc, daysArg] = process.argv.slice(2);
if (!desc) {
  console.error('Usage: npx tsx scripts/backtest.ts "<product description or URL>" [daysAgo=60]');
  process.exit(1);
}
const daysAgo = Number(daysArg ?? 60);
const asOf = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const isUrl = /^https?:\/\//.test(desc);

const run = await runPipeline({ ...(isUrl ? { productUrl: desc } : { productDescription: desc }), asOf }, (m) => {
  if (m.kind === "log") console.log(`[${m.entry.stage}] ${m.entry.msg}`);
});
const { leads } = rank(run.companies, run.events, run.profile, run.weights, run.asOf, run.rankOptions);
const stamp = `${asOf}-${run.runId.slice(-6)}`;
writeFileSync(`backtests/${stamp}.json`, JSON.stringify(run, null, 2));
const rows = ["rank,company,domain,score,likelihood_30d,top_signal_date,outcome_within_30d (fill: hired/announced/raised/none),notes"];
for (const l of leads) {
  const c = run.companies.find((x) => x.key === l.companyKey)!;
  const top = run.events.find((e) => e.id === l.score.intent.contributions[0]?.eventId);
  rows.push([l.rank, c.name, c.domain ?? "", l.score.total, l.score.window30d, top?.publishedAt.slice(0, 10) ?? "", "", ""].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","));
}
writeFileSync(`backtests/${stamp}.csv`, rows.join("\n"));
console.log(`\nSaved backtests/${stamp}.json and .csv (${leads.length} leads as of ${asOf}).`);
console.log("Next: for each lead, check what happened in the 30 days after the as-of date and fill the outcome column.");
