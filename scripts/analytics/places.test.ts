import { describe, expect, it } from "vitest";
import {
  buildPlaces,
  type PlaceEdge,
  type PlaceNet,
  Places,
  placesLines,
  placesOf,
  placesReport,
  type PlacesRaw,
  type PlacesSummary,
  readPlaces,
  referralOf,
} from "./places.ts";

// 2027-01-04 is a Monday. The week through Fri 01-15 is 01-09 to 01-15.
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const isSchoolDay = (day: string) => weekday(day) >= 1 && weekday(day) <= 5;
const SCHOOL_DAYS = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-11", "2027-01-12", "2027-01-13", "2027-01-14", "2027-01-15"];
const THROUGH = "2027-01-15";
const H = 60;

const net = (day: string, n: string, mixing: number, last: number | null = 20 * H): PlaceNet => ({ day, net: n, mixing, last });
const edge = (day: string, a: string, b: string): PlaceEdge => ({ day, a, b });

function raw(over: Partial<PlacesRaw> = {}): PlacesRaw {
  return { through: THROUGH, off: false, captured: SCHOOL_DAYS, edges: [], nets: [], totals: SCHOOL_DAYS.map((day) => ({ day, players: 500 })), records: [], ...over };
}

/** A district of three networks joined every school day, with `players` split over them. */
function district(days: readonly string[], players: (day: string) => number, last: (day: string) => number = () => 21 * H) {
  return {
    edges: days.flatMap((d) => [edge(d, "d1", "d2"), edge(d, "d2", "d3")]),
    nets: days.flatMap((d) => {
      const p = players(d);
      return p === 0 ? [] : [net(d, "d1", Math.ceil(p / 2), last(d)), net(d, "d2", Math.floor(p / 2), last(d) - H)];
    }),
  };
}

describe("referralOf", () => {
  it("sorts first-touch hosts into classroom platforms, search, other links and direct", () => {
    for (const host of ["classroom.google.com", "app.schoology.com", "lcps.instructure.com", "learn.lcps.org", "myapps.classlink.com", "clever.com", "www.fcps.k12.va.us"])
      expect(referralOf(host)).toBe("classroom");
    for (const host of ["www.google.com", "www.google.co.uk", "www.bing.com", "search.brave.com", "duckduckgo.com"]) expect(referralOf(host)).toBe("search");
    for (const host of ["padlet.com", "sites.google.com", "docs.google.com", "github.com", "www.reddit.com"]) expect(referralOf(host)).toBe("link");
    expect(referralOf(null)).toBe("direct");
    expect(referralOf("")).toBe("direct");
  });
});

describe("Places (union-find)", () => {
  it("joins networks through chains of pairs and keeps a network with no pair as its own place", () => {
    const p = new Places();
    p.join("a", "b");
    p.join("c", "d");
    p.join("b", "c");
    p.add("e");
    p.join("e", "e");
    const groups = [...p.groups().values()].map((g) => g.sort().join(""));
    expect(groups.sort()).toEqual(["abcd", "e"]);
    expect(p.find("d")).toBe(p.find("a"));
  });

  it("builds the week's places from the week's pairs and rows only", () => {
    const p = placesOf({
      through: THROUGH,
      edges: [edge("2027-01-14", "a", "b"), edge("2027-01-08", "b", "c")], // 01-08 is before the week
      nets: [net("2027-01-12", "c", 4), net("2027-01-07", "z", 9)],
    });
    expect(p.has("z")).toBe(false);
    expect(p.find("a")).toBe(p.find("b"));
    expect(p.find("c")).not.toBe(p.find("a"));
  });
});

describe("buildPlaces", () => {
  it("counts places of 5+ on a day of the week, the largest with its share, and new ones", () => {
    const d = district(SCHOOL_DAYS, (day) => (day === "2027-01-13" ? 90 : 80));
    const s = buildPlaces(
      raw({
        edges: [...d.edges, edge("2027-01-12", "s1", "s2")],
        nets: [
          ...d.nets,
          net("2027-01-12", "s1", 3),
          net("2027-01-12", "s2", 3), // 6 together: a place of 5+, new this week
          net("2027-01-12", "lone", 4), // under 5
          net("2027-01-07", "old", 30), // only before the week: not a place of the week
        ],
        totals: SCHOOL_DAYS.map((day) => ({ day, players: day === "2027-01-13" ? 450 : 500 })),
      }),
      isSchoolDay,
    );
    expect(s.places).toBe(2);
    expect(s.new_places).toBe(1);
    expect(s.largest).toEqual({ players: 90, day: "2027-01-13", day_players: 450, share: 0.2, merged: false });
    expect(s.school_days).toBe(5);
    expect(s.captured_school_days).toBe(5);
  });

  it("does not know new places while the ledger holds no day before the week", () => {
    const d = district(SCHOOL_DAYS.slice(5), () => 20);
    const s = buildPlaces(raw({ ...d, captured: SCHOOL_DAYS.slice(6) }), isSchoolDay);
    expect(s.new_places).toBeNull();
    expect(s.captured_school_days).toBe(4);
  });

  it("marks a place above 250 players or 40% of a day as merged", () => {
    const big = district(SCHOOL_DAYS, () => 260);
    expect(buildPlaces(raw({ ...big, totals: SCHOOL_DAYS.map((day) => ({ day, players: 2000 })) }), isSchoolDay).largest?.merged).toBe(true);
    const share = district(SCHOOL_DAYS, () => 100);
    expect(buildPlaces(raw({ ...share, totals: SCHOOL_DAYS.map((day) => ({ day, players: 240 })) }), isSchoolDay).largest?.merged).toBe(true);
    expect(buildPlaces(raw({ ...share, totals: SCHOOL_DAYS.map((day) => ({ day, players: 260 })) }), isSchoolDay).largest?.merged).toBe(false);
  });

  it("names as the district the place holding the most records from a classroom platform", () => {
    const d = district(SCHOOL_DAYS, () => 80);
    const s = buildPlaces(
      raw({
        edges: [...d.edges, edge("2027-01-14", "x1", "x2")],
        nets: [...d.nets, net("2027-01-14", "x1", 60), net("2027-01-14", "x2", 50)],
        records: [
          { net: "d1", referral: "classroom", n: 30 },
          { net: "d3", referral: "classroom", n: 7 },
          { net: "d2", referral: "search", n: 43 },
          { net: "d1", referral: "link", n: 2 },
          { net: "d3", referral: "direct", n: 9 },
          { net: "x1", referral: "classroom", n: 5 },
          { net: "x2", referral: "search", n: 90 },
          { net: "gone", referral: "classroom", n: 99 }, // not a network of the week's places
        ],
      }),
      isSchoolDay,
    );
    expect(s.largest?.players).toBe(110); // the other place is larger
    expect(s.district).toEqual({ players: 80, day: "2027-01-11", classroom: 37, link: 2, search: 43, direct: 9 });
    expect(buildPlaces(raw(d), isSchoolDay).district).toBeNull();
  });

  describe("silent or stopped early", () => {
    const lastWeek = SCHOOL_DAYS.slice(0, 5);

    it("flags a place of 10+ with 0 on the latest school day, and one stopped 3 hours early", () => {
      const silent = district(SCHOOL_DAYS, (day) => (day === THROUGH ? 0 : 52));
      const early = {
        edges: SCHOOL_DAYS.map((d) => edge(d, "e1", "e2")),
        nets: SCHOOL_DAYS.flatMap((d) => [net(d, "e1", d === THROUGH ? 25 : 29, d === THROUGH ? 18 * H + 18 : 23 * H + 10), net(d, "e2", 4, d === THROUGH ? 18 * H : 22 * H)]),
      };
      const fine = { edges: [], nets: SCHOOL_DAYS.map((d) => net(d, "f", 40, d === THROUGH ? 21 * H : 22 * H)) }; // 1 hour early: fine
      const small = { edges: [], nets: SCHOOL_DAYS.map((d) => net(d, "s", d === THROUGH ? 0 : 8)) }; // median under 10
      const s = buildPlaces(
        raw({
          edges: [...silent.edges, ...early.edges],
          nets: [...silent.nets, ...early.nets, ...fine.nets, ...small.nets],
          records: [{ net: "d1", referral: "classroom", n: 3 }],
        }),
        isSchoolDay,
      );
      expect(s.silent).toEqual({
        day: THROUGH,
        flags: [
          { kind: "silent", usual: 52, today: 0, district: true },
          { kind: "early", usual: 33, today: 29, last: 18 * H + 18, usual_last: 23 * H + 10, district: false },
        ],
      });
      // The silent place is still a place of the week (it played on the other days).
      expect(s.places).toBe(4);
    });

    it("is not judged when the whole day fell below half its 5-day median", () => {
      const silent = district(SCHOOL_DAYS, (day) => (day === THROUGH ? 0 : 52));
      const totals = SCHOOL_DAYS.map((day) => ({ day, players: day === THROUGH ? 240 : 500 }));
      const s = buildPlaces(raw({ ...silent, totals }), isSchoolDay);
      expect(s.silent).toEqual({ day: THROUGH, not_judged: "the whole day had 240 combining players, below half their median of 500" });
      expect(buildPlaces(raw({ ...silent, totals: totals.map((t) => (t.day === THROUGH ? { ...t, players: 250 } : t)) }), isSchoolDay).silent).toHaveProperty("flags");
    });

    it("is not judged before the ledger holds 5 school days before the day", () => {
      const d = district(SCHOOL_DAYS.slice(6), () => 20);
      expect(buildPlaces(raw({ ...d, captured: SCHOOL_DAYS.slice(6) }), isSchoolDay).silent).toEqual({ day: THROUGH, not_judged: "the ledger holds 3 school days before it, 5 needed" });
    });

    it("judges the latest school day the ledger holds, never a weekend or a closed day", () => {
      const d = district(lastWeek, () => 20);
      const s = buildPlaces(raw({ ...d, through: "2027-01-10", captured: [...lastWeek, "2027-01-09"] }), (day) => isSchoolDay(day) && day !== "2027-01-08");
      expect(s.silent).toEqual({ day: "2027-01-07", not_judged: "the ledger holds 3 school days before it, 5 needed" });
      expect(buildPlaces(raw({ ...d, captured: [] }), isSchoolDay).silent).toBeNull();
    });
  });
});

describe("placesLines", () => {
  const summary: PlacesSummary = {
    from: "2027-01-09",
    through: THROUGH,
    off: false,
    school_days: 5,
    captured_school_days: 5,
    places: 14,
    new_places: 4,
    largest: { players: 93, day: "2027-01-13", day_players: 566, share: 93 / 566, merged: false },
    district: { players: 93, day: "2027-01-13", classroom: 37, link: 2, search: 43, direct: 11 },
    silent: { day: THROUGH, flags: [] },
  };

  it("prints the four lines", () => {
    expect(placesLines(summary)).toEqual([
      "Places, 01-09 to 01-15: 14 with 5+ combining players on a day, 4 new this week; the ledger was written for 5 of 5 school days.",
      "Largest place: 93 combining players on Wed 01-13, 16% of that day's 566.",
      "District row (the place with the most records from a classroom platform): 93 combining players on Wed 01-13; of its records who combined this week, 37 came from a classroom platform, 2 by other links, 43 by search and 11 direct.",
      "Silent or stopped early on Fri 01-15: none.",
    ]);
  });

  it("marks a merge, a silent place and a place stopped early, and says when the ledger is off", () => {
    const lines = placesLines({
      ...summary,
      off: true,
      new_places: null,
      largest: { ...summary.largest!, players: 300, merged: true },
      district: null,
      silent: {
        day: THROUGH,
        flags: [
          { kind: "silent", usual: 52, today: 0, district: true },
          { kind: "early", usual: 33, today: 29, last: 18 * H + 18, usual_last: 23 * H + 10, district: false },
        ],
      },
    });
    expect(lines[0]).toBe(
      "Places, 01-09 to 01-15: 14 with 5+ combining players on a day, new ones not known yet (the ledger holds no earlier day); the ledger was written for 5 of 5 school days. The ledger is switched off (meta places:off): no day is being written.",
    );
    expect(lines[1]).toContain("! Above 250 players or 40% of a day: networks have merged, so the ledger needs a redesign.");
    expect(lines[2]).toBe("District row: no place holds a record from a classroom platform this week.");
    expect(lines[3]).toBe(
      "Silent or stopped early on Fri 01-15: the district place, usually 52, had 0; a place usually 33, had 29 and stopped at 18:18 UTC against a usual 23:10 !.",
    );
  });

  it("says why a day is not judged, and when nothing could be read", () => {
    expect(placesLines({ ...summary, largest: null, silent: { day: THROUGH, not_judged: "the ledger holds 2 school days before it, 5 needed" } }).slice(1)).toEqual([
      "Largest place: none yet.",
      expect.stringContaining("District row"),
      "Silent or stopped early on Fri 01-15: not judged, the ledger holds 2 school days before it, 5 needed.",
    ]);
    expect(placesLines({ ...summary, silent: null })[3]).toBe("Silent or stopped early: no school day in the ledger this week.");
    expect(placesLines({ error: 'relation "alchemy.place_edges" does not exist' })).toEqual(['Places: not yet readable (relation "alchemy.place_edges" does not exist).']);
  });
});

describe("readPlaces", () => {
  /** A database that answers each statement by what it reads. */
  function fakeDb(fail = false) {
    const calls: { sql: string; params: unknown[] }[] = [];
    const db = {
      calls,
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (fail) throw new Error('relation "alchemy.place_edges"\n does not exist');
        if (sql.includes(".meta")) return { rows: [{ key: "places:captured:2027-01-14" }, { key: "places:captured:2027-01-15" }] };
        if (sql.includes(".place_edges")) return { rows: [{ day: "2027-01-15", a: "n1", b: "n2" }] };
        if (sql.includes(".place_nets")) return { rows: [{ day: "2027-01-15", net: "n1", mixing: 4, last: 1200 }, { day: "2027-01-15", net: "n2", mixing: "3", last: null }, { day: "2027-01-15", net: "n9", mixing: 2, last: 1100 }] };
        if (sql.includes("acq_referrer")) return { rows: [{ net: "n1", referrer: "classroom.google.com", n: 3 }, { net: "n2", referrer: null, n: "2" }] };
        return { rows: [{ day: "2027-01-15", players: "500" }] };
      },
    };
    return db;
  }

  it("reads the ledger, then the records of the week's places of 5+ only", async () => {
    const db = fakeDb();
    const r = await readPlaces(db as never, "alchemy", ["pub1"], THROUGH);
    if ("error" in r) throw new Error(r.error);
    expect(r.captured).toEqual(["2027-01-14", "2027-01-15"]);
    expect(r.off).toBe(false);
    expect(r.nets[1]).toEqual({ day: "2027-01-15", net: "n2", mixing: 3, last: null });
    expect(r.totals).toEqual([{ day: "2027-01-15", players: 500 }]);
    expect(r.records).toEqual([
      { net: "n1", referral: "classroom", n: 3 },
      { net: "n2", referral: "direct", n: 2 },
    ]);
    const records = db.calls.find((c) => c.sql.includes("acq_referrer"))!;
    expect((records.params[1] as string[]).sort()).toEqual(["n1", "n2"]); // n9 alone is a place of 2
    expect(records.params[0]).toEqual(["pub1"]);
    expect(db.calls[0]!.sql).toContain("key >= 'places:captured:' AND key < 'places:captured;'");
  });

  it("never outputs a network hash", async () => {
    const s = await placesReport(fakeDb() as never, "alchemy", [], THROUGH, isSchoolDay);
    const text = JSON.stringify(s) + placesLines(s).join("\n");
    expect(text).not.toMatch(/\bn[129]\b/);
  });

  it("answers the error, on one line, when a statement fails", async () => {
    expect(await readPlaces(fakeDb(true) as never, "alchemy", [], THROUGH)).toEqual({ error: 'relation "alchemy.place_edges" does not exist' });
  });
});
