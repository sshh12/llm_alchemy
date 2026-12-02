import { describe, expect, it } from "vitest";
import { bingDay, BRAND_QUERY, brandWeekly, cityFunnelSummary, parseSitemapLocs } from "./pull.ts";

describe("parseSitemapLocs", () => {
  it("reads every <loc>", () => {
    const xml = `<?xml version="1.0"?><urlset><url><loc>https://a.example/</loc><lastmod>2026-11-07</lastmod></url>
      <url>
        <loc> https://a.example/daily?x=1&amp;y=2 </loc>
      </url></urlset>`;
    expect(parseSitemapLocs(xml)).toEqual(["https://a.example/", "https://a.example/daily?x=1&y=2"]);
  });
});

describe("BRAND_QUERY", () => {
  it("matches the game's name and its misspellings only", () => {
    const brand = new RegExp(BRAND_QUERY);
    for (const q of ["infinite alchemy", "infinte alchemy game", "alchemy infinite", "infinite alchemist", "infinite alchemy unblocked", "infinitealchemy"]) expect(brand.test(q), q).toBe(true);
    for (const q of ["little alchemy", "alchemy game", "infinite craft", "game where you combine elements"]) expect(brand.test(q), q).toBe(false);
  });
});

describe("brandWeekly", () => {
  it("rolls weekdays up by week and reports what the named queries leave out", () => {
    const day = (date: string, clicks: number, impressions: number, position = 0) => ({ date, clicks, impressions, position });
    const all = [day("2026-11-16", 40, 300), day("2026-11-17", 60, 500), day("2026-11-21", 99, 999), day("2026-11-23", 10, 100)]; // 11-21 is a Saturday
    const brand = [day("2026-11-16", 20, 30, 1), day("2026-11-17", 30, 70, 2), day("2026-11-21", 50, 60, 1)];
    const other = [day("2026-11-16", 10, 200, 8), day("2026-11-17", 10, 300, 9)];
    expect(brandWeekly(all, brand, other)).toEqual([
      {
        week: "2026-11-16",
        weekdays: 2,
        clicks_per_weekday: 50,
        brand_clicks_per_weekday: 25,
        brand_impressions_per_weekday: 50,
        brand_ctr_pct: 50,
        brand_position: 1.7, // weighted by impressions: (30 x 1 + 70 x 2) / 100
        other_clicks_per_weekday: 10,
        hidden_clicks_per_weekday: 15,
      },
      {
        week: "2026-11-23",
        weekdays: 1,
        clicks_per_weekday: 10,
        brand_clicks_per_weekday: 0,
        brand_impressions_per_weekday: 0,
        brand_ctr_pct: null,
        brand_position: null,
        other_clicks_per_weekday: 0,
        hidden_clicks_per_weekday: 10,
      },
    ]);
  });
});

describe("cityFunnelSummary", () => {
  const ev = (city: string, os: string, eventName: string, totalUsers: number, eventCount = totalUsers) => ({ city, operatingSystem: os, eventName, totalUsers, eventCount });

  it("flags cells that load the game but never combine, and reports funnels both ways", () => {
    const rows = [
      ev("Filterville", "Chrome OS", "first_visit", 20),
      ev("Filterville", "Chrome OS", "app_ready", 12), // the tab is killed after the game loads
      ev("Filterville", "Chrome OS", "first_combine", 2),
      ev("Filterville", "Chrome OS", "load_failed", 1, 9),
      ev("Tiny", "Chrome OS", "first_visit", 4), // under 5 first visits: never flagged
      ev("(not set)", "Chrome OS", "first_visit", 50), // unknown city: never flagged
      ev("(not set)", "Chrome OS", "app_ready", 5),
      ev("Open", "Windows", "first_visit", 10),
      ev("Open", "Windows", "app_ready", 9, 30),
      ev("Open", "Windows", "first_combine", 7),
      ev("Open", "Windows", "load_failed", 1, 1),
    ];
    const s = cityFunnelSummary(rows);
    expect(s.blocked_cells).toEqual([{ city: "Filterville", operatingSystem: "Chrome OS", first_visit_users: 20, app_ready_users: 12, first_combine_users: 2, combine_pct: 10 }]);
    expect(s.blocked_share_of_first_visits_pct).toBe(23.8);
    expect(s.funnel_all).toEqual({
      first_visit_users: 84,
      app_ready_users: 26,
      ready_pct: 31,
      first_combine_users: 9,
      combine_pct: 10.7,
      load_failed_events: 10,
      load_failed_pct_of_boots: 17.54, // 10 / (47 + 10)
    });
    expect(s.funnel_without_blocked).toMatchObject({ first_visit_users: 64, app_ready_users: 14, first_combine_users: 7, load_failed_events: 1 });
    expect(s.by_os.map((o) => [o.operatingSystem, o.all.first_visit_users, o.without_blocked.first_visit_users])).toEqual([
      ["Chrome OS", 74, 54],
      ["Windows", 10, 10],
    ]);
  });
});

describe("bingDay", () => {
  it("converts WCF dates and passes other values through", () => {
    expect(bingDay("/Date(1794177778000)/")).toBe("2026-11-08");
    expect(bingDay("/Date(1794177778000-0800)/")).toBe("2026-11-08");
    expect(bingDay(42)).toBe(42);
    expect(bingDay("https://a.example/")).toBe("https://a.example/");
  });
});
