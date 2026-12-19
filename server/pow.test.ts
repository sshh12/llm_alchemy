import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leadingZeroBits, powHash, solvePow } from "../src/shared/pow.ts";
import { sign } from "./crypto.ts";
import { POW_DRAW, POW_TTL_MS, checkPowSolution, issuePow, powDrawActive, recordPowIssued, recordPowRedeemed, saltBits } from "./pow.ts";

const m = vi.hoisted(() => ({ bumpStat: vi.fn(async (_name: string, _n?: number, _nowMs?: number) => {}) }));
vi.mock("./ratelimit.ts", async (orig) => ({ ...(await orig<typeof import("./ratelimit.ts")>()), bumpStat: m.bumpStat }));

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-".padEnd(48, "x");
});

beforeEach(() => {
  process.env.POW_BITS = "8";
  POW_DRAW.enabled = true;
  POW_DRAW.low = 12;
});

afterEach(() => {
  process.env.POW_BITS = "8";
});

const leading = (salt: string, nonce: string) => leadingZeroBits(powHash(salt, nonce));

/** A nonce that does NOT meet `bits` (most do not). */
function badNonce(salt: string, bits: number): string {
  for (let n = 0; ; n++) if (leading(salt, n.toString(36)) < bits) return n.toString(36);
}

/** A nonce with exactly `bits` leading zero bits (enough for `bits`, one short of `bits + 1`). */
function exactNonce(salt: string, bits: number): string {
  for (let n = 0; ; n++) if (leading(salt, n.toString(36)) === bits) return n.toString(36);
}

describe("proof of work", () => {
  it("issues signed salts with the configured difficulty", () => {
    const c = issuePow();
    expect(c.bits).toBe(8);
    expect(c.salt.split(".")).toHaveLength(4);
    expect(c.salt.split(".")[1]).toBe("8");
    expect(issuePow().salt).not.toBe(c.salt);
  });

  it("accepts a valid fresh solution", () => {
    const now = 1_790_000_000_000;
    const { salt, bits } = issuePow(now);
    const nonce = solvePow(salt, bits)!;
    expect(checkPowSolution({ salt, nonce }, now + 1_000)).toBe("ok");
  });

  it("rejects insufficient work", () => {
    const { salt } = issuePow();
    expect(checkPowSolution({ salt, nonce: badNonce(salt, 8) })).toBe("insufficient");
  });

  it("rejects expired, future and forged salts", () => {
    const now = 1_790_000_000_000;
    const { salt, bits } = issuePow(now);
    const nonce = solvePow(salt, bits)!;
    expect(checkPowSolution({ salt, nonce }, now + POW_TTL_MS + 1)).toBe("expired");
    expect(checkPowSolution({ salt, nonce }, now - 5 * 60_000)).toBe("expired");
    const [ts, b, rand, sig] = salt.split(".") as [string, string, string, string];
    const forged = `${(now + 1).toString(36)}.${b}.${rand}.${sig}`;
    expect(checkPowSolution({ salt: forged, nonce }, now)).toBe("bad_signature");
    expect(checkPowSolution({ salt: `${ts}.${b}.${rand}`, nonce }, now)).toBe("malformed");
    expect(checkPowSolution({ salt, nonce: "" }, now)).toBe("insufficient");
  });

  it("still accepts a salt from before the draw (no bits) at POW_BITS", () => {
    const now = 1_790_000_000_000;
    const body = `${now.toString(36)}.${"A".repeat(16)}`;
    const salt = `${body}.${sign("pow", body, 12)}`;
    expect(saltBits(salt)).toBe(8);
    expect(checkPowSolution({ salt, nonce: solvePow(salt, 8)! }, now)).toBe("ok");
    expect(checkPowSolution({ salt, nonce: badNonce(salt, 8) }, now)).toBe("insufficient");
  });
});

describe("the proof-of-work draw", () => {
  const now = 1_790_000_000_000;

  beforeEach(() => {
    process.env.POW_BITS = "16";
  });

  it("gives each new challenge the low or the high bits, signed into the salt", () => {
    expect(powDrawActive()).toBe(true);
    const low = issuePow(now, false);
    const high = issuePow(now, true);
    expect(low.bits).toBe(12);
    expect(high.bits).toBe(16);
    expect(low.salt.split(".")[1]).toBe("12");
    expect(high.salt.split(".")[1]).toBe("16");
    expect(saltBits(low.salt)).toBe(12);
    expect(saltBits(high.salt)).toBe(16);
  });

  it("draws both arms, about half and half", () => {
    const bits = Array.from({ length: 400 }, () => issuePow(now).bits);
    const low = bits.filter((b) => b === 12).length;
    expect(bits.every((b) => b === 12 || b === 16)).toBe(true);
    expect(low).toBeGreaterThan(140); // 200 expected; below 141 has odds of about 1 in 10^9
    expect(low).toBeLessThan(260);
  });

  it("checks the work against the bits of the salt, not POW_BITS", () => {
    const low = issuePow(now, false);
    const nonce12 = exactNonce(low.salt, 12);
    expect(checkPowSolution({ salt: low.salt, nonce: nonce12 }, now)).toBe("ok");
    expect(checkPowSolution({ salt: low.salt, nonce: badNonce(low.salt, 12) }, now)).toBe("insufficient");

    const high = issuePow(now, true);
    const short = exactNonce(high.salt, 12); // 12 bits are not enough for a 16-bit salt
    expect(checkPowSolution({ salt: high.salt, nonce: short }, now)).toBe("insufficient");
    expect(checkPowSolution({ salt: high.salt, nonce: exactNonce(high.salt, 16) }, now)).toBe("ok");
  });

  it("rejects a salt whose bits were changed (the signature covers them)", () => {
    const high = issuePow(now, true);
    const [ts, , rand, sig] = high.salt.split(".") as [string, string, string, string];
    for (const b of ["12", "8", "0", "1"]) {
      const tampered = `${ts}.${b}.${rand}.${sig}`;
      expect(checkPowSolution({ salt: tampered, nonce: exactNonce(tampered, Number(b)) }, now)).toBe("bad_signature");
    }
    // Dropping the bits field leaves a salt from before the draw, whose signature does not match.
    expect(checkPowSolution({ salt: `${ts}.${rand}.${sig}`, nonce: "0" }, now)).toBe("bad_signature");
  });

  it("rejects signed bits that are not one of the allowed values", () => {
    for (const b of [8, 14, 20]) {
      const body = `${now.toString(36)}.${b}.${"B".repeat(16)}`;
      const salt = `${body}.${sign("pow", body, 12)}`;
      expect(checkPowSolution({ salt, nonce: solvePow(salt, Math.min(b, 12))! }, now)).toBe("malformed");
    }
    expect(checkPowSolution({ salt: `${now.toString(36)}.123.${"B".repeat(16)}.${"C".repeat(16)}`, nonce: "0" }, now)).toBe("malformed");
  });

  it("switched off: every challenge asks for POW_BITS and a low salt is refused", () => {
    const low = issuePow(now, false);
    POW_DRAW.enabled = false;
    expect(powDrawActive()).toBe(false);
    expect(issuePow(now, false).bits).toBe(16);
    expect(issuePow(now, true).bits).toBe(16);
    expect(checkPowSolution({ salt: low.salt, nonce: exactNonce(low.salt, 12) }, now)).toBe("malformed");
  });

  it("does not run when POW_BITS is not above the low value (the E2E suite runs at 8)", () => {
    for (const b of ["8", "12"]) {
      process.env.POW_BITS = b;
      expect(powDrawActive()).toBe(false);
      expect(issuePow(now, false).bits).toBe(Number(b));
    }
  });
});

describe("PoW funnel stats", () => {
  beforeEach(() => {
    m.bumpStat.mockClear();
  });

  it("counts issued challenges by audience", async () => {
    await recordPowIssued("chromeos");
    await recordPowIssued("bot");
    await recordPowIssued(undefined);
    expect(m.bumpStat.mock.calls.map((c) => c[0])).toEqual(["pow:issued:browser", "pow:issued:bot", "pow:issued:browser"]);
  });

  it("counts redemptions by audience, and nothing else", async () => {
    await recordPowRedeemed("ios");
    await recordPowRedeemed("bot");
    expect(m.bumpStat.mock.calls.map((c) => c[0])).toEqual(["pow:redeemed:browser", "pow:redeemed:bot"]);
  });

  it("counts a browser's challenges and redemptions by bits too, never a crawler's", async () => {
    await recordPowIssued("chromeos", 12);
    await recordPowIssued("bot", 16);
    await recordPowRedeemed("windows", 16);
    await recordPowRedeemed("bot", 12);
    expect(m.bumpStat.mock.calls.map((c) => c[0])).toEqual([
      "pow:issued:browser",
      "pow:issued:12",
      "pow:issued:bot",
      "pow:redeemed:browser",
      "pow:redeemed:16",
      "pow:redeemed:bot",
    ]);
  });
});
