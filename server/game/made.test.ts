// "Others made yours" and the lab secrets' switch (server/game/made.ts): what is counted, what is
// read, and that neither ever fails the request it rides on.
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => vi.fn());
vi.mock("../db.ts", async (orig) => ({ ...(await orig<typeof import("../db.ts")>()), t: (n: string) => `test.${n}`, q: db }));
const { madeFor, noteMade, resetSecretsCache, SECRETS_OFF_KEY, secretsOff } = await import("./made.ts");

beforeEach(() => {
  db.mockReset();
  db.mockResolvedValue([]);
  resetSecretsCache();
});

describe("noteMade", () => {
  it("adds one to the element's row when someone else was first", async () => {
    await noteMade("20", "501", "7");
    expect(db).toHaveBeenCalledTimes(1);
    expect(db.mock.calls[0]![0]).toContain("INSERT INTO test.first_makers");
    expect(db.mock.calls[0]![0]).toContain("makers = f.makers + 1");
    expect(db.mock.calls[0]![1]).toEqual(["501"]); // who made it is never stored
  });

  it("does nothing for the player's own first, or an element nobody was first to make", async () => {
    await noteMade("20", "501", "20");
    await noteMade("20", "501", null);
    expect(db).not.toHaveBeenCalled();
  });

  it("never throws (before migration 0019 the table is missing)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.mockRejectedValue(new Error("relation does not exist"));
    await expect(noteMade("20", "501", "7")).resolves.toBeUndefined();
    await expect(madeFor("20")).resolves.toBeNull();
    await expect(secretsOff()).resolves.toBe(false);
    warn.mockRestore();
  });
});

describe("madeFor", () => {
  it("gives the counts by element id, and null for none", async () => {
    db.mockResolvedValueOnce([{ id: "501", makers: "361" }, { id: "9", makers: "1" }]);
    expect(await madeFor("20")).toEqual({ "501": 361, "9": 1 });
    expect(db.mock.calls[0]![0]).toContain("e.discovered_by = $1");
    expect(db.mock.calls[0]![1]).toEqual(["20"]);
    expect(await madeFor("20")).toBeNull();
  });
});

describe("secretsOff", () => {
  it("is off while the row exists, read at most once a minute", async () => {
    expect(await secretsOff(0)).toBe(false);
    db.mockResolvedValue([{ key: SECRETS_OFF_KEY }]);
    expect(await secretsOff(59_000)).toBe(false);
    expect(db).toHaveBeenCalledTimes(1);
    expect(await secretsOff(60_001)).toBe(true);
    expect(db.mock.calls[1]![1]).toEqual(["secrets:off"]);
    // A failed read never switches them back on.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    db.mockRejectedValue(new Error("down"));
    expect(await secretsOff(200_000)).toBe(true);
    warn.mockRestore();
  });
});
