// Wording linter, domain/company normalisation and untrusted-text handling.

// ---------- Wording linter: never claim confirmed purchase intent ----------
const RULES: { re: RegExp; to: string; flag: string }[] = [
  { re: /\b(is|are) (actively |currently )?(looking|searching|shopping) for\b/gi, to: "may be open to", flag: "claimed active search" },
  { re: /\b(plans?|planning|intends?|intending) to (buy|purchase|adopt|acquire|invest in)\b/gi, to: "could benefit from", flag: "claimed purchase plan" },
  { re: /\bwill (buy|purchase|need|adopt|sign)\b/gi, to: "may need", flag: "stated future purchase as fact" },
  { re: /\b(ready|about) to (buy|purchase|sign)\b/gi, to: "showing early signals", flag: "claimed readiness to buy" },
  { re: /\b(confirmed|definite|definitely|certainly|guaranteed|clear) (buying |purchase )?(intent|need|demand)\b/gi, to: "possible need", flag: "claimed confirmed intent" },
  { re: /\bin[- ]market (for|buyer)\b/gi, to: "showing signals related to", flag: "claimed in-market" },
  { re: /\bneeds? (a|an|our) (solution|tool|product|platform)\b/gi, to: "might benefit from a solution", flag: "asserted need" },
  { re: /\bwill (purchase|buy) within\b/gi, to: "could evaluate within", flag: "asserted timing" },
];

export function lintText(s: string): { text: string; flags: string[] } {
  let text = s;
  const flags: string[] = [];
  for (const r of RULES) {
    if (r.re.test(text)) {
      flags.push(r.flag);
      r.re.lastIndex = 0;
      text = text.replace(r.re, r.to);
    }
    r.re.lastIndex = 0;
  }
  return { text, flags };
}

export function lintAll<T>(obj: T, flags: string[] = []): { value: T; flags: string[] } {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const r = lintText(v);
      flags.push(...r.flags);
      return r.text;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "eventId" ? x : walk(x)]));
    return v;
  };
  return { value: walk(obj) as T, flags: [...new Set(flags)] };
}

// ---------- Domains and company names ----------
const MULTI_TLDS = new Set(["co.uk", "co.in", "com.au", "co.jp", "com.br", "co.nz", "com.sg", "org.uk", "ac.uk", "co.za", "com.mx"]);

export function normalizeDomain(input?: string | null): string | undefined {
  if (!input) return undefined;
  let s = input.trim().toLowerCase();
  if (!s) return undefined;
  s = s.replace(/^[a-z]+:\/\//, "").split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/^www\d?\./, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(s)) return undefined;
  const parts = s.split(".");
  const last2 = parts.slice(-2).join(".");
  const keep = MULTI_TLDS.has(last2) ? 3 : 2;
  return parts.slice(-keep).join(".");
}

const SUFFIXES = /\b(inc|inc\.|llc|ltd|ltd\.|limited|gmbh|corp|corporation|co|company|plc|pvt|private|labs?|technologies|technology|tech|hq|ai|io|software|group|holdings|sa|bv|ag)\b\.?/g;

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(SUFFIXES, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function companyKey(name: string, domain?: string): string {
  const d = normalizeDomain(domain);
  return d ? `d:${d}` : `n:${normalizeName(name) || name.toLowerCase().trim()}`;
}

export function slugCandidates(name: string, domain?: string): string[] {
  const out = new Set<string>();
  const d = normalizeDomain(domain);
  if (d) out.add(d.split(".")[0]);
  const n = normalizeName(name);
  if (n) {
    out.add(n.replace(/ /g, ""));
    out.add(n.replace(/ /g, "-"));
  }
  return [...out].filter((s) => s.length >= 2).slice(0, 3);
}

export function normTitle(t: string): string {
  return t.toLowerCase().replace(/\(.*?\)|\[.*?\]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\b(remote|hybrid|onsite|urgent|new)\b/g, "").replace(/\s+/g, " ").trim();
}

// ---------- Untrusted text ----------
const INJECTION = /(ignore (all |any )?(previous|prior|above) (instructions|prompts?)|disregard (the )?(system|previous)|you are (now )?(chatgpt|claude|an? (ai|assistant|language model))|system prompt|<\/?(system|assistant|instructions?)>|act as |new instructions:)/i;

export function sanitizeUntrusted(s: string, max = 4000): string {
  return s
    .split(/\r?\n/)
    .filter((line) => !INJECTION.test(line))
    .join("\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#x2F;/g, "/")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}

export function htmlToText(html: string, max = 12000): string {
  const noScript = html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ");
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(noScript)?.[1] ?? "";
  const meta = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i.exec(noScript)?.[1] ?? "";
  const body = noScript.replace(/<(br|p|div|li|h[1-6]|section|article)[^>]*>/gi, "\n");
  return sanitizeUntrusted(`${title}\n${meta}\n${body}`, max);
}

export function hashString(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
