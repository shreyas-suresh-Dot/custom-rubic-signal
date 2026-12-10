// Link verification: open each cited signal's URL and check that it is live and mentions the company.
import { http, mapLimit, robotsAllowed } from "./http";
import { htmlToText, normalizeName } from "./text";
import type { SignalEvent, Verification } from "./types";

export async function verifyEvent(e: SignalEvent, companyName: string): Promise<Verification> {
  const checkedAt = new Date().toISOString();
  if (!/^https?:\/\//.test(e.url) || e.url.includes("example.com")) return { status: "not_checked", note: "Sample or non-web link", checkedAt };
  try {
    if (!(await robotsAllowed(e.url))) return { status: "not_checked", note: "The site's robots.txt disallows automated checks; open the link to confirm", checkedAt };
  } catch { /* treat as allowed */ }
  const ctrl = AbortSignal.timeout(7000);
  let res: Response;
  try {
    res = await fetch(e.url, { redirect: "follow", signal: ctrl, headers: { "user-agent": process.env.CRAWLER_USER_AGENT || "SignalLeadsBot/0.1 (link verification)", accept: "text/html,application/json,*/*" } });
  } catch (err) {
    return { status: "unreachable", note: `Could not reach the page (${(err as Error).name === "TimeoutError" ? "timeout" : "network error"})`, checkedAt };
  }
  if (res.status === 404 || res.status === 410) return { status: "dead", note: `Page no longer exists (HTTP ${res.status}); the posting may have closed`, checkedAt, httpStatus: res.status };
  if (!res.ok) return { status: "unreachable", note: `HTTP ${res.status}: the site blocks automated checks; open the link to confirm`, checkedAt, httpStatus: res.status };
  const body = (await res.text()).slice(0, 400_000);
  const text = htmlToText(body, 200_000).toLowerCase();
  const name = normalizeName(companyName);
  const tokens = name.split(" ").filter((t) => t.length > 3);
  const hit = (name && text.includes(name)) || (tokens.length > 0 && tokens.every((t) => text.includes(t)));
  return hit
    ? { status: "verified", note: `Page is live and mentions "${companyName}"`, checkedAt, httpStatus: res.status }
    : { status: "live", note: `Page is live, but "${companyName}" was not found in its text (it may load with JavaScript)`, checkedAt, httpStatus: res.status };
}

/** Verify events in place; a dead link halves the event's reliability (and so its score contribution). */
export async function verifyEvents(events: SignalEvent[], nameOf: (key: string) => string, limit = 40) {
  const todo = events.slice(0, limit);
  await mapLimit(todo, 8, async (e) => {
    e.verification = await verifyEvent(e, nameOf(e.companyKey));
    if (e.verification.status === "dead") e.reliability = Math.round(e.reliability * 50) / 100;
  });
  return todo.length;
}

export { http };
