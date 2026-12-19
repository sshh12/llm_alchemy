// Places on the check-in: four lines from the place ledger (server/game/places.ts, migration
// 0016). The networks of the last 7 days are joined into places through place_edges (a player
// created on one network who played on another, on a school device in school hours), with a
// union-find; a network with no pair is a place of its own. A place's combining players on a
// day are the sum of its networks' place_nets.mixing that day (a player's day has one network,
// so nobody counts twice).
//
//   Places        places with 5 or more combining players on a day of the week, and how many
//                 of them are new: none of their networks had a combining player on a day the
//                 ledger holds before the week (unknown while it holds no such day). With how
//                 many of the week's school days the ledger was written for.
//   Largest       the place with the most combining players on one day, and its share of all
//                 combining players that day. "!" above 250 players or 40% of a day: that is
//                 networks merged into one place, not a school, and means redesign the ledger.
//   District      the place that holds the most records from a classroom platform (CLASSROOM
//                 below): its combining players on its busiest day, and of the records created
//                 on its networks who combined in the week, how many came from a classroom
//                 platform, from other links, from search and direct. Records, not children.
//   Silent        on the latest school day the ledger holds: places whose median of the 5
//                 school days before it was 10 or more combining players and that had 0
//                 ("silent"), or 5 or more whose last event came 3 hours or more before their
//                 usual one ("stopped early"). Not judged when the whole day's combining players
//                 fell below half their median of those 5 days (a holiday, a snow day, an
//                 outage), nor before the ledger holds 5 school days before it.
//
// Read-only and aggregates only: the network hashes stay inside this module and its SQL, and
// nothing it returns or prints holds one. Kept apart from checkin.ts, which calls readPlaces
// and placesLines.
import type pg from "pg";
import { PLACE_KEEP_DAYS, PLACES_OFF_KEY } from "../../server/game/places.ts";

/** Places of this many combining players on a day are counted. */
export const PLACE_MIN = 5;
/** Kill lines: one place above either means networks merged (premise test of I-28, 2026-12-18). */
export const MERGE_PLAYERS = 250;
export const MERGE_SHARE = 0.4;
/** The silent line judges places whose median school day was at least this. */
export const SILENT_MIN_MEDIAN = 10;
/** School days before the judged one whose median is the usual. */
export const SILENT_BASE_DAYS = 5;
/** "Stopped early": a last event at least this many hours before the usual, with at least PLACE_MIN players. */
export const EARLY_HOURS = 3;
/** The day is not judged when its combining players fell below this share of their median. */
export const WHOLE_DAY_FLOOR = 0.5;

/**
 * Referrer hosts of a classroom platform: learning management systems and the portals districts
 * sign students in through, and a district's own learning site (learn.lcps.org was the largest
 * referrer after Google in 2026-11). Everything else with a referrer that is not a search
 * engine is "other links" (padlet.com, sites.google.com, a teacher's page).
 */
const CLASSROOM =
  /(?:^|\.)(?:classroom\.google\.com|schoology\.com|instructure\.com|clever\.com|classlink\.com|seesaw\.me|brightspace\.com|d2l\.com|itslearning\.com|blackboard\.com|canvaslms\.com|moodlecloud\.com)$|^(?:learn|lms|canvas|schoology|moodle|classroom|elearning)\.|\.k12\.[a-z]{2}\.us$|(?:^|\.)teams\.(?:microsoft\.com|live\.com)$|^teams\.public\.onecdn\.static\.microsoft$/i;
/** Search engines, as the client's classifyEntry has them (src/app/state/game.ts). */
const SEARCH =
  /^(?:www\.)?google\.[a-z.]{2,7}$|^com\.google\.android\.googlequicksearchbox$|(?:^|\.)bing\.com$|(?:^|\.)duckduckgo\.com$|(?:^|\.)search\.yahoo\.[a-z.]{2,7}$|^(?:www\.)?ecosia\.org$|(?:^|\.)yandex\.[a-z.]{2,7}$|^(?:www\.|m\.)?baidu\.com$|^search\.brave\.com$|^(?:www\.)?startpage\.com$|^(?:www\.)?qwant\.com$|^(?:search\.|m\.search\.)?naver\.com$|^(?:www\.)?kagi\.com$/i;

export type Referral = "classroom" | "link" | "search" | "direct";

/** A record's first-touch referrer host (players.acq_referrer), as a kind of arrival. */
export function referralOf(host: string | null): Referral {
  if (!host) return "direct";
  if (SEARCH.test(host)) return "search";
  return CLASSROOM.test(host) ? "classroom" : "link";
}

// ------------------------------------------------------------------ what is read

export interface PlaceEdge {
  day: string;
  a: string;
  b: string;
}

export interface PlaceNet {
  day: string;
  net: string;
  mixing: number;
  /** Minutes after 00:00 UTC of `day` of the latest event among its combining players. */
  last: number | null;
}

export interface PlacesRaw {
  /** The last local day that is over everywhere: the week is the 7 days through it. */
  through: string;
  off: boolean;
  /** Days the ledger was written for (their meta rows). */
  captured: string[];
  /** The week's pairs. */
  edges: PlaceEdge[];
  /** Every row the ledger keeps through `through`. */
  nets: PlaceNet[];
  /** All real combining players by day, over the same days. */
  totals: { day: string; players: number }[];
  /** Real records who combined in the week, by the network they were created on and referral. */
  records: { net: string; referral: Referral; n: number }[];
}

export type PlacesUnread = { error: string };

const weekFrom = (through: string): string => addDays(through, -6);
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ------------------------------------------------------------------ places

/** Networks joined through shared players: a union-find with path halving. */
export class Places {
  private parent = new Map<string, string>();

  add(net: string): void {
    if (!this.parent.has(net)) this.parent.set(net, net);
  }

  has(net: string): boolean {
    return this.parent.has(net);
  }

  find(net: string): string {
    this.add(net);
    let x = net;
    for (let p = this.parent.get(x)!; p !== x; p = this.parent.get(x)!) {
      const up = this.parent.get(p)!;
      this.parent.set(x, up);
      x = up;
    }
    return x;
  }

  join(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  }

  /** Every network, by its place (the place is named by one of its networks). */
  groups(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const net of this.parent.keys()) {
      const root = this.find(net);
      out.set(root, [...(out.get(root) ?? []), net]);
    }
    return out;
  }
}

/** The week's places: networks of the week's pairs and of the week's place_nets rows. */
export function placesOf(raw: Pick<PlacesRaw, "through" | "edges" | "nets">): Places {
  const from = weekFrom(raw.through);
  const places = new Places();
  for (const n of raw.nets) if (n.day >= from && n.day <= raw.through) places.add(n.net);
  for (const e of raw.edges) if (e.day >= from && e.day <= raw.through) places.join(e.a, e.b);
  return places;
}

export const median = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** One place: its combining players and latest event (minutes UTC) by day. */
interface Place {
  root: string;
  nets: string[];
  byDay: Map<string, { mixing: number; last: number | null }>;
}

function placeDays(raw: PlacesRaw): Place[] {
  const places = placesOf(raw);
  const byRoot = new Map<string, Place>();
  for (const [root, nets] of places.groups()) byRoot.set(root, { root, nets, byDay: new Map() });
  // Rows of every day the ledger holds, for the networks of the week's places only.
  for (const n of raw.nets) {
    if (!places.has(n.net)) continue;
    const place = byRoot.get(places.find(n.net))!;
    const d = place.byDay.get(n.day) ?? { mixing: 0, last: null };
    d.mixing += n.mixing;
    if (n.last !== null && n.mixing > 0) d.last = Math.max(d.last ?? n.last, n.last);
    place.byDay.set(n.day, d);
  }
  return [...byRoot.values()];
}

// ------------------------------------------------------------------ the summary (JSON-safe)

export interface Flag {
  kind: "silent" | "early";
  /** Median combining players of the base days. */
  usual: number;
  today: number;
  /** "stopped early": the day's latest event and the usual one, minutes after 00:00 UTC. */
  last?: number;
  usual_last?: number;
  district: boolean;
}

export interface PlacesSummary {
  from: string;
  through: string;
  off: boolean;
  /** The week's school days and how many of them the ledger was written for. */
  school_days: number;
  captured_school_days: number;
  places: number;
  /** Null while the ledger holds no day before the week. */
  new_places: number | null;
  largest: { players: number; day: string; day_players: number; share: number; merged: boolean } | null;
  district: { players: number; day: string; classroom: number; link: number; search: number; direct: number } | null;
  silent: { day: string } & ({ flags: Flag[] } | { not_judged: string }) | null;
}

/** The busiest day of `place` among `days`: its players and the day (the earliest of a tie). */
function busiest(place: Place, days: readonly string[]): { day: string; players: number } | null {
  let best: { day: string; players: number } | null = null;
  for (const day of days) {
    const players = place.byDay.get(day)?.mixing ?? 0;
    if (players > 0 && (!best || players > best.players)) best = { day, players };
  }
  return best;
}

export function buildPlaces(raw: PlacesRaw, isSchoolDay: (day: string) => boolean): PlacesSummary {
  const from = weekFrom(raw.through);
  const week = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const captured = new Set(raw.captured);
  const total = new Map(raw.totals.map((t) => [t.day, t.players]));
  const places = placeDays(raw);
  const shown = places.flatMap((place) => {
    const top = busiest(place, week);
    return top && top.players >= PLACE_MIN ? [{ place, top }] : [];
  });

  // New: no network of the place had a combining player on a day the ledger holds before the week.
  const before = raw.nets.filter((n) => n.day < from && n.mixing > 0);
  const seen = new Set(before.map((n) => n.net));
  const heldBefore = raw.captured.some((day) => day < from);
  const newPlaces = heldBefore ? shown.filter(({ place }) => !place.nets.some((net) => seen.has(net))).length : null;

  let largest: PlacesSummary["largest"] = null;
  for (const { top } of shown) {
    if (largest && top.players <= largest.players) continue;
    const dayPlayers = total.get(top.day) ?? 0;
    const share = dayPlayers > 0 ? top.players / dayPlayers : 0;
    largest = { players: top.players, day: top.day, day_players: dayPlayers, share, merged: top.players > MERGE_PLAYERS || share > MERGE_SHARE };
  }

  // The district: the place holding the most records from a classroom platform.
  const placeOfNet = new Map(places.flatMap((p) => p.nets.map((net) => [net, p] as const)));
  const referrals = new Map<Place, Record<Referral, number>>();
  for (const r of raw.records) {
    const place = placeOfNet.get(r.net);
    if (!place) continue;
    const counts = referrals.get(place) ?? { classroom: 0, link: 0, search: 0, direct: 0 };
    counts[r.referral] += r.n;
    referrals.set(place, counts);
  }
  let districtPlace: Place | null = null;
  for (const [place, counts] of referrals)
    if (counts.classroom > 0 && (!districtPlace || counts.classroom > referrals.get(districtPlace)!.classroom)) districtPlace = place;
  const districtTop = districtPlace && busiest(districtPlace, week);
  const district: PlacesSummary["district"] = districtPlace && districtTop ? { players: districtTop.players, day: districtTop.day, ...referrals.get(districtPlace)! } : null;

  return {
    from,
    through: raw.through,
    off: raw.off,
    school_days: week.filter(isSchoolDay).length,
    captured_school_days: week.filter((d) => isSchoolDay(d) && captured.has(d)).length,
    places: shown.length,
    new_places: newPlaces,
    largest,
    district,
    silent: silentLine(raw, places, districtPlace, isSchoolDay, total),
  };
}

/** The silent or stopped-early judgement of the latest school day the ledger holds in the week. */
function silentLine(
  raw: PlacesRaw,
  places: readonly Place[],
  district: Place | null,
  isSchoolDay: (day: string) => boolean,
  total: ReadonlyMap<string, number>,
): PlacesSummary["silent"] {
  const held = [...new Set(raw.captured)].filter((d) => d <= raw.through && isSchoolDay(d)).sort();
  const day = held.at(-1);
  if (!day || day < weekFrom(raw.through)) return null;
  const base = held.filter((d) => d < day).slice(-SILENT_BASE_DAYS);
  if (base.length < SILENT_BASE_DAYS) return { day, not_judged: `the ledger holds ${base.length} school day${base.length === 1 ? "" : "s"} before it, ${SILENT_BASE_DAYS} needed` };
  const usualDay = median(base.map((d) => total.get(d) ?? 0)) ?? 0;
  const today = total.get(day) ?? 0;
  if (today < WHOLE_DAY_FLOOR * usualDay)
    return { day, not_judged: `the whole day had ${today.toLocaleString("en-US")} combining players, below half their median of ${Math.round(usualDay).toLocaleString("en-US")}` };
  const flags: Flag[] = [];
  for (const place of places) {
    const usual = median(base.map((d) => place.byDay.get(d)?.mixing ?? 0)) ?? 0;
    if (usual < SILENT_MIN_MEDIAN) continue;
    const now = place.byDay.get(day) ?? { mixing: 0, last: null };
    const isDistrict = place === district;
    if (now.mixing === 0) {
      flags.push({ kind: "silent", usual, today: 0, district: isDistrict });
      continue;
    }
    const usualLast = median(base.flatMap((d) => place.byDay.get(d)?.last ?? []));
    if (now.mixing >= PLACE_MIN && now.last !== null && usualLast !== null && now.last <= usualLast - EARLY_HOURS * 60)
      flags.push({ kind: "early", usual, today: now.mixing, last: now.last, usual_last: usualLast, district: isDistrict });
  }
  flags.sort((a, b) => b.usual - a.usual);
  return { day, flags };
}

// ------------------------------------------------------------------ the lines

const int = (v: number): string => Math.round(v).toLocaleString("en-US");
const md = (day: string): string => day.slice(5);
const named = (day: string): string => `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${day}T00:00:00Z`).getUTCDay()]} ${md(day)}`;
const clock = (minutes: number): string => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(Math.round(minutes) % 60).padStart(2, "0")}`;

export function placesLines(p: PlacesSummary | PlacesUnread): string[] {
  if ("error" in p) return [`Places: not yet readable (${p.error}).`];
  const span = `${md(p.from)} to ${md(p.through)}`;
  const isNew = p.new_places === null ? "new ones not known yet (the ledger holds no earlier day)" : `${int(p.new_places)} new this week`;
  const off = p.off ? " The ledger is switched off (meta places:off): no day is being written." : "";
  const out = [
    `Places, ${span}: ${int(p.places)} with ${PLACE_MIN}+ combining players on a day, ${isNew}; the ledger was written for ${p.captured_school_days} of ${p.school_days} school days.${off}`,
  ];
  const l = p.largest;
  out.push(
    l
      ? `Largest place: ${int(l.players)} combining players on ${named(l.day)}, ${Math.round(100 * l.share)}% of that day's ${int(l.day_players)}.` +
          (l.merged ? ` ! Above ${MERGE_PLAYERS} players or ${Math.round(100 * MERGE_SHARE)}% of a day: networks have merged, so the ledger needs a redesign.` : "")
      : "Largest place: none yet.",
  );
  const d = p.district;
  out.push(
    d
      ? `District row (the place with the most records from a classroom platform): ${int(d.players)} combining players on ${named(d.day)}; of its records who combined this week, ${int(d.classroom)} came from a classroom platform, ${int(d.link)} by other links, ${int(d.search)} by search and ${int(d.direct)} direct.`
      : "District row: no place holds a record from a classroom platform this week.",
  );
  const s = p.silent;
  if (!s) out.push("Silent or stopped early: no school day in the ledger this week.");
  else if ("not_judged" in s) out.push(`Silent or stopped early on ${named(s.day)}: not judged, ${s.not_judged}.`);
  else {
    const what = (f: Flag) =>
      (f.district ? "the district place, " : "a place ") +
      (f.kind === "silent"
        ? `usually ${int(f.usual)}, had 0`
        : `usually ${int(f.usual)}, had ${int(f.today)} and stopped at ${clock(f.last!)} UTC against a usual ${clock(f.usual_last!)}`);
    out.push(`Silent or stopped early on ${named(s.day)}: ${s.flags.length === 0 ? "none" : `${s.flags.map(what).join("; ")} !`}.`);
  }
  return out;
}

// ------------------------------------------------------------------ the queries

/**
 * Everything the lines need, in four statements on the read-only session of the check-in, or
 * the error when one fails (the tables come with migration 0016). `internal`: public ids left
 * out, as the check-in leaves them out. `through`: the last complete local day.
 */
export async function readPlaces(db: Pick<pg.PoolClient, "query">, s: string, internal: string[], through: string): Promise<PlacesRaw | PlacesUnread> {
  const query = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  const real = "coalesce(p.acq_ua_class, '') <> 'bot' AND p.switched_away_at IS NULL AND NOT (p.public_id::STRING = ANY($1::STRING[]))";
  const kept = addDays(through, -PLACE_KEEP_DAYS);
  const from = weekFrom(through);
  try {
    const meta = await query<{ key: string }>(`SELECT key FROM ${s}.meta WHERE key = $1 OR (key >= 'places:captured:' AND key < 'places:captured;')`, [PLACES_OFF_KEY]);
    const edges = await query<{ day: string; a: string; b: string }>(
      `SELECT day::STRING AS day, net_a AS a, net_b AS b FROM ${s}.place_edges WHERE day >= $1::DATE AND day <= $2::DATE`,
      [from, through],
    );
    // The latest event as minutes after 00:00 UTC of the row's day.
    const nets = await query<{ day: string; net: string; mixing: number; last: number | null }>(
      `SELECT day::STRING AS day, net, mixing, (extract(epoch FROM last_at) - extract(epoch FROM day::TIMESTAMP))::FLOAT8 / 60 AS last
         FROM ${s}.place_nets WHERE day > $1::DATE AND day <= $2::DATE`,
      [kept, through],
    );
    const totals = await query<{ day: string; players: number }>(
      `SELECT d.day::STRING AS day, count(*)::INT4 AS players
         FROM ${s}.player_days d JOIN ${s}.players p ON p.id = d.player_id
        WHERE d.day > $2::DATE AND d.day <= $3::DATE AND d.combines > 0 AND ${real}
        GROUP BY 1`,
      [internal, kept, through],
    );
    const raw: PlacesRaw = {
      through,
      off: meta.some((r) => r.key === PLACES_OFF_KEY),
      captured: meta.flatMap((r) => (r.key === PLACES_OFF_KEY ? [] : [r.key.slice("places:captured:".length)])),
      edges,
      nets: nets.map((n) => ({ day: n.day, net: n.net, mixing: Number(n.mixing), last: n.last === null ? null : Number(n.last) })),
      totals: totals.map((t) => ({ day: t.day, players: Number(t.players) })),
      records: [],
    };
    // Records of the week's places of PLACE_MIN or more: the real players created on one of
    // their networks (players_created_net_idx) who combined in the week, by referrer host.
    const shown = placeDays(raw).filter((place) => [...place.byDay].some(([day, d]) => day >= from && d.mixing >= PLACE_MIN));
    const placeNets = shown.flatMap((place) => place.nets);
    if (placeNets.length > 0) {
      const rows = await query<{ net: string; referrer: string | null; n: number }>(
        `SELECT p.created_ip_hash AS net, p.acq_referrer AS referrer, count(*)::INT4 AS n
           FROM ${s}.players p
          WHERE p.created_ip_hash = ANY($2::STRING[]) AND p.created_ip_hash IS NOT NULL AND ${real}
            AND EXISTS (SELECT 1 FROM ${s}.player_days d WHERE d.player_id = p.id AND d.day >= $3::DATE AND d.day <= $4::DATE AND d.combines > 0)
          GROUP BY 1, 2`,
        [internal, placeNets, from, through],
      );
      raw.records = rows.map((r) => ({ net: r.net, referral: referralOf(r.referrer), n: Number(r.n) }));
    }
    return raw;
  } catch (e) {
    return { error: (e as Error).message.replace(/\s+/g, " ").trim() };
  }
}

/** What the check-in calls: the summary for its JSON and placesLines, or why it could not be read. */
export async function placesReport(
  db: Pick<pg.PoolClient, "query">,
  s: string,
  internal: string[],
  through: string,
  isSchoolDay: (day: string) => boolean,
): Promise<PlacesSummary | PlacesUnread> {
  const raw = await readPlaces(db, s, internal, through);
  return "error" in raw ? raw : buildPlaces(raw, isSchoolDay);
}
