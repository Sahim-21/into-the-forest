/**
 * Signs in to Google as the service account and returns an access token for the Sheets API. Server only.
 * The key comes from GOOGLE_SERVICE_ACCOUNT_JSON (the whole key file as text, for hosting) or, on a developer's
 * computer, GOOGLE_SERVICE_ACCOUNT_KEY_FILE (the path to it). Neither the key nor the token is ever logged.
 */
import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";

interface ServiceAccountKey {
  client_email: string;
  private_key: string;
}

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

let cached: { token: string; expiresAt: number } | null = null;

async function loadKey(): Promise<ServiceAccountKey> {
  const inline = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const file = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
  if (!inline && !file) {
    throw new Error("The Google service account is not configured.");
  }
  let key: Partial<ServiceAccountKey>;
  try {
    key = JSON.parse(inline || (await readFile(file!, "utf8")));
  } catch {
    // the parser's own message could quote part of the key
    throw new Error("The Google service account key could not be read.");
  }
  if (!key.client_email || !key.private_key) {
    throw new Error("The Google service account key is incomplete.");
  }
  return key as ServiceAccountKey;
}

export async function getAccessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.expiresAt > now + 60) return cached.token;

  const key = await loadKey();
  const part = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: key.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })}`;
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .sign(key.private_key)
    .toString("base64url");

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!res.ok || !body.access_token) {
    throw new Error(
      `Google sign-in failed (${res.status} ${body.error ?? ""}).`,
    );
  }
  cached = {
    token: body.access_token,
    expiresAt: now + (body.expires_in ?? 3600),
  };
  return cached.token;
}
