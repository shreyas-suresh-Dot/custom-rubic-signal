// SYNTHETIC sample run so the UI can be explored without API keys.
// Every company, domain (.example) and link here is fictional. The app labels this run as synthetic.
import { normalizeRubric } from "./rubric";
import { DEFAULT_WEIGHTS, SIGNAL_BY_ID, SOURCE_RELIABILITY } from "./signals";
import type { Company, Explanation, ProductProfile, RunResult, SignalEvent, SignalTypeId, SourceId, Verdict } from "./types";

const DAY = 86_400_000;

export function buildSampleRun(now = new Date()): RunResult {
  const asOf = now.toISOString();
  const ago = (d: number) => new Date(now.getTime() - d * DAY).toISOString();

  const profile: ProductProfile = {
    name: "Example: AI sales automation for B2B agencies",
    officialUrl: "https://vendor.example",
    sources: [
      { id: "s1", url: "https://vendor.example", title: "Vendor homepage (fictional)", kind: "official", origin: "website" },
      { id: "s2", url: "https://vendor.example/product", title: "Vendor product page (fictional)", kind: "official", origin: "website" },
      { id: "s3", url: "https://example.com/review", title: "Independent review (fictional)", kind: "third_party", origin: "exa" },
      { id: "s4", url: "https://example.com/hn-thread", title: "HN discussion (fictional)", kind: "third_party", origin: "hn" },
    ],
    rubric: null as unknown as ProductProfile["rubric"],
    oneLiner: "Automates prospect research, personalised first emails and follow-ups for agencies running outbound for themselves or clients.",
    problems: [
      { id: "p1", problem: "Scaling outbound volume without hiring SDRs at the same rate", whoFeelsIt: "Head of Sales / Agency founder", sourceIds: ["s1", "s3"] },
      { id: "p2", problem: "New SDRs take months to ramp on research and personalisation", whoFeelsIt: "Sales manager", sourceIds: ["s1", "s4"] },
      { id: "p3", problem: "Inconsistent follow-up and pipeline reporting across client accounts", whoFeelsIt: "RevOps / Account director", sourceIds: ["s2"] },
    ],
    buyerRoles: ["Founder / CEO", "Head of Sales", "VP Growth", "RevOps lead"],
    signalPlan: [
      { type: "role_hiring", problemIds: ["p1", "p2"], relevance: 0.9, halfLifeDays: 21, enabled: true, rationale: "Hiring several SDRs means outbound is being scaled by headcount right now.", queries: { jobs: ["sales development representative", "business development representative"], news: [], discussions: [] } },
      { type: "leadership_hire", problemIds: ["p1", "p3"], relevance: 0.75, halfLifeDays: 60, enabled: true, rationale: "A new sales leader usually reviews the outbound stack in their first 90 days.", queries: { jobs: [], news: ["agency appoints head of sales"], discussions: [] } },
      { type: "funding", problemIds: ["p1"], relevance: 0.6, halfLifeDays: 45, enabled: true, rationale: "New capital is often earmarked for growth and new-business development.", queries: { jobs: [], news: ["agency raises funding"], discussions: [] } },
      { type: "expansion", problemIds: ["p1", "p3"], relevance: 0.65, halfLifeDays: 30, enabled: true, rationale: "A new market or service line needs a fresh outbound motion.", queries: { jobs: [], news: ["agency opens new office"], discussions: [] } },
      { type: "pain_discussion", problemIds: ["p2"], relevance: 0.7, halfLifeDays: 14, enabled: true, rationale: "Public posts about SDR ramp time or reply rates describe the problem directly.", queries: { jobs: [], news: [], discussions: ["SDR ramp time agency"] } },
    ],
    poorFitSigns: ["Agencies under 10 people with no outbound team", "In-house only marketing teams", "Staffing agencies"],
    icp: { industries: ["B2B marketing agency", "Lead generation agency", "Demand generation agency"], sizeMin: 15, sizeMax: 300, regions: ["North America", "UK", "Europe"], buyerTitles: ["Founder", "Head of Sales", "VP Growth"], exclusions: [], existingCustomers: [], competitors: ["PipeLoop"] },
    icpInferred: false,
    warnings: ["SYNTHETIC SAMPLE: fictional companies and links, generated to demonstrate the interface. Run the pipeline for real data."],
  };

  profile.rubric = normalizeRubric({
    dimensions: [
      { label: "Agency type", kind: "industry", points: 25, question: "Is it a B2B marketing, demand-gen or lead-gen agency?" },
      { label: "Company size", kind: "size", points: 20, question: "Is headcount inside 15–300?" },
      { label: "Region", kind: "region", points: 10, question: "Is it in North America, the UK or Europe?" },
      { label: "Runs outbound for clients", kind: "custom", points: 30, question: "Does it sell or run outbound prospecting as a service?" },
      { label: "No poor-fit signs", kind: "poor_fit", points: 15, question: "Is it free of the poor-fit signs (tiny team, staffing agency, in-house only)?" },
    ],
    bands: [
      { label: "Lead-gen and outbound agencies", description: "Agencies whose core service is outbound prospecting or appointment setting", signalMultipliers: { role_hiring: 1.3, pain_discussion: 1.2 }, dimensionMultipliers: { runs_outbound_for_clients: 1.2 }, rationale: "SDR hiring is the direct cost the product replaces, so it predicts need most strongly." },
      { label: "Full-service B2B agencies", description: "Marketing agencies that add outbound to a wider service mix", signalMultipliers: { expansion: 1.3, leadership_hire: 1.2, role_hiring: 0.9 }, dimensionMultipliers: { agency_type: 1.1 }, rationale: "They adopt tooling when launching an outbound line or hiring a sales leader, more than when adding one SDR." },
    ],
    components: { fit: 0.35, intent: 0.5, timing: 0.15 },
    rationale: "For agency sales automation, running outbound for clients matters more than generic firmographics, and hiring is the clearest timing signal. Lead-gen agencies react to SDR hiring; full-service agencies react to expansion and new sales leaders.",
  }, profile.icp);

  type C = [key: string, name: string, industry: string, size: number | null, region: string, band: string, iv: Verdict, rv: Verdict, ov: Verdict, pv: Verdict, flags?: string[]];
  const cs: C[] = [
    ["d:northwind-growth.example", "Northwind Growth Partners", "B2B demand generation agency", 85, "UK", "full_service_b2b_agencies", "yes", "yes", "yes", "yes"],
    ["d:brightline-demand.example", "Brightline Demand Co", "Lead generation agency", 40, "US", "lead_gen_and_outbound_agencies", "yes", "yes", "yes", "yes"],
    ["d:kestrel-b2b.example", "Kestrel B2B Marketing", "B2B marketing agency", 120, "Germany", "full_service_b2b_agencies", "yes", "yes", "partial", "yes"],
    ["d:harborvale.example", "Harbor & Vale", "Content and ABM agency", 60, "US", "full_service_b2b_agencies", "partial", "yes", "partial", "yes"],
    ["d:quillstone.example", "Quillstone Digital", "B2B marketing agency", null, "Canada", "full_service_b2b_agencies", "yes", "yes", "yes", "unknown"],
    ["d:ridgeway-outbound.example", "Ridgeway Outbound", "Outbound lead generation agency", 25, "Netherlands", "lead_gen_and_outbound_agencies", "yes", "yes", "yes", "yes"],
    ["d:fernhill.example", "Fernhill Creative", "B2B creative agency", 70, "UK", "full_service_b2b_agencies", "partial", "yes", "no", "yes"],
    ["d:atlas-mega.example", "Atlas Mega Agency Group", "Global agency holding group", 4200, "US", "other", "partial", "yes", "partial", "no"],
    ["d:talentbridge.example", "TalentBridge Staffing", "Recruitment and staffing", 300, "US", "other", "no", "yes", "no", "no", ["staffing_agency"]],
    ["d:pipeloop.example", "PipeLoop", "Sales automation software", 90, "US", "other", "no", "yes", "no", "no", ["competitor"]],
    ["d:copperleaf.example", "Copperleaf Media", "B2B media and events agency", 35, "Australia", "full_service_b2b_agencies", "partial", "unknown", "unknown", "yes"],
  ];
  const companies: Company[] = cs.map(([key, name, industry, size, region, band, iv, rv, ov, pv, flags]) => ({
    key, name, domain: key.slice(2), domainStatus: key.includes("quillstone") ? "inferred" : "verified",
    description: `${name} is a fictional ${industry.toLowerCase()} used for the synthetic sample.`, industry, sizeEstimate: size, region, stage: "Private", band,
    matches: {
      agency_type: { verdict: iv, reason: iv === "yes" ? `${industry} is an ICP industry` : iv === "partial" ? `${industry} is adjacent to the ICP` : `${industry} is outside the ICP` },
      region: { verdict: rv, reason: rv === "unknown" ? "Region not confirmed" : `${region} is an ICP region` },
      runs_outbound_for_clients: { verdict: ov, reason: ov === "yes" ? "Sells outbound prospecting as a service" : ov === "partial" ? "Offers outbound as a minor service" : ov === "no" ? "No outbound service found" : "Service mix not found" },
      no_poor_fit_signs: { verdict: pv, reason: pv === "yes" ? "No poor-fit signs found" : pv === "unknown" ? "Not enough information" : "Matches a poor-fit sign" },
    },
    flags: flags ?? [], enrichedFrom: ["synthetic"],
  }));

  let n = 0;
  const ev = (key: string, type: SignalTypeId, days: number, title: string, source: SourceId, reason: string, extra: Partial<SignalEvent> = {}): SignalEvent => ({
    id: `sample-${++n}`, companyKey: key, type, title, url: `https://example.com/sample/${n}`, snippet: "Synthetic event for the demo.", source,
    publishedAt: ago(days), discoveredAt: asOf, repost: false, reliability: SOURCE_RELIABILITY[source], relevanceReason: reason, polarity: SIGNAL_BY_ID[type].polarity,
    foundVia: `${{ ats: "Company job board", remotive: "Remotive jobs API", remoteok: "Remote OK jobs API", gdelt: "GDELT news API", exa: "Exa search", hn: "Hacker News (Algolia API)", website: "Company website" }[source]} · sample search`,
    verification: { status: "not_checked", note: "Synthetic sample link", checkedAt: asOf }, ...extra,
  });
  const events: SignalEvent[] = [
    ev("d:northwind-growth.example", "role_hiring", 4, "Sales Development Representative (x3) — company job board", "ats", "Three SDR roles at once suggests outbound is being scaled by headcount."),
    ev("d:northwind-growth.example", "leadership_hire", 18, "Northwind Growth Partners appoints new Head of Sales", "gdelt", "A new sales leader typically reviews tooling in the first 90 days."),
    ev("d:northwind-growth.example", "expansion", 25, "Northwind opens Manchester office to serve SaaS clients", "exa", "A new office implies a new outbound motion for a new client base."),
    ev("d:brightline-demand.example", "role_hiring", 9, "Business Development Representative — Remote (US)", "remotive", "BDR hiring for an agency running outbound for clients."),
    ev("d:brightline-demand.example", "role_hiring", 11, "SDR Team Lead", "remoteok", "A team-lead role suggests the SDR team is growing."),
    ev("d:brightline-demand.example", "pain_discussion", 6, "Ask HN: How do agencies cut SDR ramp time? (posted by Brightline's founder)", "hn", "The founder publicly describes the ramp-time problem the product addresses."),
    ev("d:kestrel-b2b.example", "funding", 12, "Kestrel B2B Marketing raises growth round to expand outbound services", "gdelt", "Capital earmarked for outbound services growth."),
    ev("d:kestrel-b2b.example", "role_hiring", 47, "Sales Development Representative (German speaking)", "ats", "Older SDR role; signal has partly decayed.", { repost: true, firstSeenAt: ago(47) }),
    ev("d:harborvale.example", "role_hiring", 3, "Outbound SDR — ABM programs", "ats", "SDR hiring for ABM programs."),
    ev("d:quillstone.example", "expansion", 8, "Quillstone Digital launches outbound lead-gen service line", "exa", "A new outbound service line creates the exact workload the product automates."),
    ev("d:quillstone.example", "role_hiring", 13, "Business Development Representative", "remotive", "BDR hiring for the new service line."),
    ev("d:ridgeway-outbound.example", "role_hiring", 33, "SDR (Dutch/English)", "remoteok", "SDR hiring, but over a month old."),
    ev("d:ridgeway-outbound.example", "leadership_hire", 52, "Ridgeway Outbound hires VP Growth", "gdelt", "New growth leader; nearing the end of the first-90-days window."),
    ev("d:fernhill.example", "role_hiring", 7, "Account Executive / SDR hybrid", "remotive", "Sales hiring despite recent cuts."),
    ev("d:fernhill.example", "layoffs", 20, "Fernhill Creative cuts 15% of staff", "gdelt", "Recent layoffs suggest budgets may be frozen."),
    ev("d:atlas-mega.example", "role_hiring", 2, "Sales Development Representative (x12)", "ats", "Large SDR hiring at a holding group."),
    ev("d:talentbridge.example", "role_hiring", 1, "SDR for a fast-growing SaaS client", "remoteok", "Posted by a staffing agency on behalf of a client."),
    ev("d:pipeloop.example", "role_hiring", 5, "Sales Development Representative", "remotive", "Competitor hiring SDRs."),
    ev("d:copperleaf.example", "funding", 40, "Copperleaf Media secures seed funding", "gdelt", "Funding, but no outbound-specific signal."),
  ];

  const ex = (key: string, e: Omit<Explanation, "lintFlags">): [string, Explanation] => [key, { ...e, lintFlags: [] }];
  const explanations = Object.fromEntries([
    ex("d:northwind-growth.example", {
      whyFit: ["A UK B2B demand-generation agency of about 85 people, inside the ICP size range of 15–300.", "It runs outbound for SaaS clients, which is the product's core use case."],
      whyNow: ["Three SDR roles were posted 4 days ago.", "A new Head of Sales was announced 18 days ago, so they are inside their first 90 days.", "A new office opened 25 days ago."],
      evidence: [
        { text: "Three Sales Development Representative roles on its own job board, posted 4 days ago.", eventId: "sample-1" },
        { text: "Announced a new Head of Sales 18 days ago.", eventId: "sample-2" },
        { text: "Opened a Manchester office to serve SaaS clients 25 days ago.", eventId: "sample-3" },
      ],
      inferences: ["Hiring three SDRs at once suggests outbound is being scaled with headcount, which is the problem the product addresses.", "A new sales leader may be reviewing the outbound stack."],
      angle: "Congratulate the new Head of Sales and offer a way to get the new SDRs to full output faster in the new market.",
      buyerRole: "Head of Sales",
      draft: { subject: "Ramping the new SDR team", body: "Hi — congratulations on the new role, and on the Manchester office. I saw you're hiring three SDRs. Teams in that spot often find research and first-touch personalisation slow new reps down for months. We automate that part so new reps can focus on conversations. Would a 15-minute look at how other agencies handle ramp time be useful, or is it too early?" },
    }),
    ex("d:brightline-demand.example", {
      whyFit: ["A US lead-generation agency of about 40 people.", "It sells outbound as a service, so outbound efficiency directly affects its margin."],
      whyNow: ["Its founder posted publicly about SDR ramp time 6 days ago.", "BDR and SDR team-lead roles were posted 9 and 11 days ago."],
      evidence: [
        { text: "The founder posted 'How do agencies cut SDR ramp time?' on HN 6 days ago.", eventId: "sample-6" },
        { text: "Business Development Representative role posted 9 days ago.", eventId: "sample-4" },
        { text: "SDR Team Lead role posted 11 days ago.", eventId: "sample-5" },
      ],
      inferences: ["The public question suggests ramp time is an active concern.", "A team-lead hire suggests the SDR team is growing past one manager."],
      angle: "Answer the founder's public question about ramp time with a concrete approach.",
      buyerRole: "Founder / CEO",
      draft: { subject: "Your HN question on SDR ramp time", body: "Hi — I read your post about cutting SDR ramp time. One pattern we see at agencies is that most of the ramp goes into account research and first-line personalisation, not calls. We automate that step. Happy to share what's worked for agencies around your size if it's helpful. Want me to send a short write-up?" },
    }),
  ]);

  return {
    runId: "sample_synthetic",
    sample: true,
    input: { companyName: "Example vendor", productDescription: "AI sales automation for B2B agencies", windowDays: 60 },
    asOf,
    generatedAt: asOf,
    profile,
    companies,
    events,
    explanations,
    excluded: [{ companyKey: "n:sample-low", name: "Lowsignal Studio (fictional)", reason: "Weaker preliminary signals; not enriched (cost limit)", score: 8 }],
    sources: [
      { id: "hn", ok: true, calls: 6, events: 1, errors: [], ms: 900 },
      { id: "remotive", ok: true, calls: 4, events: 4, errors: [], ms: 1200 },
      { id: "remoteok", ok: true, calls: 1, events: 4, errors: [], ms: 800 },
      { id: "gdelt", ok: true, calls: 5, events: 5, errors: [], ms: 3100 },
      { id: "exa", ok: false, calls: 0, events: 0, errors: ["Skipped: needs EXA_API_KEY"], ms: 0 },
      { id: "ats", ok: true, calls: 11, events: 4, errors: [], ms: 2600 },
    ],
    log: [{ t: asOf, stage: "sample", level: "warn", msg: "Synthetic sample loaded. No sources were queried." }],
    widening: [],
    rankOptions: { relaxFit: false, recencyLimitDays: 90 },
    weights: { ...DEFAULT_WEIGHTS, ...profile.rubric.components },
    stats: { rawEvents: 64, irrelevantDropped: 45, relevantEvents: events.length, companies: companies.length, leads: 0, llmCalls: 0, seconds: 0 },
  };
}
