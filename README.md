# Signal Leads

Finds and ranks B2B companies likely to evaluate a given SaaS product within 30 days, using dated public signals, and explains each pick with cited evidence. Built for Quest 03: Identifying Customers Before They Start Looking for a Solution.

## Run locally

```bash
npm install
cp .env.example .env.local     # add ANTHROPIC_API_KEY, GEMINI_API_KEY, EXA_API_KEY
npm run dev                    # http://localhost:3000
```

With no keys, use **Load sample**. It loads a clearly labelled synthetic run with fictional companies, so you can explore the interface.

## Deploy to Vercel

Import the folder or repo as a Next.js project and add the same environment variables. Runs stream progress and can take up to 5 minutes. `maxDuration` is set to 300 seconds on `/api/run`, so use a plan that allows that.

## How it works

1. **Understand** – reads the product URL (after checking robots.txt) and the description. The LLM returns the problems the product solves, the buyer roles, an ICP (inferred if none is given) and any ICP warnings.
2. **Signal plan** – maps each problem to signal types from a generic 13-type library, each with a relevance weight and a half-life, plus short search queries.
3. **Discover** – searches the source allowlist (Exa, HN Algolia, Remotive, Remote OK, GDELT) within the signal window.
4. **Classify and dedupe** – the LLM decides which company each event is about, its signal type and whether it is relevant, and flags staffing agencies. The same job posted on several boards is merged and dated from its first posting. The same story from several outlets is merged into one event with higher reliability.
5. **Enrich** – for the top 28 companies: homepage check (robots.txt), ICP judgements with stated reasons, open roles on the company's own job board (Greenhouse, Lever, Ashby), and a news check for layoffs, hiring freezes and acquisitions.
6. **Score** – deterministic, in `lib/scoring.ts`. The browser reruns it whenever weights change.
   - `score = 0.40·fit + 0.45·intent + 0.15·timing − penalty`
   - Each event's intent contribution is `relevance × 0.5^(age/half-life) × source reliability × 0.6^k` (k = repeat index). Companies with signals of two or more types get a +15% bonus.
   - Confidence is kept separate from the score. Unknown fit dimensions get 40% of their points.
   - If fewer than 5 companies pass the filters, the run relaxes the ICP filters, then doubles the window and searches again.
7. **Explain** – for the top 10 leads: why it fits, why now, evidence citing event IDs, hedged inferences, outreach angle, buyer role and a draft email. A wording check rewrites any claim of confirmed intent.

## Features

- Editable signal plan (on/off, relevance, half-life) and weights, with instant re-ranking
- A "job posts only" vs "all signals" toggle showing each company's rank change
- An evidence trail behind every number, a per-company signal timeline, and evidence kept separate from inference
- Comparison of two leads, a near-misses tab with reasons, a run log with source status, and a sources and policy page
- CSV, JSON and Markdown report exports
- Backtest mode (`as of` date in the UI, or `npx tsx scripts/backtest.ts "<product>" 60`)

## Guardrails

- Only allowlisted sources. robots.txt is checked, results are cached, and every event keeps a link back to its source. No LinkedIn and no personal contact data; leads name a role to approach.
- The 30-day label is always worded as a prediction, and the wording check enforces this.
- Scraped text has instruction-like lines removed and is passed to the LLM marked as untrusted data.
- Budget per run: at most 60 LLM calls, 220 events and 28 enriched companies.
- Drafts are never sent. Each one is marked as needing a person's approval.

## Tests

```bash
npm test       # 22 unit tests: decay, scoring, filters, dedupe/reposts, wording check, text utils
npm run build
```
