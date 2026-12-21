// The Ask's pure parts (server/game/feedback.ts): the scrub, the stored answer, the bar and the
// statements' text. The actions are in ./player.ask.test.ts, bootstrap's read in ./bootstrap.test.ts.
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ASK_MAX_LEN } from "../../src/shared/api.ts";

const db = vi.hoisted(() => vi.fn());
vi.mock("../db.ts", async (orig) => ({
  ...(await orig<typeof import("../db.ts")>()),
  t: (name: string) => `test.${name}`,
  q: (text: string, params: unknown[] = []) => db(text, params),
}));

const { ASK_MIN, ASK_MIN_AGE_MS, ASK_OFF_KEY, FEEDBACK_KEEP_DAYS, FEEDBACK_SWEEP_ODDS, REMOVED, answerBody, askArm, askSql, askable, qualifies, scrubFeedback, sweepOldFeedback } =
  await import("./feedback.ts");
const { ASK } = await import("./arm.ts");

describe("scrubFeedback", () => {
  const removed: [string, string, string][] = [
    ["a plain email", "email me at kid.name+1@gmail.com please", `email me at ${REMOVED} please`],
    ["an email with a subdomain", "joe@mail.school.k12.us", REMOVED],
    ["a spelled-out email", "its coolkid at gmail dot com ok", `its ${REMOVED} ok`],
    ["a spelled-out email in brackets", "coolkid [at] gmail [dot] com", REMOVED],
    ["an https link", "see https://example.org/x?y=1 for more", `see ${REMOVED} for more`],
    ["a www link", "go to www.mysite.net now", `go to ${REMOVED} now`],
    ["a bare domain", "my channel is coolkid.tv/videos", `my channel is ${REMOVED}`],
    ["a US phone number", "call 555-123-4567 tonight", `call ${REMOVED} tonight`],
    ["a UK phone number", "ring +44 20 7946 0958", `ring ${REMOVED}`],
    ["a phone number in brackets", "(555) 123 4567", REMOVED],
    ["a handle", "follow @cool_kid on there", `follow ${REMOVED} on there`],
    ["a handle in brackets", "add me (@cool.kid)", `add me (${REMOVED})`],
    ["a Discord tag", "add me name#1234 lol", `add me ${REMOVED} lol`],
    ["an email split by zero-width characters", "jo\u200Bhn@gm\u200Cail.com", REMOVED],
    ["an email with spaces around @", "johnsmith @ gmail.com", REMOVED],
    ["an email with at and a real domain", "email me johnsmith at gmail.com", `email me ${REMOVED}`],
    ["an email with no ending", "kid@gmail", REMOVED],
    ["an email spelled out a letter at a time", "j o h n @ g m a i l . c o m", REMOVED],
    ["a provider named without a domain", "its coolkid at gmail ok", `its ${REMOVED} ok`],
    ["a phone number with spaced dashes", "call 555 - 123 - 4567", `call ${REMOVED}`],
    ["a short phone number with a spaced dash", "my number is 555 - 1234", `my number is ${REMOVED}`],
    ["a youtu.be link", "watch youtu.be/abcdef", `watch ${REMOVED}`],
    ["a linktr.ee link", "linktr.ee/kid", REMOVED],
    ["a bare .de domain", "see kid.de", `see ${REMOVED}`],
    ["a host with a path and any ending", "my page kidpage.page/me", `my page ${REMOVED}`],
    ["a handle after a space", "follow @ cool_kid", `follow ${REMOVED}`],
  ];
  for (const [what, raw, body] of removed) {
    it(`removes ${what}`, () => {
      const s = scrubFeedback(`more dragons ${raw}`);
      expect(s.body).toBe(`more dragons ${body}`);
      expect(s.scrubbed).toBe(1);
      expect(s.flagged).toBe(true);
    });
  }

  const kept = ["100 elements", "I want 2 more", "fire+water", "C++", "a 3x3 grid", "level 12 then 13", "2026 was fun", "rate it 10/10", "email", "3.5/5 stars", "look at fire. water", "we play at school. then home", "add more at night", "1 - 2 - 3"];
  for (const text of kept) {
    it(`keeps "${text}"`, () => {
      expect(scrubFeedback(text)).toEqual({ body: text, scrubbed: 0, flagged: false });
    });
  }

  it("counts each removed piece", () => {
    const s = scrubFeedback("a@b.com and c@d.org, call 5551234567 or @someone");
    expect(s.scrubbed).toBe(4);
    expect(s.body).toBe(`${REMOVED} and ${REMOVED}, call ${REMOVED} or ${REMOVED}`);
  });

  it("drops invisible characters, reads line breaks as spaces, collapses whitespace", () => {
    expect(scrubFeedback("  more\n\nrecipes\t\u0007please\u200B!  ").body).toBe("more recipes please!");
    // Full-width letters are read as plain ones (NFKC), so they cannot hide an email.
    expect(scrubFeedback("ｍｅ＠ｍａｉｌ．ｃｏｍ").body).toBe("");
  });

  it("is empty when nothing but removed pieces is left", () => {
    expect(scrubFeedback("me@mail.com 555 123 4567")).toEqual({ body: "", scrubbed: 2, flagged: true });
    expect(scrubFeedback("   ")).toEqual({ body: "", scrubbed: 0, flagged: false });
  });

  it("flags (but keeps) a word that fails the school-safety list", () => {
    const s = scrubFeedback("add a gun that shoots water");
    expect(s.body).toBe("add a gun that shoots water");
    expect(s.scrubbed).toBe(0);
    expect(s.flagged).toBe(true);
  });

  it("keeps 1,000 characters and never more, even when a removal makes the text longer", () => {
    const exact = "a".repeat(ASK_MAX_LEN);
    expect(scrubFeedback(exact).body).toHaveLength(ASK_MAX_LEN);
    // Each "@ab " (4 characters) becomes "[removed] " (10).
    const grown = scrubFeedback("x @ab".repeat(200)).body;
    expect(Array.from(grown).length).toBeLessThanOrEqual(ASK_MAX_LEN);
    // Characters, not UTF-16 units: 1,000 emoji are 1,000 characters.
    expect(Array.from(scrubFeedback("🐉".repeat(ASK_MAX_LEN)).body)).toHaveLength(ASK_MAX_LEN);
  });
});

describe("answerBody", () => {
  it("stores no text for an answer that is only a chip's pre-filled start", () => {
    expect(answerBody("Play with friends: ", "friends")).toMatchObject({ body: null, len: null });
    expect(answerBody("play with friends:", "friends")).toMatchObject({ body: null, len: null });
    expect(answerBody(undefined, "make")).toMatchObject({ body: null, len: null });
  });

  it("keeps the player's own words without the chip's start, counted in characters", () => {
    expect(answerBody("Play with friends: a race mode", "friends")).toEqual({ body: "a race mode", len: 11, scrubbed: 0, flagged: false });
    // Another chip's words are the player's.
    expect(answerBody("Harder challenges: timed", "make")).toMatchObject({ body: "Harder challenges: timed" });
    expect(answerBody("pets 🐶", undefined)).toMatchObject({ body: "pets 🐶", len: 6 });
  });

  it("scrubs before it measures", () => {
    expect(answerBody("Show off my finds: post to @me", "show")).toEqual({ body: `post to ${REMOVED}`, len: 8 + REMOVED.length, scrubbed: 1, flagged: true });
    expect(answerBody("a@b.com", undefined)).toMatchObject({ body: null, len: null, scrubbed: 1 });
  });
});

describe("the bar and the statements", () => {
  const row = { off: false, asked: false, acq_ua_class: "android", switched_away_at: null, days: "3", active_secs: "1800", found: "40" };

  it("pins the bar, the switch's key, the youngest age read and the retention", () => {
    expect(ASK_MIN).toEqual({ discoveries: 40, days: 3, activeSecs: 1_800 });
    expect(ASK_OFF_KEY).toBe("ask:off");
    expect(ASK_MIN_AGE_MS).toBe(24 * 3_600_000);
    expect(FEEDBACK_KEEP_DAYS).toBe(365);
    expect(FEEDBACK_SWEEP_ODDS).toBe(1 / 200);
  });

  it("reads the switch, the row, the platform and the three counts in one statement", () => {
    const sql = askSql();
    expect(sql).toContain("key = 'ask:off'");
    expect(sql).toContain("test.meta");
    expect(sql).toContain("test.feedback");
    expect(sql).toContain("source <> 'starter'");
    expect(sql).toContain("active_secs");
    expect(sql).toContain("test.player_days");
    expect(sql.match(/\$1/g)!.length).toBeGreaterThanOrEqual(5);
  });

  it("qualifies exactly at the bar, and not one short of any part of it", () => {
    expect(qualifies(row)).toBe(true);
    expect(askable(row)).toBe(true);
    expect(qualifies({ ...row, days: 2 })).toBe(false);
    expect(qualifies({ ...row, active_secs: 1_799 })).toBe(false);
    expect(qualifies({ ...row, found: "39" })).toBe(false);
    expect(qualifies({ ...row, acq_ua_class: "bot" })).toBe(false);
    expect(qualifies({ ...row, switched_away_at: "2026-12-01T00:00:00Z" })).toBe(false);
    expect(askable({ ...row, off: true })).toBe(false);
    expect(askable({ ...row, asked: true })).toBe(false);
    expect(askable(undefined)).toBe(false);
  });

  it("gives everyone the shipped wording, and with none set takes the arm from the public id only", () => {
    const shipped = ASK.wording;
    expect([askArm("00000000-0000-4000-8000-000001000000"), askArm("pub-1")]).toEqual(["d", "d"]);
    onTestFinished(() => void (ASK.wording = shipped));
    ASK.wording = null;
    expect(askArm("00000000-0000-4000-8000-000003000000")).toBe("d");
    expect(askArm("00000000-0000-4000-8000-00000e000000")).toBe("c");
    expect(askArm("pub-1")).toBeNull();
  });
});

describe("sweepOldFeedback (the year's retention)", () => {
  it("clears old text under its odds, and only then", async () => {
    db.mockReset();
    db.mockResolvedValue([]);
    await sweepOldFeedback(FEEDBACK_SWEEP_ODDS);
    await sweepOldFeedback(0.5);
    expect(db).not.toHaveBeenCalled();
    await sweepOldFeedback(0);
    expect(db).toHaveBeenCalledTimes(1);
    const sql = db.mock.calls[0]![0] as string;
    expect(sql).toContain("UPDATE test.feedback SET body = NULL");
    expect(sql).toContain("INTERVAL '365 days'");
  });

  it("runs whatever the Ask's switch says: off in code, or the 'ask:off' row", async () => {
    db.mockReset();
    db.mockResolvedValue([]);
    const was = ASK.enabled;
    ASK.enabled = false;
    try {
      await sweepOldFeedback(0);
    } finally {
      ASK.enabled = was;
    }
    expect(db).toHaveBeenCalledTimes(1);
    // It never reads the switch's row, so the row cannot stop it.
    expect(db.mock.calls[0]![0] as string).not.toContain("ask:off");
    expect(db.mock.calls[0]![0] as string).not.toContain("meta");
  });

  it("never throws (before migration 0018 the table is missing)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.mockReset();
    db.mockRejectedValue(new Error('relation "test.feedback" does not exist'));
    await expect(sweepOldFeedback(0)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
