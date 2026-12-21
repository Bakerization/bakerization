// Server-side Cloudflare Turnstile verification. Server only: reads the secret key.
// https://developers.cloudflare.com/turnstile/get-started/server-side-validation/

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

type SiteverifyResponse = {
  success: boolean;
  action?: string;
  hostname?: string;
  "error-codes"?: string[];
  metadata?: { result_with_testing_key?: boolean };
};

export type TurnstileVerdict = { ok: true } | { ok: false; reason: string };

export function turnstileSecret() {
  return process.env.TURNSTILE_SECRET_KEY || "";
}

/**
 * Verifies a widget token with Cloudflare. Fails closed: a network error, a
 * non-200 answer or a token minted for another action all count as failure.
 * Tokens are single-use, so the client must render a fresh widget after every submit.
 */
export async function verifyTurnstile(options: {
  secret: string;
  token: string;
  expectedAction: string;
  remoteIp?: string | null;
}): Promise<TurnstileVerdict> {
  const body = new URLSearchParams({ secret: options.secret, response: options.token });
  if (options.remoteIp) body.set("remoteip", options.remoteIp);

  let res: Response;
  try {
    res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("[turnstile] siteverify unreachable", error);
    return { ok: false, reason: "siteverify-unreachable" };
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("[turnstile] siteverify responded", res.status, detail.slice(0, 300));
    return { ok: false, reason: `siteverify-http-${res.status}` };
  }

  let data: SiteverifyResponse;
  try {
    data = (await res.json()) as SiteverifyResponse;
  } catch {
    return { ok: false, reason: "siteverify-bad-json" };
  }

  if (!data.success) {
    return { ok: false, reason: data["error-codes"]?.join(",") || "rejected" };
  }

  // Cloudflare's test keys (1x0000…AA) pass every token and report no action.
  // Fine for local and preview environments, never for production.
  if (data.metadata?.result_with_testing_key) {
    if (process.env.VERCEL_ENV === "production") {
      console.error("[turnstile] testing secret key configured in production");
      return { ok: false, reason: "testing-key-in-production" };
    }
    return { ok: true };
  }

  if (data.action !== options.expectedAction) {
    return { ok: false, reason: "action-mismatch" };
  }
  return { ok: true };
}
