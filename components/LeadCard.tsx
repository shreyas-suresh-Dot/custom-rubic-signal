"use client";
import { useState } from "react";
import { SHORT_LABEL, SIGNAL_BY_ID } from "@/lib/signals";
import type { Company, Explanation, Lead, ProductProfile, SignalEvent, Verification } from "@/lib/types";

const V_LABEL: Record<Verification["status"], string> = {
  verified: "✓ verified", live: "link live", dead: "dead link", unreachable: "couldn't check", not_checked: "not checked",
};

/** Shows whether the app opened the signal's link and found the company on that page. */
export function VerifyBadge({ v }: { v?: Verification }) {
  if (!v) return <span className="vbadge none" title="Not checked yet. Use Re-check links on the lead card.">not checked yet</span>;
  return <span className={`vbadge ${v.status}`} title={`${v.note}\nChecked ${v.checkedAt.slice(0, 16).replace("T", " ")} UTC`}>{V_LABEL[v.status]}</span>;
}

const fmt = (iso: string) => iso.slice(0, 10);

export function Timeline({ events, asOf, windowDays }: { events: SignalEvent[]; asOf: string; windowDays: number }) {
  const end = Date.parse(asOf);
  const oldest = Math.min(end - windowDays * 86_400_000, ...events.map((e) => Date.parse(e.publishedAt)));
  const span = Math.max(1, end - oldest);
  const W = 640, L = 16, R = 16, y = 62;
  const X = (t: number) => L + ((t - oldest) / span) * (W - L - R);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => oldest + f * span);
  const sorted = [...events].sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  return (
    <svg viewBox={`0 0 ${W} 100`} width="100%" role="img" aria-label="Signal timeline">
      <line x1={L} x2={W - R} y1={y} y2={y} stroke="#cfd5de" />
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={X(t)} x2={X(t)} y1={y - 4} y2={y + 4} stroke="#cfd5de" />
          <text x={X(t)} y={y + 22} fontSize="10.5" textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"} fill="#8a93a0">
            {i === 4 ? "today" : new Date(t).toISOString().slice(5, 10)}
          </text>
        </g>
      ))}
      {sorted.map((e, i) => {
        const neg = e.polarity === -1;
        const x = X(Date.parse(e.publishedAt));
        const lift = i % 2 === 0 ? 16 : 34;
        return (
          <g key={e.id}>
            <title>{`${fmt(e.publishedAt)} · ${SIGNAL_BY_ID[e.type].label}: ${e.title}`}</title>
            <line x1={x} x2={x} y1={y} y2={y - lift + 4} stroke={neg ? "#c2413b" : "#3b5bdb"} strokeOpacity="0.4" />
            <circle cx={x} cy={y} r={6} fill={neg ? "#c2413b" : "#3b5bdb"} fillOpacity={neg ? 0.9 : 0.85} stroke="#fff" strokeWidth="1.5" />
            <text x={x} y={y - lift} fontSize="10.5" textAnchor={x < 60 ? "start" : x > W - 60 ? "end" : "middle"} fill={neg ? "#c2413b" : "#4b5563"}>
              {SHORT_LABEL[e.type]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function LeadCard(props: {
  lead: Lead; company: Company; events: SignalEvent[]; profile: ProductProfile; explanation?: Explanation;
  asOf: string; windowDays: number; delta?: number | null; baselineLabel?: string; onClose: () => void; onExplain?: () => Promise<void>; onReverify?: () => Promise<void>; sample?: boolean;
}) {
  const { lead, company: c, events, explanation: ex, asOf } = props;
  const s = lead.score;
  const byId = new Map(events.map((e) => [e.id, e]));
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const evs = [...events].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  const contribById = new Map([...s.intent.contributions, ...s.negative.contributions].map((x) => [x.eventId, x]));

  return (
    <>
      <div className="drawer-back" onClick={props.onClose} />
      <aside className="drawer" aria-label={`Lead: ${c.name}`}>
        <div className="drawer-head">
          <button className="btn small close" onClick={props.onClose}>Close</button>
          <div className="sig-meta">#{lead.rank} lead{props.delta != null && props.baselineLabel ? ` · ${props.delta > 0 ? `+${props.delta}` : props.delta} places vs ${props.baselineLabel}` : ""}</div>
          <h2>{c.name}</h2>
          <div className="btns" style={{ alignItems: "center" }}>
            {c.domain && <span className="co-dom">{c.domain}</span>}
            <span className={`chip ${c.domainStatus}`}>domain {c.domainStatus}</span>
            <span className={`chip ${s.window30d}`}>{s.window30d} likelihood within 30 days (prediction)</span>
            {c.industry && <span className="chip">{c.industry}</span>}
            {c.sizeEstimate != null && <span className="chip">~{c.sizeEstimate} people</span>}
            {c.region && <span className="chip">{c.region}</span>}
            {c.band && <span className="chip">band: {props.profile.rubric.bands.find((b) => b.id === c.band)?.label ?? c.band}</span>}
          </div>
        </div>
        <div className="drawer-body">
          <div className="scoregrid">
            <div className="scorecell"><div className="v">{s.total}</div><div className="l">Score / 100</div></div>
            <div className="scorecell"><div className="v">{s.fit.score}</div><div className="l">Fit</div></div>
            <div className="scorecell"><div className="v">{s.intent.score}</div><div className="l">Intent{s.intent.stacked ? " (stacked)" : ""}</div></div>
            <div className="scorecell"><div className="v">{s.timing.score}</div><div className="l">Timing{s.timing.freshestDays != null ? ` · ${Math.round(s.timing.freshestDays)}d` : ""}</div></div>
            <div className="scorecell"><div className="v">{s.confidence.score}</div><div className="l">Confidence</div></div>
          </div>

          <div className={`likely ${s.window30d}`}>
            <b>{s.window30d} likelihood of evaluating within 30 days</b> <span className="num">({s.likelihood.score}/100)</span>
            <div className="sig-meta">{s.likelihood.reason}. This is a prediction from public signals, not confirmed purchase intent.</div>
            {s.likelihood.missingForHigh.length > 0 && <div className="sig-meta">Missing for High: {s.likelihood.missingForHigh.join("; ")}.</div>}
          </div>

          <h4>Evidence trail</h4>
          <details className="trail" open>
            <summary>Intent {s.intent.score} · {s.intent.contributions.length} signals, {s.intent.distinctTypes} type{s.intent.distinctTypes === 1 ? "" : "s"}{s.intent.stacked ? " · +stack bonus" : ""}</summary>
            <div className="inner">
              <table className="mini">
                <thead><tr><th>Signal</th><th>Age</th><th>Relevance</th><th>Band ×</th><th>Decay</th><th>Source</th><th>Repeat</th><th>Value</th></tr></thead>
                <tbody>
                  {s.intent.contributions.map((ct) => {
                    const e = byId.get(ct.eventId);
                    return (
                      <tr key={ct.eventId}>
                        <td>{e ? <a href={e.url} target="_blank" rel="noreferrer">{e.title}</a> : ct.eventId}<div className="sig-meta">{SIGNAL_BY_ID[ct.type].label}</div></td>
                        <td className="n">{Math.round(ct.ageDays)}d</td>
                        <td className="n">{ct.relevance.toFixed(2)}</td>
                        <td className="n">{ct.bandMultiplier === 1 ? "—" : `×${ct.bandMultiplier}`}</td>
                        <td className="n">×{ct.decay.toFixed(2)}</td>
                        <td className="n">×{ct.reliability.toFixed(2)}</td>
                        <td className="n">×{ct.sameTypeFactor.toFixed(2)}</td>
                        <td className="n"><b>{ct.value.toFixed(3)}</b></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="hint" style={{ marginTop: 6 }}>Value = relevance (plan × industry band) × 0.5^(age ÷ half-life) × source reliability × repeat factor. Sum {s.intent.raw} → intent {s.intent.score}.</div>
            </div>
          </details>
          <details className="trail">
            <summary>Fit {s.fit.score} · custom rubric{c.band ? `, ${props.profile.rubric.bands.find((b) => b.id === c.band)?.label ?? c.band} band` : ""}</summary>
            <div className="inner">
              <table className="mini">
                <thead><tr><th>Dimension</th><th>Points</th><th>Basis</th></tr></thead>
                <tbody>
                  {s.fit.parts.map((p) => (
                    <tr key={p.dim}><td>{p.dim}{!p.known && <span className="chip" style={{ marginLeft: 6 }}>unknown</span>}</td><td className="n">{p.points}/{p.max}</td><td>{p.note}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <details className="trail">
            <summary>Timing {s.timing.score} · Penalty −{s.negative.penalty} · Confidence {s.confidence.score}</summary>
            <div className="inner">
              <p className="hint">Timing from the freshest relevant signal: &lt;14 days = 100, &lt;30 = 65, &lt;60 = 30. Freshest: {s.timing.freshestDays ?? "none"} days.</p>
              {s.negative.contributions.length > 0 && <p className="hint">Negative signals: {s.negative.contributions.map((n) => `${SIGNAL_BY_ID[n.type].label} (${Math.round(n.ageDays)}d ago)`).join(", ")}</p>}
              <p className="hint">Confidence: {s.confidence.notes.join(" · ")}</p>
            </div>
          </details>

          <h4>Signal timeline</h4>
          <Timeline events={events} asOf={asOf} windowDays={props.windowDays} />

          <div className="btns" style={{ alignItems: "center", justifyContent: "space-between", marginTop: 18 }}>
            <h4 style={{ margin: 0 }}>Signals ({evs.length}): where each one came from</h4>
            {props.onReverify && !props.sample && (
              <button className="btn small" disabled={checking} onClick={async () => { setChecking(true); try { await props.onReverify!(); } finally { setChecking(false); } }}>{checking ? "Checking links…" : "Re-check links"}</button>
            )}
          </div>
          <table className="mini" style={{ marginTop: 8 }}>
            <thead><tr><th>Date</th><th>Signal (opens the source)</th><th>Found via</th><th>Link check</th><th>Points</th></tr></thead>
            <tbody>
              {evs.map((e) => (
                <tr key={e.id}>
                  <td className="n" style={{ textAlign: "left" }}>{fmt(e.publishedAt)}{e.repost && <div className="sig-meta">repost; first seen {fmt(e.firstSeenAt ?? e.publishedAt)}</div>}</td>
                  <td>
                    {e.polarity === -1 && <span className="chip neg" style={{ marginRight: 4 }}>negative</span>}
                    <a href={e.url} target="_blank" rel="noreferrer" className="siglink">{e.title} ↗</a>
                    <div className="sig-meta url">{e.url}</div>
                    <div className="sig-meta">{SIGNAL_BY_ID[e.type].label} · <i>Our reading:</i> {e.relevanceReason}</div>
                  </td>
                  <td className="sig-meta" style={{ minWidth: 140 }}>{e.foundVia ?? e.source}<div>found {fmt(e.discoveredAt)}</div></td>
                  <td><VerifyBadge v={e.verification} />{e.verification && <div className="sig-meta">{e.verification.note}</div>}</td>
                  <td className="n">{contribById.get(e.id) ? (contribById.get(e.id)!.polarity === -1 ? "−" : "") + contribById.get(e.id)!.value.toFixed(3) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">“✓ verified” means the app opened the link and found {c.name} on the page. “link live” means the page loads, but the name wasn&apos;t found in its text, often because the page loads with JavaScript. Open the link to confirm.</p>

          {ex ? (
            <>
              <h4>Why it fits · Why now</h4>
              <div className="two">
                <div className="box"><h5>Why it fits</h5><ul>{ex.whyFit.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
                <div className="box"><h5>Why now</h5><ul>{ex.whyNow.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
              </div>
              <h4>Evidence vs inference</h4>
              <div className="two">
                <div className="box evidence">
                  <h5>Evidence (sourced)</h5>
                  <ul>{ex.evidence.map((x, i) => { const e = byId.get(x.eventId); return <li key={i}>{x.text} {e && <a href={e.url} target="_blank" rel="noreferrer">[source]</a>}</li>; })}</ul>
                </div>
                <div className="box inference">
                  <h5>Our inference (not confirmed)</h5>
                  <ul>{ex.inferences.map((x, i) => <li key={i}>{x}</li>)}</ul>
                </div>
              </div>
              <h4>Outreach</h4>
              <p style={{ margin: "0 0 6px" }}><b>Angle:</b> {ex.angle}</p>
              <p style={{ margin: "0 0 10px" }}><b>Approach:</b> {ex.buyerRole} <span className="hint">(a role, not a named person)</span></p>
              <div className="draft"><b>Subject:</b> {ex.draft.subject}{"\n\n"}{ex.draft.body}</div>
              <div className="btns" style={{ marginTop: 8, alignItems: "center" }}>
                <button className="btn small" onClick={async () => { await navigator.clipboard.writeText(`Subject: ${ex.draft.subject}\n\n${ex.draft.body}`); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy draft"}</button>
                <span className="approval">Draft only. Nothing is sent; a person must review and approve it.</span>
              </div>
              {ex.lintFlags.length > 0 && <p className="hint">Wording check rewrote: {ex.lintFlags.join(", ")}.</p>}
            </>
          ) : (
            <div className="banner info" style={{ marginTop: 16 }}>
              No explanation yet: this company entered the top list after re-weighting.{" "}
              {props.onExplain && !props.sample ? (
                <button className="btn small" disabled={busy} onClick={async () => { setBusy(true); try { await props.onExplain!(); } finally { setBusy(false); } }}>{busy ? "Writing…" : "Write explanation"}</button>
              ) : <span>Explanations need an LLM key.</span>}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
