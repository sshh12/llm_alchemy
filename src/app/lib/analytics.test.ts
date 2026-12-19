import { afterEach, describe, expect, it, vi } from "vitest";
import { deviceClass, safeParams } from "./analytics.ts";

describe("deviceClass", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads the browser's user agent and touch screen: an iPad is no Mac", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15";
    vi.stubGlobal("navigator", { userAgent: mac, maxTouchPoints: 5 });
    expect(deviceClass()).toBe("ipad");
    vi.stubGlobal("navigator", { userAgent: mac, maxTouchPoints: 0 });
    expect(deviceClass()).toBe("mac");
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile Safari/537.36", maxTouchPoints: 5 });
    expect(deviceClass()).toBe("android");
  });

  it("is unknown without a navigator, and never throws", () => {
    vi.stubGlobal("navigator", undefined);
    expect(deviceClass()).toBe("unknown");
  });
});

describe("safeParams", () => {
  it("drops params GA4 reads as traffic source, page or identity", () => {
    const out = safeParams({
      kind: "rank",
      source: "example",
      medium: "x",
      campaign: "y",
      campaign_id: "z",
      page_location: "/",
      user_id: "u",
      ga_session_id: 1,
      google_x: 1,
      from: "example",
    });
    expect(out).toEqual({ kind: "rank", from: "example" });
  });

  it("keeps ordinary params, including ones that merely contain a reserved word", () => {
    const params = { surface: "details", outcome: "shared", resource: "a", sources: 2, first: true };
    expect(safeParams(params)).toEqual(params);
    expect(safeParams(undefined)).toBeUndefined();
  });
});
