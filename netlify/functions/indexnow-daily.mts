// Netlify scheduled function: every day at 00:05 UTC, just after /daily switches to the new UTC
// day's targets (its CDN copy expires at midnight), tell IndexNow (Bing and the other participating
// engines) that /daily changed, plus any page a recent deploy changed (queued by
// deploy-succeeded.mts as "pending"). /daily changes every day, but deploy-succeeded.mts only pings
// what a deploy changed, so Bing could go weeks without hearing about it. Otherwise only /daily,
// once a day: re-pinging unchanged pages would look like spam.
// Production only; the HTTP status is logged and recorded as {time, urls, status} under
// "log/<time>" in the "indexnow" blob store, like the deploy hook's submissions.
import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";
import { PUBLIC_PAGES, indexNowLogKey, submitIndexNow } from "../../src/shared/pages.ts";

export default async (_req: Request, context: Context): Promise<Response> => {
  const deployContext = context?.deploy?.context ?? process.env.CONTEXT;
  if (deployContext !== "production") {
    console.info("[indexnow] daily ping skipped:", deployContext ?? "unknown context");
    return new Response(null, { status: 204 });
  }
  const store = getStore({ name: "indexnow", consistency: "strong" });
  // Pages the last deploys changed (deploy-succeeded.mts queues them): pinged again here, hours
  // after the deploy, because Bing has stored deploy-minute fetches as empty documents.
  const pending = ((await store.get("pending", { type: "json" }).catch(() => null)) ?? []) as string[];
  const paths = [...new Set(["/daily", ...pending.filter((p) => PUBLIC_PAGES.includes(p as (typeof PUBLIC_PAGES)[number]))])];
  const submission = await submitIndexNow(paths);
  console.info("[indexnow] daily", submission.urls.join(" "), "->", submission.status);
  if (submission.status >= 200 && submission.status <= 299 && pending.length > 0) {
    await store.delete("pending").catch((e: Error) => console.warn("[indexnow] queue clear failed", e?.name));
  }
  await store
    .setJSON(indexNowLogKey(submission), { ...submission, trigger: "daily" })
    .catch((e: Error) => console.warn("[indexnow] log failed", e?.name));
  return new Response(null, { status: 204 });
};

export const config: Config = {
  schedule: "5 0 * * *",
};
