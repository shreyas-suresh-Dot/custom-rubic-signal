// Polite HTTP: timeout, in-memory cache, per-host concurrency, robots.txt check for web pages.
const UA = process.env.CRAWLER_USER_AGENT || "SignalLeadsBot/0.1 (+https://github.com/; research use; respects robots.txt)";

type Entry = { at: number; value: unknown };
const cache = new Map<string, Entry>();
const DEFAULT_TTL = 6 * 3600_000;

const hostActive = new Map<string, number>();
const MAX_PER_HOST = 3;

async function acquire(host: string) {
  while ((hostActive.get(host) ?? 0) >= MAX_PER_HOST) await new Promise((r) => setTimeout(r, 50));
  hostActive.set(host, (hostActive.get(host) ?? 0) + 1);
}
function release(host: string) {
  hostActive.set(host, Math.max(0, (hostActive.get(host) ?? 1) - 1));
}

export interface FetchOpts {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  ttlMs?: number;
  as?: "json" | "text";
}

export async function http<T = unknown>(url: string, o: FetchOpts = {}): Promise<T> {
  const key = `${o.method ?? "GET"} ${url} ${o.body ? JSON.stringify(o.body) : ""}`;
  const hit = cache.get(key);
  const ttl = o.ttlMs ?? DEFAULT_TTL;
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const host = new URL(url).host;
  await acquire(host);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 15000);
  try {
    const res = await fetch(url, {
      method: o.method ?? "GET",
      headers: { "user-agent": UA, accept: o.as === "text" ? "text/html,*/*" : "application/json", ...(o.body ? { "content-type": "application/json" } : {}), ...o.headers },
      body: o.body ? JSON.stringify(o.body) : undefined,
      signal: ctrl.signal,
      redirect: "follow",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${host}`);
    const value = o.as === "text" ? await res.text() : await res.json();
    cache.set(key, { at: Date.now(), value });
    return value as T;
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error(`Timeout from ${host}`);
    throw e;
  } finally {
    clearTimeout(timer);
    release(host);
  }
}

const robotsCache = new Map<string, string[]>();

/** Returns true if robots.txt allows a generic crawler to fetch this path. Fails open only when robots.txt is missing. */
export async function robotsAllowed(url: string): Promise<boolean> {
  const u = new URL(url);
  const origin = u.origin;
  let disallows = robotsCache.get(origin);
  if (!disallows) {
    disallows = [];
    try {
      const txt = await http<string>(`${origin}/robots.txt`, { as: "text", timeoutMs: 6000, ttlMs: 24 * 3600_000 });
      let applies = false;
      for (const raw of txt.split(/\r?\n/)) {
        const line = raw.split("#")[0].trim();
        const m = /^(user-agent|disallow):\s*(.*)$/i.exec(line);
        if (!m) continue;
        if (m[1].toLowerCase() === "user-agent") applies = m[2].trim() === "*" || /signalleads/i.test(m[2]);
        else if (applies && m[2].trim()) disallows.push(m[2].trim());
      }
    } catch {
      /* no robots.txt → allowed */
    }
    robotsCache.set(origin, disallows);
  }
  const path = u.pathname || "/";
  return !disallows.some((d) => d === "/" || path.startsWith(d));
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}
