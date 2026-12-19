// The device class the client sends with a few GA events (deviceClassOf): the server's
// user-agent class (server/ua.test.ts pins classifyUserAgent itself), with an iPad told from a Mac
// by its touch screen, as the check-in reads players.acq_ua_class and acq_touch.
import { describe, expect, it } from "vitest";
import { classifyUserAgent as serverClass } from "../../server/ua.ts";
import { classifyUserAgent, deviceClassOf } from "./ua.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1";
/** iPadOS 13+ Safari: the same words as a Mac. */
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15";
const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
const CHROMEBOOK = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0";

describe("deviceClassOf", () => {
  it("is the user-agent class, with a Mac that has a touch screen read as an iPad", () => {
    expect(deviceClassOf(IPAD, true)).toBe("ipad");
    expect(deviceClassOf(IPAD, false)).toBe("mac");
    expect(deviceClassOf(IPHONE, true)).toBe("ios");
    expect(deviceClassOf(PIXEL, true)).toBe("android");
    // A touch-screen Chromebook or Windows laptop stays what it is.
    expect(deviceClassOf(CHROMEBOOK, true)).toBe("chromeos");
    expect(deviceClassOf(WINDOWS, true)).toBe("windows");
    expect(deviceClassOf("", true)).toBe("unknown");
    expect(deviceClassOf(undefined, false)).toBe("unknown");
  });

  it("uses the server's own rule: server/ua.ts is this file's classifyUserAgent", () => {
    expect(serverClass).toBe(classifyUserAgent);
  });
});
