// Read-only Google API access for the analytics scripts (GA4 Data API, Search Console).
// Reads GOOGLE_APPLICATION_CREDENTIALS (the path of a service-account key file) from .env.
// Never prints secrets.
import crypto from "node:crypto";
import fs from "node:fs";

type GoogleReply = Record<string, unknown> & { error?: string };
/** POST a JSON body with the service account's token; a failed call resolves to `{ error }`. */
type GooglePost = (url: string, body: unknown) => Promise<GoogleReply>;

const b64u = (b: string | Buffer) => Buffer.from(b).toString("base64url");

/** True when the service-account key file named in .env exists. */
export function hasGoogleKey(): boolean {
  const file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  return !!file && fs.existsSync(file);
}

/** Sign in as the service account (read-only scopes) and return a POST function for its APIs. */
export async function googleClient(): Promise<GooglePost> {
  const file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!file) throw new Error("Missing GOOGLE_APPLICATION_CREDENTIALS in .env");
  const sa = JSON.parse(fs.readFileSync(file, "utf8")) as { client_email: string; private_key: string; token_uri: string };
  const now = Math.floor(Date.now() / 1000);
  const scope = "https://www.googleapis.com/auth/analytics.readonly https://www.googleapis.com/auth/webmasters.readonly";
  const unsigned = `${b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64u(JSON.stringify({ iss: sa.client_email, scope, aud: sa.token_uri, iat: now, exp: now + 3600 }))}`;
  const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key);
  const res = await fetch(sa.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64u(sig)}` }),
  });
  const { access_token: token, error } = (await res.json()) as { access_token?: string; error?: string };
  if (!token) throw new Error(`Google token: ${res.status} ${error ?? ""}`);
  return async (url, body) => {
    const r = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
    return r.ok ? (j as GoogleReply) : { error: `HTTP ${r.status} ${j.error?.message ?? ""}` };
  };
}

export type GaRow = Record<string, string | number>;
/** A GA4 report as returned by runReport (or one entry of batchRunReports). */
export interface GaReport {
  dimensionHeaders?: { name: string }[];
  metricHeaders?: { name: string }[];
  rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[];
}

/** The rows of a GA4 report as objects: dimensions as strings, metrics as numbers. */
export function gaRows(report: GaReport): { dims: string[]; mets: string[]; rows: GaRow[] } {
  const dims = (report.dimensionHeaders ?? []).map((h) => h.name);
  const mets = (report.metricHeaders ?? []).map((h) => h.name);
  const rows = (report.rows ?? []).map((row) => ({
    ...Object.fromEntries((row.dimensionValues ?? []).map((v, i) => [dims[i]!, v.value])),
    ...Object.fromEntries((row.metricValues ?? []).map((v, i) => [mets[i]!, Number(v.value)])),
  }));
  return { dims, mets, rows };
}
