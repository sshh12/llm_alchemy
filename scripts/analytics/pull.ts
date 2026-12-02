// On-demand deep dive: GA4, Search Console and Bing Webmaster into a dozen JSON files (gitignored
// .analytics/). The routine read is `npm run checkin`; pull this when a question needs traffic,
// funnel or search detail.
// Reads GOOGLE_APPLICATION_CREDENTIALS (service-account key file), GA4_PROPERTY_ID, GSC_SITE_URL,
// BING_WEBMASTER_API_KEY and BING_SITE_URL from .env. Read-only APIs and scopes only.
// Never prints secrets.
//
//   npm run analytics:pull [-- --out=.analytics/2026-11-16] [--since=2026-11-07]
//
// GA ranges end 2 days ago: GA keeps processing the last ~48 h (newUsers and engagement for
// "yesterday" rose 44-80% on a re-pull).
// Derived files: ga_city_funnel_v2.json (the new-user funnel with and without blocked-district
// cells), gsc_index.json (URL Inspection of every sitemap URL) and gsc_brand_weekly.json (brand
// and other search clicks per weekday, by week).
import "../lib/env.ts";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { isMain, runMain } from "../lib/cli.ts";
import { REPO_ROOT } from "../lib/env.ts";
import { addDays, weekOf } from "./checkin.ts";
import { type GaReport, type GaRow, gaRows, googleClient } from "./google.ts";

type Out = Record<string, string | number | boolean | null>;

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} in .env`);
  return v;
}

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 864e5).toISOString().slice(0, 10);
const round = (x: number, digits: number) => Math.round(x * 10 ** digits) / 10 ** digits;
const share = (y: number, n: number, digits = 1): number | null => (n > 0 ? round((100 * y) / n, digits) : null);

// ------------------------------------------------------------------ pure helpers (tested)

/** <loc> values of a sitemap. */
export function parseSitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));
}

/** Search queries for the game by name, misspellings included (a Search Console RE2 pattern). */
export const BRAND_QUERY = "infini\\w* ?alch|alch\\w* infini|infinte alch|infinity alch|sshh|infinitealchemy";

interface GscDay {
  date: string;
  clicks: number;
  impressions: number;
  position: number;
}

/**
 * Search demand per weekday (Mon-Fri) by week: brand queries, other visible queries, and
 * "hidden", what the daily totals hold beyond both (rare queries Search Console does not name).
 */
export function brandWeekly(all: readonly GscDay[], brand: readonly GscDay[], other: readonly GscDay[]): Out[] {
  const weekdays = (rows: readonly GscDay[], week: string) => rows.filter((r) => weekOf(r.date) === week && r.date < addDays(week, 5));
  const total = (rows: readonly GscDay[], f: (r: GscDay) => number) => rows.reduce((s, r) => s + f(r), 0);
  return [...new Set(all.map((r) => weekOf(r.date)))]
    .sort()
    .map((week) => ({ week, a: weekdays(all, week), b: weekdays(brand, week), o: weekdays(other, week) }))
    .filter(({ a }) => a.length > 0)
    .map(({ week, a, b, o }) => {
      const per = (n: number) => round(n / a.length, 1);
      const [clicks, brandClicks, otherClicks, brandImpressions] = [total(a, (r) => r.clicks), total(b, (r) => r.clicks), total(o, (r) => r.clicks), total(b, (r) => r.impressions)];
      return {
        week,
        weekdays: a.length,
        clicks_per_weekday: per(clicks),
        brand_clicks_per_weekday: per(brandClicks),
        brand_impressions_per_weekday: per(brandImpressions),
        brand_ctr_pct: share(brandClicks, brandImpressions),
        brand_position: brandImpressions ? round(total(b, (r) => r.position * r.impressions) / brandImpressions, 2) : null,
        other_clicks_per_weekday: per(otherClicks),
        hidden_clicks_per_weekday: per(Math.max(0, clicks - brandClicks - otherClicks)),
      };
    });
}

interface CityRow {
  city: string;
  operatingSystem: string;
  eventName: string;
  totalUsers: number;
  eventCount: number;
}

/**
 * New-user funnel by city x OS: first visit, app_ready, first combine. A cell is "blocked" (a
 * filtered school district: the page loads, the game cannot be played) with >= minFirstVisits
 * first visits and under maxCombineShare of them reaching first_combine. "(not set)" cities are
 * never flagged. Funnels with and without the blocked cells.
 */
export function cityFunnelSummary(rows: readonly CityRow[], { minFirstVisits = 5, maxCombineShare = 0.3 } = {}) {
  const cells = new Map<string, { city: string; os: string; fv: number; ready: number; combined: number; readyEvents: number; lfEvents: number }>();
  for (const r of rows) {
    const k = `${r.city}|${r.operatingSystem}`;
    const c = cells.get(k) ?? { city: r.city, os: r.operatingSystem, fv: 0, ready: 0, combined: 0, readyEvents: 0, lfEvents: 0 };
    if (r.eventName === "first_visit") c.fv += r.totalUsers;
    if (r.eventName === "app_ready") {
      c.ready += r.totalUsers;
      c.readyEvents += r.eventCount;
    }
    if (r.eventName === "first_combine") c.combined += r.totalUsers;
    if (r.eventName === "load_failed") c.lfEvents += r.eventCount;
    cells.set(k, c);
  }
  const all = [...cells.values()];
  const isBlocked = (c: (typeof all)[number]) => c.city !== "(not set)" && c.fv >= minFirstVisits && c.combined / c.fv < maxCombineShare;
  const blocked = all.filter(isBlocked);
  const funnel = (cs: typeof all) => {
    const fv = cs.reduce((s, c) => s + c.fv, 0);
    const ready = cs.reduce((s, c) => s + c.ready, 0);
    const combined = cs.reduce((s, c) => s + c.combined, 0);
    const readyEvents = cs.reduce((s, c) => s + c.readyEvents, 0);
    const lf = cs.reduce((s, c) => s + c.lfEvents, 0);
    return {
      first_visit_users: fv,
      app_ready_users: ready,
      ready_pct: share(ready, fv),
      first_combine_users: combined,
      combine_pct: share(combined, fv),
      load_failed_events: lf,
      load_failed_pct_of_boots: share(lf, readyEvents + lf, 2),
    };
  };
  const oses = [...new Set(all.map((c) => c.os))];
  return {
    rule: `blocked cell: city x OS with >= ${minFirstVisits} new-user first visits and < ${maxCombineShare * 100}% of them reaching first_combine ("(not set)" never)`,
    blocked_cells: blocked
      .sort((a, b) => b.fv - a.fv)
      .map((c) => ({ city: c.city, operatingSystem: c.os, first_visit_users: c.fv, app_ready_users: c.ready, first_combine_users: c.combined, combine_pct: share(c.combined, c.fv) })),
    blocked_share_of_first_visits_pct: share(
      blocked.reduce((s, c) => s + c.fv, 0),
      all.reduce((s, c) => s + c.fv, 0),
    ),
    funnel_all: funnel(all),
    funnel_without_blocked: funnel(all.filter((c) => !isBlocked(c))),
    by_os: oses
      .map((os) => ({ operatingSystem: os, all: funnel(all.filter((c) => c.os === os)), without_blocked: funnel(all.filter((c) => c.os === os && !isBlocked(c))) }))
      .sort((a, b) => b.all.first_visit_users - a.all.first_visit_users),
  };
}

/** Bing's "/Date(1794177778000)/" (optionally with an offset) → YYYY-MM-DD; other values pass through. */
export const bingDay = (v: unknown): unknown => (typeof v === "string" && /^\/Date\((-?\d+)/.test(v) ? new Date(Number(/-?\d+/.exec(v)![0])).toISOString().slice(0, 10) : v);

// ------------------------------------------------------------------ API access

/** Sitemap URLs: the repo's public/sitemap.xml (what the next deploy serves), else the build. */
function sitemapUrls(): { source: string; urls: string[] } {
  for (const rel of ["public/sitemap.xml", "dist/sitemap.xml"]) {
    const f = path.join(REPO_ROOT, rel);
    if (fs.existsSync(f)) return { source: rel, urls: parseSitemapLocs(fs.readFileSync(f, "utf8")) };
  }
  return { source: "(none)", urls: [] };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: "string" }, since: { type: "string" } } });
  // GA "v2" slices start the first full v2 day (v2 went live the evening of 2026-11-06 PT).
  const since = values.since ?? "2026-11-07";
  const out = path.resolve(REPO_ROOT, values.out ?? path.join(".analytics", isoDay(0)));
  fs.mkdirSync(out, { recursive: true });
  const save = (name: string, data: unknown) => {
    fs.writeFileSync(path.join(out, name), JSON.stringify(data, null, 1));
    const d = data as { rows?: unknown[]; error?: string };
    console.log(`${name}: ${Array.isArray(data) ? data.length : d.error ? `ERROR ${d.error}` : (d.rows?.length ?? "-")}`);
  };
  const post = await googleClient();

  // ------------------------------------------------------------------ GA4
  const property = need("GA4_PROPERTY_ID");
  type GaResult = { dims: string[]; mets: string[]; rows: GaRow[] } | { error: string };
  const gaReport = async (body: Record<string, unknown>): Promise<GaResult> => {
    const r = await post(`https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`, { limit: 10000, ...body });
    return r.error ? { error: r.error } : gaRows(r as GaReport);
  };
  const ga = async (name: string, body: Record<string, unknown>) => save(name, await gaReport(body));
  const d = (names: string[]) => names.map((name) => ({ name }));
  // Complete days only: GA's last ~48 h are still processing (see the header).
  const R90 = [{ startDate: "90daysAgo", endDate: "2daysAgo" }];
  const V2 = [{ startDate: since, endDate: "2daysAgo" }];
  const only = (events: string[]) => ({ filter: { fieldName: "eventName", inListFilter: { values: events } } });
  const FUNNEL = ["first_visit", "session_start", "app_ready", "onboarding", "first_tile", "first_combine", "discovery", "combine_failed", "challenge_complete", "share", "load_failed"];

  await ga("ga_events_by_date_90d.json", { dateRanges: R90, dimensions: d(["date", "eventName"]), metrics: d(["eventCount", "totalUsers"]) });
  await ga("ga_daily_traffic_90d.json", { dateRanges: R90, dimensions: d(["date"]), metrics: d(["activeUsers", "newUsers", "sessions", "engagedSessions", "userEngagementDuration", "screenPageViews"]) });
  await ga("ga_channels_v2.json", { dateRanges: V2, dimensions: d(["sessionDefaultChannelGroup", "sessionSourceMedium"]), metrics: d(["sessions", "totalUsers", "newUsers", "engagedSessions", "engagementRate", "keyEvents"]) });
  // Funnel events by OS (school Chromebooks).
  await ga("ga_funnel_by_os_v2.json", { dateRanges: V2, dimensions: d(["operatingSystem", "eventName"]), metrics: d(["eventCount", "totalUsers"]), dimensionFilter: only(FUNNEL) });
  // Failed combines by error code and, for rate limits, the rule that refused ("platform" = Netlify's).
  await ga("ga_combine_failed.json", { dateRanges: V2, dimensions: d(["customEvent:code", "customEvent:limit"]), metrics: d(["eventCount", "totalUsers"]), dimensionFilter: only(["combine_failed"]) });
  // New users by city x OS: a filtered school district loads the page but can never play.
  const city = await gaReport({
    dateRanges: V2,
    limit: 100000,
    dimensions: d(["city", "operatingSystem", "eventName"]),
    metrics: d(["totalUsers", "eventCount"]),
    dimensionFilter: { andGroup: { expressions: [only(["first_visit", "app_ready", "first_combine", "load_failed"]), { filter: { fieldName: "newVsReturning", stringFilter: { value: "new" } } }] } },
  });
  save("ga_city_funnel_v2.json", "error" in city ? city : cityFunnelSummary(city.rows as unknown as CityRow[]));

  // ------------------------------------------------------------------ Search Console
  const siteUrl = need("GSC_SITE_URL");
  const site = encodeURIComponent(siteUrl);
  type GscResponse = { rows?: { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[]; error?: string };
  /** One page (up to 5,000 rows) of a Search Analytics query. */
  const gscRows = async (body: Record<string, unknown>, dims: string[]): Promise<{ rows: Record<string, string | number>[] } | { error: string }> => {
    const r = (await post(`https://www.googleapis.com/webmasters/v3/sites/${site}/searchAnalytics/query`, { dataState: "all", rowLimit: 5000, dimensions: dims, ...body })) as GscResponse;
    if (r.error) return { error: r.error };
    return { rows: (r.rows ?? []).map((x) => ({ ...Object.fromEntries(dims.map((k, i) => [k, x.keys[i]!])), clicks: x.clicks, impressions: x.impressions, ctr: +x.ctr.toFixed(4), position: +x.position.toFixed(2) })) };
  };
  const gsc = async (name: string, dims: string[], start: string, end: string) => {
    const r = await gscRows({ startDate: start, endDate: end }, dims);
    save(name, "error" in r ? r : { range: [start, end], dims, rows: r.rows });
  };
  await gsc("gsc_queries_28d.json", ["query"], isoDay(-29), isoDay(-1));
  await gsc("gsc_pages_28d.json", ["page"], isoDay(-29), isoDay(-1));
  await gsc("gsc_daily_16mo.json", ["date"], isoDay(-480), isoDay(-1));

  // Brand and other queries by week, final data only so weeks compare.
  const daily = (operator?: "includingRegex" | "excludingRegex") =>
    gscRows(
      {
        startDate: isoDay(-480),
        endDate: isoDay(-1),
        dataState: "final",
        ...(operator ? { dimensionFilterGroups: [{ filters: [{ dimension: "query", operator, expression: BRAND_QUERY }] }] } : {}),
      },
      ["date"],
    );
  const [all, brand, other] = [await daily(), await daily("includingRegex"), await daily("excludingRegex")];
  if ("error" in all || "error" in brand || "error" in other) save("gsc_brand_weekly.json", { error: [all, brand, other].map((x) => ("error" in x ? x.error : "")).join(" ").trim() });
  else save("gsc_brand_weekly.json", { brand_query: BRAND_QUERY, rows: brandWeekly(all.rows as unknown as GscDay[], brand.rows as unknown as GscDay[], other.rows as unknown as GscDay[]) });

  // Index coverage: URL Inspection of every sitemap URL (webmasters.readonly suffices; 2,000/day quota).
  const sitemap = sitemapUrls();
  const inspected: Out[] = [];
  for (const url of sitemap.urls) {
    const r = (await post("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", { inspectionUrl: url, siteUrl })) as {
      error?: string;
      inspectionResult?: { indexStatusResult?: Record<string, unknown> };
    };
    const x = r.inspectionResult?.indexStatusResult ?? {};
    const pick = (k: string) => (typeof x[k] === "string" ? (x[k] as string) : null);
    inspected.push({
      url,
      error: r.error ?? null,
      verdict: pick("verdict"),
      coverageState: pick("coverageState"),
      indexingState: pick("indexingState"),
      robotsTxtState: pick("robotsTxtState"),
      pageFetchState: pick("pageFetchState"),
      lastCrawlTime: pick("lastCrawlTime"),
      crawledAs: pick("crawledAs"),
      googleCanonical: pick("googleCanonical"),
      userCanonical: pick("userCanonical"),
    });
  }
  save("gsc_index.json", { sitemap: sitemap.source, indexed: inspected.filter((u) => u.verdict === "PASS").length, total: inspected.length, rows: inspected });

  // ------------------------------------------------------------------ Bing
  // Daily clicks and impressions.
  const qs = Object.entries({ siteUrl: need("BING_SITE_URL"), apikey: need("BING_WEBMASTER_API_KEY") })
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");
  const res = await fetch(`https://ssl.bing.com/webmaster/api.svc/json/GetRankAndTrafficStats?${qs}`);
  const text = await res.text();
  if (!res.ok) save("bing_rank_traffic.json", { error: `HTTP ${res.status} ${text.slice(0, 200)}` });
  else {
    const rows = ((JSON.parse(text) as { d?: Record<string, unknown>[] }).d ?? []).map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "__type").map(([k, v]) => [k, bingDay(v)])));
    save("bing_rank_traffic.json", rows);
  }
  console.log(`\nwrote ${out}`);
}

if (isMain(import.meta.url)) runMain(main);
