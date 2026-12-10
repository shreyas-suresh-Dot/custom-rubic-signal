"use client";
import { useEffect, useMemo, useState } from "react";
import { LeadCard } from "@/components/LeadCard";
import { download, leadsCsv, reportMarkdown, topEvent } from "@/lib/exports";
import { buildSampleRun } from "@/lib/sample";
import { compare, mixLift, rank, rankDelta } from "@/lib/scoring";
import { DEFAULT_WEIGHTS, SHORT_LABEL, SIGNAL_BY_ID } from "@/lib/signals";
import type { Explanation, LogEntry, ProductProfile, RunInput, RunResult, SignalTypeId, SourceId, StreamMsg, Weights } from "@/lib/types";

const TYPE_COLORS = ["#3b5bdb", "#1f8a5b", "#b7791f", "#9c36b5", "#0c8599", "#e8590c", "#5c7cfa", "#2b8a3e"];

type Tab = "leads" | "compare" | "near" | "log" | "sources";
type Stage = { name: string; status: "start" | "done"; detail?: string };
type PolicyRow = { id: SourceId; policy: { name: string; access: string; terms: string; auth: string; notes: string }; available: boolean; supportsBacktest: boolean };

const ALL_SOURCES: { id: SourceId; label: string }[] = [
  { id: "exa", label: "Exa" }, { id: "hn", label: "Hacker News" }, { id: "remotive", label: "Remotive" }, { id: "remoteok", label: "Remote OK" },
  { id: "gdelt", label: "GDELT news" }, { id: "ats", label: "Company job boards" }, { id: "website", label: "Websites" },
];
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const num = (s: string) => (s.trim() === "" ? undefined : Number(s));

export default function Page() {
  // ---- input form ----
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [desc, setDesc] = useState("");
  const [industries, setIndustries] = useState("");
  const [sizeMin, setSizeMin] = useState("");
  const [sizeMax, setSizeMax] = useState("");
  const [regions, setRegions] = useState("");
  const [titles, setTitles] = useState("");
  const [exclusions, setExclusions] = useState("");
  const [customers, setCustomers] = useState("");
  const [competitors, setCompetitors] = useState("");
  const [windowDays, setWindowDays] = useState("60");
  const [asOf, setAsOf] = useState("");
  const [sources, setSources] = useState<SourceId[]>(ALL_SOURCES.map((s) => s.id));

  // ---- run state ----
  const [run, setRun] = useState<RunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [stages, setStages] = useState<Stage[]>([]);
  const [liveLog, setLiveLog] = useState<LogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  // ---- editable analysis state (drives instant re-ranking) ----
  const [profile, setProfile] = useState<ProductProfile | null>(null);
  const [weights, setWeights] = useState<Weights>(DEFAULT_WEIGHTS);
  const [explanations, setExplanations] = useState<Record<string, Explanation>>({});
  const [mix, setMix] = useState<SignalTypeId[]>([]);
  const [solo, setSolo] = useState<SignalTypeId | null>(null);
  const [baseline, setBaseline] = useState<SignalTypeId | null>(null);
  const [tab, setTab] = useState<Tab>("leads");
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [policies, setPolicies] = useState<PolicyRow[]>([]);
  const [llmReady, setLlmReady] = useState<boolean | null>(null);

  useEffect(() => {
    fetch("/api/sources").then((r) => r.json()).then((j) => { setPolicies(j.sources); setLlmReady(j.llm); }).catch(() => {});
  }, []);

  const load = (r: RunResult) => {
    setRun(r);
    setProfile(structuredClone(r.profile));
    setWeights(r.weights);
    const types = r.profile.signalPlan.filter((p) => p.enabled).map((p) => p.type);
    setMix(types);
    setSolo(null);
    const counts = types.map((t) => ({ t, n: r.events.filter((e) => e.type === t).length })).sort((a, b) => b.n - a.n);
    setBaseline(counts[0]?.t ?? null);
    setExplanations(r.explanations);
    setPicked([]);
    setOpen(null);
    setTab("leads");
  };

  async function start() {
    setError(null);
    setRunning(true);
    setStages([]);
    setLiveLog([]);
    setTab("log");
    const input: RunInput = {
      companyName: name.trim() || undefined,
      productUrl: url.trim() || undefined,
      productDescription: desc.trim() || undefined,
      icp: { industries: list(industries), sizeMin: num(sizeMin), sizeMax: num(sizeMax), regions: list(regions), buyerTitles: list(titles), exclusions: list(exclusions), existingCustomers: list(customers), competitors: list(competitors) },
      windowDays: Number(windowDays) || 60,
      asOf: asOf || undefined,
      sources,
    };
    try {
      const res = await fetch("/api/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
      if (!res.body) throw new Error("No response stream");
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const m = JSON.parse(line) as StreamMsg;
          if (m.kind === "log") setLiveLog((l) => [...l, m.entry]);
          else if (m.kind === "stage") setStages((s) => {
            const i = s.findIndex((x) => x.name === m.stage);
            const next = { name: m.stage, status: m.status, detail: m.detail };
            return i < 0 ? [...s, next] : s.map((x, j) => (j === i ? next : x));
          });
          else if (m.kind === "result") load(m.result);
          else if (m.kind === "error") setError(m.message);
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  // ---- ranking (recomputed in the browser on every edit) ----
  const planTypes = profile ? profile.signalPlan.map((p) => p.type) : [];
  const colorOf = (t: SignalTypeId) => TYPE_COLORS[Math.max(0, planTypes.indexOf(t)) % TYPE_COLORS.length];
  const active = solo ? [solo] : mix;
  // ranked = the current mix (or isolated signal); base = one signal type alone, for the rank-change column
  const ranked = useMemo(() => (run && profile ? rank(run.companies, run.events, profile, weights, run.asOf, { ...run.rankOptions, allowedTypes: active }) : null), [run, profile, weights, active.join()]);
  const base = useMemo(() => (run && profile && baseline ? rank(run.companies, run.events, profile, weights, run.asOf, { ...run.rankOptions, allowedTypes: [baseline] }) : null), [run, profile, weights, baseline]);
  const shown = ranked;
  const deltas = useMemo(() => (ranked && base ? rankDelta(ranked.leads, base.leads) : {}), [ranked, base]);
  const lifts = useMemo(() => {
    if (!run || !profile || !ranked || solo) return {} as Record<string, ReturnType<typeof mixLift>>;
    return Object.fromEntries(ranked.leads.map((l) => [l.companyKey, mixLift(run.companies.find((c) => c.key === l.companyKey)!, run.events, profile, weights, run.asOf, mix)]));
  }, [run, profile, weights, ranked, solo, mix.join()]);
  const company = (k: string) => run!.companies.find((c) => c.key === k)!;
  const windowN = run?.input.windowDays ?? 60;

  async function explain(key: string) {
    if (!run || !profile || !ranked) return;
    const lead = ranked.leads.find((l) => l.companyKey === key);
    if (!lead) return;
    const res = await fetch("/api/explain", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ profile, company: company(key), events: run.events.filter((e) => e.companyKey === key), score: lead.score }) });
    const j = await res.json();
    if (j.error) setError(j.error);
    else setExplanations((x) => ({ ...x, [key]: j as Explanation }));
  }

  const setPlan = (i: number, patch: Partial<ProductProfile["signalPlan"][number]>) =>
    setProfile((p) => (p ? { ...p, signalPlan: p.signalPlan.map((s, j) => (j === i ? { ...s, ...patch } : s)) } : p));

  const counts = shown ? { High: shown.leads.filter((l) => l.score.window30d === "High").length, Medium: shown.leads.filter((l) => l.score.window30d === "Medium").length } : { High: 0, Medium: 0 };
  const openLead = open && shown ? shown.leads.find((l) => l.companyKey === open) ?? ranked?.leads.find((l) => l.companyKey === open) : null;

  return (
    <>
      <header className="topbar">
        <div className="brand"><span className="brand-dot" />Signal Leads</div>
        <span className="meta">Find companies before they start looking</span>
        <div className="spacer" />
        {run && (
          <div className="btns">
            <button className="btn small" onClick={() => download(`leads-${run.runId}.csv`, leadsCsv(ranked!.leads, run.companies, run.events, explanations), "text/csv")}>Export CSV</button>
            <button className="btn small" onClick={() => download(`run-${run.runId}.json`, JSON.stringify({ ...run, profile, weights, explanations }, null, 2), "application/json")}>Export JSON</button>
            <button className="btn small" onClick={() => download(`report-${run.runId}.md`, reportMarkdown({ ...run, profile: profile! }, ranked!.leads, explanations), "text/markdown")}>Report</button>
          </div>
        )}
      </header>

      <div className="layout">
        <aside className="side">
          <div className="section">
            <h3>Product</h3>
            <div className="field"><label>Company or product name</label><input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Instantly, Gong, Vanta" /></div>
            <p className="hint" style={{ margin: "-4px 0 8px" }}>The official site and independent sources are found and read from the name.</p>
            <div className="field"><label>Product URL (optional)</label><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://product.com" /></div>
            <div className="field"><label>Description (optional)</label><textarea value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="AI sales automation for B2B agencies" /></div>
          </div>
          <div className="section">
            <h3>ICP <span className="hint" style={{ textTransform: "none", letterSpacing: 0 }}>optional · inferred if empty</span></h3>
            <div className="field"><label>Industries (comma separated)</label><input value={industries} onChange={(e) => setIndustries(e.target.value)} placeholder="B2B marketing agency, lead gen agency" /></div>
            <div className="row2">
              <div className="field"><label>Min employees</label><input value={sizeMin} onChange={(e) => setSizeMin(e.target.value)} inputMode="numeric" /></div>
              <div className="field"><label>Max employees</label><input value={sizeMax} onChange={(e) => setSizeMax(e.target.value)} inputMode="numeric" /></div>
            </div>
            <div className="field"><label>Regions</label><input value={regions} onChange={(e) => setRegions(e.target.value)} placeholder="North America, UK, India" /></div>
            <div className="field"><label>Buyer titles</label><input value={titles} onChange={(e) => setTitles(e.target.value)} placeholder="Head of Sales, Founder" /></div>
            <details>
              <summary className="hint" style={{ cursor: "pointer", marginBottom: 8 }}>Exclusions, customers, competitors, window, sources</summary>
              <div className="field"><label>Exclude (companies or segments)</label><input value={exclusions} onChange={(e) => setExclusions(e.target.value)} /></div>
              <div className="field"><label>Existing customers</label><input value={customers} onChange={(e) => setCustomers(e.target.value)} placeholder="acme.com, Globex" /></div>
              <div className="field"><label>Competitors</label><input value={competitors} onChange={(e) => setCompetitors(e.target.value)} /></div>
              <div className="row2">
                <div className="field"><label>Signal window (days)</label><input value={windowDays} onChange={(e) => setWindowDays(e.target.value)} inputMode="numeric" /></div>
                <div className="field"><label>As of (backtest)</label><input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></div>
              </div>
              <div className="field"><label>Sources</label>
                <div className="checks">
                  {ALL_SOURCES.map((s) => (
                    <label key={s.id}><input type="checkbox" checked={sources.includes(s.id)} onChange={(e) => setSources((x) => (e.target.checked ? [...x, s.id] : x.filter((y) => y !== s.id)))} />{s.label}</label>
                  ))}
                </div>
              </div>
            </details>
            <div className="btns" style={{ marginTop: 10 }}>
              <button className="btn primary" disabled={running || (!name.trim() && !url.trim() && !desc.trim())} onClick={start}>{running ? "Running…" : "Find leads"}</button>
              <button className="btn" disabled={running} onClick={() => load(buildSampleRun())}>Load sample</button>
            </div>
            {llmReady === false && <p className="hint" style={{ marginTop: 8 }}>No LLM key is set on the server, so live runs are off. The sample run still works.</p>}
          </div>

          {profile && (
            <>
              <div className="section">
                <h3>Product profile</h3>
                <div style={{ fontWeight: 600 }}>{profile.name}</div>
                <p className="hint" style={{ margin: "2px 0 8px" }}>{profile.oneLiner}</p>
                <ol className="problems">{profile.problems.map((p) => <li key={p.id}><b>{p.id}</b> {p.problem} <span className="hint">({p.whoFeelsIt})</span>{p.sourceIds.map((sid) => { const src = profile.sources.find((x) => x.id === sid); return src ? <a key={sid} className={`srcchip ${src.kind}`} href={src.url.startsWith("http") ? src.url : undefined} target="_blank" rel="noreferrer" title={src.title}>{sid}</a> : null; })}</li>)}</ol>
                <details style={{ marginTop: 8 }}>
                  <summary className="hint" style={{ cursor: "pointer" }}>Sources read: {profile.sources.filter((x) => x.kind === "official").length} official, {profile.sources.filter((x) => x.kind === "third_party").length} third-party</summary>
                  <ul className="problems" style={{ marginTop: 6 }}>
                    {profile.sources.map((x) => <li key={x.id}><b>{x.id}</b> <span className={`chip ${x.kind === "official" ? "" : "verified"}`}>{x.kind === "official" ? "official" : "third-party"}</span> {x.url.startsWith("http") ? <a href={x.url} target="_blank" rel="noreferrer">{x.title}</a> : x.title}</li>)}
                  </ul>
                </details>
                <p className="hint" style={{ marginTop: 8 }}>
                  ICP{profile.icpInferred ? " (inferred)" : ""}: {profile.icp.industries.join(", ") || "any industry"} · {profile.icp.regions.join(", ") || "any region"}
                </p>
                <div className="row2">
                  <div className="field"><label>Min employees</label><input value={profile.icp.sizeMin ?? ""} onChange={(e) => setProfile({ ...profile, icp: { ...profile.icp, sizeMin: num(e.target.value) } })} /></div>
                  <div className="field"><label>Max employees</label><input value={profile.icp.sizeMax ?? ""} onChange={(e) => setProfile({ ...profile, icp: { ...profile.icp, sizeMax: num(e.target.value) } })} /></div>
                </div>
              </div>
              <div className="section">
                <h3>Custom rubric</h3>
                <p className="hint" style={{ marginTop: 0 }}>{profile.rubric.rationale}</p>
                <table className="mini">
                  <thead><tr><th>Fit dimension</th><th>Points</th></tr></thead>
                  <tbody>{profile.rubric.dimensions.map((d) => <tr key={d.id}><td>{d.label}<div className="sig-meta">{d.question}</div></td><td className="n">{d.points}</td></tr>)}</tbody>
                </table>
                <div className="hint" style={{ margin: "8px 0 4px" }}>Industry bands</div>
                {profile.rubric.bands.filter((b) => b.id !== "other" || Object.keys(b.signalMultipliers).length).map((b) => (
                  <div key={b.id} className="plan-item">
                    <div className="t">{b.label} <span className="chip">{run?.companies.filter((c) => c.band === b.id).length ?? 0} cos</span></div>
                    <div className="r">{b.description}. {b.rationale}</div>
                    <div className="sig-meta">
                      {Object.entries(b.signalMultipliers).map(([t, m]) => `${SHORT_LABEL[t as SignalTypeId]} ×${m}`).concat(Object.entries(b.dimensionMultipliers).map(([d, m]) => `${profile.rubric.dimensions.find((x) => x.id === d)?.label ?? d} ×${m}`)).join(" · ") || "neutral weights"}
                    </div>
                  </div>
                ))}
                {profile.rubric.adjustments.length > 0 && <p className="hint">Bounded by code: {profile.rubric.adjustments.join("; ")}.</p>}
              </div>
              <div className="section">
                <h3>Signal plan <button className="btn small" onClick={() => setProfile(structuredClone(run!.profile))}>Reset</button></h3>
                {profile.signalPlan.map((p, i) => (
                  <div key={p.type} className={`plan-item${p.enabled ? "" : " off"}`}>
                    <div className="t"><input type="checkbox" checked={p.enabled} onChange={(e) => setPlan(i, { enabled: e.target.checked })} />{SIGNAL_BY_ID[p.type].label}</div>
                    <div className="r">{p.rationale}</div>
                    <div className="slider"><span>Relevance</span><input type="range" min={0} max={1} step={0.05} value={p.relevance} onChange={(e) => setPlan(i, { relevance: Number(e.target.value) })} /><span className="num">{p.relevance.toFixed(2)}</span></div>
                    <div className="slider"><span>Half-life</span><input type="range" min={7} max={120} step={1} value={p.halfLifeDays} onChange={(e) => setPlan(i, { halfLifeDays: Number(e.target.value) })} /><span className="num">{p.halfLifeDays}d</span></div>
                  </div>
                ))}
              </div>
              <div className="section">
                <h3>Weights <button className="btn small" onClick={() => setWeights(DEFAULT_WEIGHTS)}>Reset</button></h3>
                {([["fit", "Fit", 0, 1], ["intent", "Intent", 0, 1], ["timing", "Timing", 0, 1], ["stackBonus", "Stack bonus", 0, 0.5], ["unknownPrior", "Unknown prior", 0, 1], ["diminishing", "Repeat factor", 0, 1]] as const).map(([k, label, lo, hi]) => (
                  <div className="slider" key={k}><span>{label}</span><input type="range" min={lo} max={hi} step={0.05} value={weights[k]} onChange={(e) => setWeights({ ...weights, [k]: Number(e.target.value) })} /><span className="num">{weights[k].toFixed(2)}</span></div>
                ))}
                <p className="hint">Score = fit × {weights.fit} + intent × {weights.intent} + timing × {weights.timing} − penalty. Rankings update instantly.</p>
              </div>
            </>
          )}
        </aside>

        <main className="main">
          {error && <div className="banner bad"><b>Run failed:</b> {error}</div>}
          {!run && !running && stages.length === 0 && (
            <div className="empty">
              <h2>Find companies before they start looking</h2>
              <p>Enter a product URL or description. Signal Leads works out which problems it solves, searches public sources for dated events that create those problems, and ranks the companies with cited evidence.</p>
              <div className="how">
                <div className="card"><b>1 · Understand</b>Problems, buyers and a signal plan for this product.</div>
                <div className="card"><b>2 · Discover</b>Dated events from an allowlist of public sources.</div>
                <div className="card"><b>3 · Rank</b>Fit + intent with recency decay + timing, confidence apart.</div>
                <div className="card"><b>4 · Explain</b>Evidence vs inference, angle, draft for human approval.</div>
              </div>
              <p className="hint" style={{ marginTop: 20 }}>No keys yet? Use “Load sample” to explore a synthetic run.</p>
            </div>
          )}

          {run && profile && ranked && shown && (
            <>
              {run.sample && <div className="banner warn"><b>Synthetic sample.</b> Every company, domain and link here is fictional and only demonstrates the interface. Run the pipeline for real leads.</div>}
              {profile.warnings.filter(() => !run.sample).length > 0 && <div className="banner info"><ul>{profile.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
              {run.widening.length > 0 && <div className="banner warn"><b>Search widened to reach 5 leads:</b><ul>{run.widening.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
              {run.input.asOf && <div className="banner info"><b>Backtest:</b> signals as of {run.asOf.slice(0, 10)}. Check later whether these companies went on to hire, announce a tool or raise funding.</div>}

              <div className="kpis">
                <div className="kpi"><div className="v">{ranked.leads.length}</div><div className="l">Ranked leads</div></div>
                <div className="kpi"><div className="v">{counts.High}</div><div className="l">High 30-day likelihood</div></div>
                <div className="kpi"><div className="v">{counts.Medium}</div><div className="l">Medium</div></div>
                <div className="kpi"><div className="v">{run.events.length}</div><div className="l">Relevant signals</div></div>
                <div className="kpi"><div className="v">{run.stats.rawEvents ?? "—"}</div><div className="l">Events scanned</div></div>
                <div className="kpi"><div className="v">{ranked.nearMisses.length + run.excluded.length}</div><div className="l">Near-misses</div></div>
              </div>
            </>
          )}

          {(run || stages.length > 0) && (
            <div className="tabs">
              {run && <button className={`tab${tab === "leads" ? " on" : ""}`} onClick={() => setTab("leads")}>Leads<span className="count">{ranked?.leads.length}</span></button>}
              {run && <button className={`tab${tab === "compare" ? " on" : ""}`} onClick={() => setTab("compare")}>Compare<span className="count">{picked.length}/2</span></button>}
              {run && <button className={`tab${tab === "near" ? " on" : ""}`} onClick={() => setTab("near")}>Near-misses<span className="count">{(ranked?.nearMisses.length ?? 0) + run.excluded.length}</span></button>}
              <button className={`tab${tab === "log" ? " on" : ""}`} onClick={() => setTab("log")}>Run log</button>
              <button className={`tab${tab === "sources" ? " on" : ""}`} onClick={() => setTab("sources")}>Sources &amp; policy</button>
            </div>
          )}

          {tab === "leads" && run && shown && (
            <>
              <div className="mixer card">
                <div className="mixer-head">
                  <b>Signal mixer</b>
                  <span className="hint">{solo ? `Isolated: ranking on ${SIGNAL_BY_ID[solo].label.toLowerCase()} only (negative signals still apply).` : `Mixing ${mix.length} signal type${mix.length === 1 ? "" : "s"}. Tick to mix, click Isolate to rank on one signal alone.`}</span>
                  <div className="spacer" />
                  {solo && <button className="btn small" onClick={() => setSolo(null)}>Back to mix</button>}
                </div>
                <div className="mixer-row">
                  {profile!.signalPlan.map((p) => {
                    const n = run.events.filter((e) => e.type === p.type).length;
                    const inMix = mix.includes(p.type);
                    return (
                      <div key={p.type} className={`mixchip${solo === p.type ? " solo" : ""}${!inMix && !solo ? " off" : ""}${solo && solo !== p.type ? " dim" : ""}`}>
                        <span className="sw" style={{ background: colorOf(p.type) }} />
                        <label><input type="checkbox" checked={inMix} disabled={!!solo} onChange={(e) => setMix((m) => (e.target.checked ? [...m, p.type] : m.filter((x) => x !== p.type)))} />{SHORT_LABEL[p.type]}</label>
                        <span className="sig-meta">{n}</span>
                        <button className="btn small" onClick={() => setSolo(solo === p.type ? null : p.type)}>{solo === p.type ? "Isolated" : "Isolate"}</button>
                      </div>
                    );
                  })}
                </div>
                <div className="mixer-foot hint">
                  Rank change compared with{" "}
                  <select value={baseline ?? ""} onChange={(e) => setBaseline(e.target.value as SignalTypeId)}>
                    {profile!.signalPlan.map((p) => <option key={p.type} value={p.type}>{SHORT_LABEL[p.type]} only</option>)}
                  </select>
                  . Mix lift = points the mix adds over the company&apos;s best single signal.
                </div>
              </div>
              <table className="leads">
                <thead>
                  <tr>
                    <th>#</th><th>Δ</th><th>Company</th><th>Score</th><th>Fit · Intent · Timing</th><th>Intent mix</th>{!solo && <th>Mix lift</th>}<th>Conf.</th><th>30 days*</th><th>Top signal</th><th>Cmp</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.leads.map((l) => {
                    const c = company(l.companyKey);
                    const t = topEvent(run.events, l);
                    const d = deltas[l.companyKey];
                    return (
                      <tr key={l.companyKey} className={`row${picked.includes(l.companyKey) ? " sel" : ""}`} onClick={() => setOpen(l.companyKey)}>
                        <td className="num">{l.rank}</td>
                        <td>{d == null ? <span className="delta new">new</span> : d === 0 ? <span className="delta">·</span> : <span className={`delta ${d > 0 ? "up" : "down"}`}>{d > 0 ? `+${d}` : d}</span>}</td>
                        <td className="co-cell"><div className="co-name">{c.name}</div><div className="co-dom">{c.domain ?? "domain unknown"} {c.domain && <span className={`chip ${c.domainStatus}`}>{c.domainStatus}</span>}</div>{c.band && c.band !== "other" && <div className="sig-meta">{profile!.rubric.bands.find((b) => b.id === c.band)?.label}</div>}</td>
                        <td><div className="scorebar"><b>{l.score.total}</b><div className="bar"><i style={{ width: `${l.score.total}%` }} /></div></div></td>
                        <td className="trio">{l.score.fit.score} · {l.score.intent.score} · {l.score.timing.score}{l.score.negative.penalty ? <span className="chip neg" style={{ marginLeft: 4 }}>−{l.score.negative.penalty}</span> : null}</td>
                        <td>
                          <div className="mixbar" title={Object.entries(l.score.intent.byType).map(([t, v]) => `${SHORT_LABEL[t as SignalTypeId]}: ${v}`).join(" · ")}>
                            {Object.entries(l.score.intent.byType).map(([t, v]) => <i key={t} style={{ width: `${(100 * (v ?? 0)) / Math.max(0.001, l.score.intent.raw)}%`, background: colorOf(t as SignalTypeId) }} />)}
                          </div>
                          <div className="sig-meta">{l.score.intent.distinctTypes} type{l.score.intent.distinctTypes === 1 ? "" : "s"}{l.score.intent.stacked ? " · stacked" : ""}</div>
                        </td>
                        {!solo && <td className="num">{lifts[l.companyKey] ? <span className={lifts[l.companyKey].lift > 0 ? "delta up" : "delta"} title={`Best single signal: ${SHORT_LABEL[lifts[l.companyKey].bestType!]} (${lifts[l.companyKey].bestSingle})`}>{lifts[l.companyKey].lift > 0 ? `+${lifts[l.companyKey].lift}` : "0"}</span> : "—"}</td>}
                        <td className="num">{l.score.confidence.score}</td>
                        <td><span className={`chip ${l.score.window30d}`}>{l.score.window30d}</span></td>
                        <td>
                          {t ? (<>
                            <div className="sig-title" title={t.title}>{t.title}</div>
                            <div className="sig-meta">{SIGNAL_BY_ID[t.type].label} · {t.publishedAt.slice(0, 10)} · <a href={t.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{t.source}</a></div>
                          </>) : "—"}
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" aria-label={`Compare ${c.name}`} checked={picked.includes(l.companyKey)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, l.companyKey].slice(-2) : p.filter((x) => x !== l.companyKey)))} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="hint" style={{ marginTop: 8 }}>* Likelihood of evaluating a solution within 30 days. A prediction from public signals, not confirmed purchase intent. Click a row for the evidence trail.</p>
            </>
          )}

          {tab === "compare" && run && ranked && (() => {
            if (picked.length < 2) return <div className="card card-pad">Tick two leads in the table to see why one ranks above the other.</div>;
            const [a, b] = picked.map((k) => ranked.leads.find((l) => l.companyKey === k)).filter(Boolean).sort((x, y) => x!.rank - y!.rank) as NonNullable<(typeof ranked.leads)[number]>[];
            if (!a || !b) return <div className="card card-pad">One of the picked companies is no longer ranked.</div>;
            const cmp = compare(a.score, b.score, weights);
            const biggest = [...cmp.rows].sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff))[0];
            return (
              <div className="card card-pad">
                <p style={{ marginTop: 0 }}><b>{company(a.companyKey).name}</b> (#{a.rank}, {a.score.total}) ranks above <b>{company(b.companyKey).name}</b> (#{b.rank}, {b.score.total}) by {cmp.totalDiff} points. The biggest difference is <b>{biggest.label.toLowerCase()}</b> ({biggest.diff > 0 ? "+" : ""}{biggest.diff}).</p>
                <table className="mini">
                  <thead><tr><th>Component</th><th>{company(a.companyKey).name}</th><th>{company(b.companyKey).name}</th><th>Difference</th></tr></thead>
                  <tbody>
                    {cmp.rows.map((r) => <tr key={r.label}><td>{r.label}</td><td className="n">{r.a}</td><td className="n">{r.b}</td><td className="n"><b>{r.diff > 0 ? "+" : ""}{r.diff}</b></td></tr>)}
                    {cmp.fitDims.map((r) => <tr key={r.label}><td className="hint">Fit: {r.label}</td><td className="n">{r.a}</td><td className="n">{r.b}</td><td className="n">{r.diff > 0 ? "+" : ""}{r.diff}</td></tr>)}
                    <tr><td className="hint">Freshest signal</td><td className="n">{a.score.timing.freshestDays ?? "—"}d</td><td className="n">{b.score.timing.freshestDays ?? "—"}d</td><td /></tr>
                    <tr><td className="hint">Signal types</td><td className="n">{a.score.intent.distinctTypes}</td><td className="n">{b.score.intent.distinctTypes}</td><td /></tr>
                    <tr><td className="hint">Confidence</td><td className="n">{a.score.confidence.score}</td><td className="n">{b.score.confidence.score}</td><td /></tr>
                  </tbody>
                </table>
              </div>
            );
          })()}

          {tab === "near" && run && ranked && (
            <table className="leads">
              <thead><tr><th>Company</th><th>Why it was left out</th><th>Score if ranked</th></tr></thead>
              <tbody>
                {[...ranked.nearMisses, ...run.excluded].map((n) => (
                  <tr key={n.companyKey}><td><div className="co-name">{n.name}</div><div className="co-dom">{n.domain ?? ""}</div></td><td>{n.reason}</td><td className="num">{n.score ?? "—"}</td></tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === "log" && (
            <div className="two" style={{ gridTemplateColumns: "280px 1fr", alignItems: "start" }}>
              <div className="card card-pad">
                <div className="stages">
                  {(stages.length ? stages : run?.sample ? [] : []).map((s) => (
                    <div key={s.name} className={`stage ${s.status}`}><span className="dot" /><div><div>{s.name}</div>{s.detail && <div className="d">{s.detail}</div>}</div></div>
                  ))}
                  {!stages.length && <span className="hint">Stage progress appears here during a run.</span>}
                </div>
                {run && (
                  <table className="mini" style={{ marginTop: 12 }}>
                    <tbody>{Object.entries(run.stats).map(([k, v]) => <tr key={k}><td>{k}</td><td className="n">{v}</td></tr>)}</tbody>
                  </table>
                )}
              </div>
              <div className="log">
                {(running || !run ? liveLog : run.log).map((e, i) => (
                  <div key={i} className={e.level}><span className="stg">[{e.stage}]</span> {e.msg}</div>
                ))}
                {!liveLog.length && !run && <div className="hint">No run yet.</div>}
              </div>
            </div>
          )}

          {tab === "sources" && (
            <table className="leads">
              <thead><tr><th>Source</th><th>Access and terms</th><th>Key</th><th>Backtest</th><th>Last run</th></tr></thead>
              <tbody>
                {policies.map((p) => {
                  const st = run?.sources.find((s) => s.id === p.id);
                  return (
                    <tr key={p.id}>
                      <td><div className="co-name">{p.policy.name}</div><div className="co-dom">{p.policy.notes}</div></td>
                      <td style={{ fontSize: 12.5 }}>{p.policy.access}<div className="hint">{p.policy.terms}</div></td>
                      <td>{p.policy.auth === "None" ? <span className="chip">none</span> : <span className={`chip ${p.available ? "verified" : "inferred"}`}>{p.available ? "set" : `needs ${p.policy.auth}`}</span>}</td>
                      <td>{p.supportsBacktest ? "yes" : "no"}</td>
                      <td>{st ? (<><span className={`chip ${st.ok ? "verified" : "neg"}`}>{st.ok ? "ok" : "failed"}</span><div className="sig-meta">{st.events} events · {st.calls} calls · {(st.ms / 1000).toFixed(1)}s</div>{st.errors.slice(0, 2).map((e, i) => <div key={i} className="sig-meta">{e}</div>)}</>) : <span className="hint">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </main>
      </div>

      {openLead && run && profile && (
        <LeadCard
          lead={openLead}
          company={company(openLead.companyKey)}
          events={run.events.filter((e) => e.companyKey === openLead.companyKey)}
          profile={profile}
          explanation={explanations[openLead.companyKey]}
          asOf={run.asOf}
          windowDays={windowN}
          delta={deltas[openLead.companyKey]}
          baselineLabel={baseline ? `${SHORT_LABEL[baseline]} only` : undefined}
          sample={run.sample}
          onClose={() => setOpen(null)}
          onExplain={() => explain(openLead.companyKey)}
        />
      )}
    </>
  );
}
