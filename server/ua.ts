// Coarse user-agent class for analytics (players.acq_ua_class). Only the class is stored, never
// the raw User-Agent: enough to exclude crawlers from player metrics and to split activation by
// platform (e.g. school Chromebooks), nothing that identifies a device. The rule itself is in
// src/shared/ua.ts, because the client uses the same class: "Keep" reads the device it runs on,
// and a few GA events carry it.

export { classifyUserAgent, type UaClass } from "../src/shared/ua.ts";
