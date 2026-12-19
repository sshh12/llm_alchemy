// The coarse user-agent class lives in src/shared/ua.ts, shared with the client ("Keep" reads
// the device it runs on there). The server stores it as players.acq_ua_class.
export { classifyUserAgent, type UaClass } from "../src/shared/ua.ts";
