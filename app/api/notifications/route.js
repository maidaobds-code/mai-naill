import { customerEmailLayout } from "../../../lib/customerEmailTheme.js";
import { salonSettings, sendEmail } from "../../../lib/serverEmail.js";
import { isSalonMemberRequest } from "../../../lib/serverAuth.js";
import { NextResponse } from "next/server";

const MAX_RECIPIENTS = 50;

// Only signed-in salon members may send email through the salon's Resend
// account. Previously this was an open relay: anyone could send arbitrary
// HTML to any address from the salon's sender domain.
export async function POST(request) {
  if (!isSalonMemberRequest(request)) return NextResponse.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  const { to, subject, html, text = "", includeOwner = false } = await request.json().catch(() => ({}));
  if (!to || typeof subject !== "string" || typeof html !== "string" || !subject || !html) return NextResponse.json({ ok: false, error: "Missing email fields" }, { status: 400 });
  const recipients = [...(Array.isArray(to) ? to : [to]), ...(includeOwner ? [process.env.OWNER_EMAIL] : [])].filter((value) => typeof value === "string" && value);
  if (recipients.length > MAX_RECIPIENTS) return NextResponse.json({ ok: false, error: "Too many recipients" }, { status: 400 });
  const settings = await salonSettings();
  const emailHtml = customerEmailLayout({ title: subject.slice(0, 300), content: html, settings });
  const result = await sendEmail({ to: recipients, subject: subject.slice(0, 300), html: emailHtml, text: typeof text === "string" ? text : "" });
  return NextResponse.json(result, { status: result.ok ? 200 : result.skipped ? 503 : result.status || 502 });
}
