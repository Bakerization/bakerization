import { NextResponse } from "next/server";
import {
  CONTACT_TURNSTILE_ACTION,
  TURNSTILE_TOKEN_MAX_LENGTH,
  containsUrl,
} from "@/lib/contact-guard";
import { turnstileSecret, verifyTurnstile } from "@/lib/turnstile";

type ContactPayload = {
  name?: unknown;
  email?: unknown;
  message?: unknown;
  website?: unknown;
  turnstileToken?: unknown;
};

const MAX_NAME_LENGTH = 120;
const MAX_EMAIL_LENGTH = 254;
const MAX_MESSAGE_LENGTH = 5000;

// The auto-reply goes to whatever address was typed into the form, so it must
// not carry anything the sender wrote: no name, no message. Otherwise a bot can
// use it to deliver its own text from our domain to any inbox.
const DEFAULT_CONFIRM_TEXT = `このたびは Bakerization へお問い合わせいただき、ありがとうございます。

お問い合わせを受け付けました。内容を確認のうえ、担当者よりご連絡いたします。

※本メールはお問い合わせフォームからの自動送信です。
お心当たりのない場合は、第三者がメールアドレスを誤って入力した可能性があります。お手数ですが本メールを破棄してください。

Bakerization`;

const DEFAULT_CONFIRM_HTML = `
  <p>このたびは Bakerization へお問い合わせいただき、ありがとうございます。</p>
  <p>お問い合わせを受け付けました。内容を確認のうえ、担当者よりご連絡いたします。</p>
  <p style="color:#666;font-size:13px;">※本メールはお問い合わせフォームからの自動送信です。<br/>お心当たりのない場合は、第三者がメールアドレスを誤って入力した可能性があります。お手数ですが本メールを破棄してください。</p>
  <p>Bakerization</p>
`;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clientIp(request: Request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    null
  );
}

async function sendViaResend(
  apiKey: string,
  payload: Record<string, unknown>
) {
  return fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
}

export async function POST(request: Request) {
  let body: ContactPayload;
  try {
    body = (await request.json()) as ContactPayload;
  } catch {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "invalid JSON body" }, { status: 400 });
  }

  const name = text(body.name);
  const email = text(body.email);
  const message = text(body.message);
  const website = text(body.website);
  const turnstileToken = text(body.turnstileToken);

  if (website) {
    return NextResponse.json({ ok: true });
  }

  if (!name || !email || !message) {
    return NextResponse.json(
      { error: "name, email, message are required" },
      { status: 400 }
    );
  }

  if (!isValidEmail(email)) {
    return NextResponse.json({ error: "invalid email" }, { status: 400 });
  }

  if (
    name.length > MAX_NAME_LENGTH ||
    email.length > MAX_EMAIL_LENGTH ||
    message.length > MAX_MESSAGE_LENGTH
  ) {
    return NextResponse.json(
      { error: "input exceeds maximum allowed length" },
      { status: 400 }
    );
  }

  if (containsUrl(name)) {
    return NextResponse.json(
      { error: "URLs are not allowed in the name field", code: "name_contains_url" },
      { status: 400 }
    );
  }

  const resendApiKey = process.env.RESEND_API_KEY;
  const emailAddress = process.env.EMAIL_ADDRESS;
  const to = process.env.CONTACT_TO || emailAddress;
  const from = process.env.CONTACT_FROM || emailAddress;
  const secret = turnstileSecret();

  if (!resendApiKey || !emailAddress || !to || !from || !secret) {
    return NextResponse.json(
      { error: "RESEND_API_KEY / EMAIL_ADDRESS / TURNSTILE_SECRET_KEY env vars are not configured." },
      { status: 500 }
    );
  }

  if (!turnstileToken || turnstileToken.length > TURNSTILE_TOKEN_MAX_LENGTH) {
    return NextResponse.json(
      { error: "bot verification required", code: "turnstile_failed" },
      { status: 403 }
    );
  }

  const verdict = await verifyTurnstile({
    secret,
    token: turnstileToken,
    expectedAction: CONTACT_TURNSTILE_ACTION,
    remoteIp: clientIp(request),
  });
  if (!verdict.ok) {
    console.warn("[contact] turnstile rejected:", verdict.reason);
    return NextResponse.json(
      { error: "bot verification failed", code: "turnstile_failed" },
      { status: 403 }
    );
  }

  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeMessage = escapeHtml(message);

  let resendResponse: Response;
  try {
    resendResponse = await sendViaResend(resendApiKey, {
      from,
      to: [to],
      reply_to: email,
      subject: `Bakerization Contact: ${name}`,
      text: `Name: ${name}\nEmail: ${email}\n\n${message}`,
      html: `
        <p><strong>Name:</strong> ${safeName}</p>
        <p><strong>Email:</strong> ${safeEmail}</p>
        <p><strong>Message:</strong></p>
        <p>${safeMessage.replace(/\n/g, "<br/>")}</p>
      `,
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to reach Resend API." },
      { status: 502 }
    );
  }

  if (!resendResponse.ok) {
    const detail = await resendResponse.text();
    return NextResponse.json(
      { error: "Failed to send email via Resend.", detail },
      { status: 502 }
    );
  }

  const sendConfirmation =
    (process.env.CONTACT_SEND_CONFIRMATION || "true").toLowerCase() === "true";

  if (sendConfirmation) {
    // The env overrides are fixed strings; nothing from the form is interpolated.
    const confirmationSubject =
      process.env.CONTACT_CONFIRM_SUBJECT || "お問い合わせありがとうございます | Bakerization";
    const confirmationText = process.env.CONTACT_CONFIRM_TEXT || DEFAULT_CONFIRM_TEXT;
    const confirmationHtml = process.env.CONTACT_CONFIRM_HTML || DEFAULT_CONFIRM_HTML;

    try {
      const confirmationResponse = await sendViaResend(resendApiKey, {
        from,
        to: [email],
        subject: confirmationSubject,
        text: confirmationText,
        html: confirmationHtml,
      });
      if (!confirmationResponse.ok) {
        const detail = await confirmationResponse.text();
        console.error("Failed to send confirmation email via Resend.", detail);
      }
    } catch (error) {
      console.error("Failed to send confirmation email via Resend.", error);
    }
  }

  return NextResponse.json({ ok: true });
}
