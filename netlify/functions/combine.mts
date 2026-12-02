import type { Config } from "@netlify/functions";
import { combineElements } from "../../server/game/combine.ts";
import { route } from "../../server/http.ts";

export default route("combine", combineElements);

export const config: Config = {
  path: "/api/combine",
  method: "POST",
  // Platform rule #1 of 2: rejected at the edge, before a function invocation is billed. A
  // classroom shares one address and peaks at about 150-180 combines a minute; at 90 this rule
  // refused 17-52 players a school day (2026-12-01).
  rateLimit: { windowLimit: 300, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
