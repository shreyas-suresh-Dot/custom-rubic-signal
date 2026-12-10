"use client";
import { SHORT_LABEL, SIGNAL_BY_ID } from "@/lib/signals";
import type { ProductProfile, SignalTypeId, Weights } from "@/lib/types";

type Props = {
  profile: ProductProfile;
  weights: Weights;
  setProfile: (p: ProductProfile) => void;
  setWeights: (w: Weights) => void;
  resetProfile: () => void;
  resetWeights: () => void;
};

function Slider({ label, value, min, max, step, onChange, fmt }: { label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt?: (v: number) => string }) {
  return (
    <div className="slider wide">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="num">{fmt ? fmt(value) : value.toFixed(2)}</span>
    </div>
  );
}

function Num({ value, onChange, min, max, step }: { value: number; onChange: (v: number) => void; min: number; max: number; step: number }) {
  return <input className="numin" type="number" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || 0)))} />;
}

/** Every scoring knob in one place. The ranking is recomputed in the browser on each change. */
export function ScoringPanel({ profile, weights: w, setProfile, setWeights, resetProfile, resetWeights }: Props) {
  const set = (patch: Partial<Weights>) => setWeights({ ...w, ...patch });
  const dims = profile.rubric.dimensions;
  const dimTotal = dims.reduce((s, d) => s + d.points, 0) || 1;
  const planTypes = profile.signalPlan.map((p) => p.type);
  const setDim = (i: number, points: number) => setProfile({ ...profile, rubric: { ...profile.rubric, dimensions: dims.map((d, j) => (j === i ? { ...d, points } : d)) } });
  const setBandSignal = (bi: number, t: SignalTypeId, m: number) =>
    setProfile({ ...profile, rubric: { ...profile.rubric, bands: profile.rubric.bands.map((b, j) => (j === bi ? { ...b, signalMultipliers: { ...b.signalMultipliers, [t]: m } } : b)) } });
  const setPlan = (i: number, patch: Partial<ProductProfile["signalPlan"][number]>) =>
    setProfile({ ...profile, signalPlan: profile.signalPlan.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const sumC = w.fit + w.intent + w.timing;

  return (
    <div className="scoring">
      <div className="btns" style={{ marginBottom: 12 }}>
        <button className="btn small" onClick={resetWeights}>Reset weights and thresholds</button>
        <button className="btn small" onClick={resetProfile}>Reset rubric and signal plan to the AI-designed version</button>
        <span className="hint">Changes re-rank instantly. Exports include your edited scoring.</span>
      </div>

      <div className="scoring-grid">
        <div className="card card-pad">
          <h4>Overall score</h4>
          <p className="hint">Score = fit × {w.fit.toFixed(2)} + intent × {w.intent.toFixed(2)} + timing × {w.timing.toFixed(2)} − penalty{Math.abs(sumC - 1) > 0.01 ? ` (weights sum to ${sumC.toFixed(2)}; scores scale with that)` : ""}</p>
          <Slider label="Fit" value={w.fit} min={0} max={1} step={0.05} onChange={(v) => set({ fit: v })} />
          <Slider label="Intent" value={w.intent} min={0} max={1} step={0.05} onChange={(v) => set({ intent: v })} />
          <Slider label="Timing" value={w.timing} min={0} max={1} step={0.05} onChange={(v) => set({ timing: v })} />
          <Slider label="Negative signal penalty (max points)" value={w.negativePenalty} min={0} max={60} step={5} onChange={(v) => set({ negativePenalty: v })} fmt={(v) => String(v)} />
        </div>

        <div className="card card-pad">
          <h4>30-day likelihood</h4>
          <p className="hint">Likelihood = 0.5×intent + 0.35×timing + 0.15×fit. High needs the score threshold, a fresh signal and established fit. It is a prediction, not confirmed intent.</p>
          <Slider label="High at or above" value={w.highAt} min={30} max={90} step={1} onChange={(v) => set({ highAt: v })} fmt={(v) => String(v)} />
          <Slider label="Medium at or above" value={w.mediumAt} min={10} max={80} step={1} onChange={(v) => set({ mediumAt: Math.min(v, w.highAt - 1) })} fmt={(v) => String(v)} />
          <Slider label="High needs a signal ≤ N days old" value={w.freshDays} min={7} max={60} step={1} onChange={(v) => set({ freshDays: v })} fmt={(v) => `${v}d`} />
          <Slider label="High needs fit at least" value={w.highMinFit} min={0} max={90} step={5} onChange={(v) => set({ highMinFit: v })} fmt={(v) => String(v)} />
        </div>

        <div className="card card-pad">
          <h4>Intent mechanics</h4>
          <Slider label="Bonus for 2+ signal types" value={w.stackBonus} min={0} max={0.5} step={0.05} onChange={(v) => set({ stackBonus: v })} />
          <Slider label="Repeat factor (2nd event of a type ×)" value={w.diminishing} min={0} max={1} step={0.05} onChange={(v) => set({ diminishing: v })} />
          <Slider label="Intent saturation (lower = easier to max)" value={w.intentSaturation} min={0.3} max={2} step={0.05} onChange={(v) => set({ intentSaturation: v })} />
          <Slider label="Unknown fit dimensions get" value={w.unknownPrior} min={0} max={1} step={0.05} onChange={(v) => set({ unknownPrior: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
        </div>

        <div className="card card-pad">
          <h4>Fit rubric (points per dimension)</h4>
          <table className="mini">
            <thead><tr><th>Dimension</th><th>Points</th><th>Share</th></tr></thead>
            <tbody>
              {dims.map((d, i) => (
                <tr key={d.id}>
                  <td>{d.label}<div className="sig-meta">{d.question}</div></td>
                  <td><Num value={d.points} min={0} max={100} step={5} onChange={(v) => setDim(i, v)} /></td>
                  <td className="n">{Math.round((d.points / dimTotal) * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">Points are normalised to 100, so only their proportions matter.</p>
        </div>
      </div>

      <div className="card card-pad" style={{ marginTop: 12 }}>
        <h4>Signals: relevance, half-life, and industry-band multipliers</h4>
        <div style={{ overflowX: "auto" }}>
          <table className="mini">
            <thead>
              <tr>
                <th>Signal</th><th>On</th><th>Relevance</th><th>Half-life</th>
                {profile.rubric.bands.map((b) => <th key={b.id} title={b.description}>{b.label} ×</th>)}
              </tr>
            </thead>
            <tbody>
              {profile.signalPlan.map((p, i) => (
                <tr key={p.type} className={p.enabled ? "" : "off"}>
                  <td>{SIGNAL_BY_ID[p.type].label}<div className="sig-meta">{p.rationale}</div></td>
                  <td><input type="checkbox" checked={p.enabled} onChange={(e) => setPlan(i, { enabled: e.target.checked })} /></td>
                  <td style={{ minWidth: 150 }}><div className="slider tight"><input type="range" min={0} max={1} step={0.05} value={p.relevance} onChange={(e) => setPlan(i, { relevance: Number(e.target.value) })} /><span className="num">{p.relevance.toFixed(2)}</span></div></td>
                  <td style={{ whiteSpace: "nowrap" }}><Num value={p.halfLifeDays} min={3} max={180} step={1} onChange={(v) => setPlan(i, { halfLifeDays: v })} /> d</td>
                  {profile.rubric.bands.map((b, bi) => (
                    <td key={b.id}><Num value={b.signalMultipliers[p.type] ?? 1} min={0.5} max={1.5} step={0.1} onChange={(v) => setBandSignal(bi, p.type, v)} /></td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">
          Half-life: days until a signal counts half as much. Band multipliers re-weight a signal for companies in that industry band (0.5–1.5).
          {planTypes.length === 0 && " No signal types in the plan."}
        </p>
        <p className="hint">Signal types: {planTypes.map((t) => SHORT_LABEL[t]).join(", ")}.</p>
      </div>
    </div>
  );
}
