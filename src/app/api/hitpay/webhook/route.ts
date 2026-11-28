// HitPay calls this when a payment completes. Only acts after the signature checks out.
import { NextResponse } from "next/server";
import { formatPrice } from "@/lib/catalogue";
import { SHOP_EMAIL, esc, sendEmail } from "@/lib/email";
import { getPaymentRequest, validFormHmac, validSignature } from "@/lib/hitpay";

export async function POST(req: Request) {
  const raw = await req.text();
  let id = "";
  if (req.headers.get("hitpay-signature")) {
    if (!validSignature(raw, req.headers.get("hitpay-signature"))) { console.error("webhook: bad signature"); return NextResponse.json({ error: "bad signature" }, { status: 401 }); }
    const body = JSON.parse(raw || "{}");
    id = String(body.payment_request?.id ?? body.payment_request_id ?? body.id ?? "");
  } else {
    const form = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;
    if (!validFormHmac(form)) { console.error("webhook: bad hmac"); return NextResponse.json({ error: "bad signature" }, { status: 401 }); }
    id = String(form.payment_request_id ?? "");
  }
  const pr = await getPaymentRequest(id);
  if (!pr || pr.status !== "completed") return NextResponse.json({ ok: true });
  const total = formatPrice(Math.round(Number(pr.amount) * 100)), ref = esc(pr.reference_number ?? pr.id);
  await sendEmail({ to: [SHOP_EMAIL], subject: `[Order ${ref}] PAID ${total}`, html: `<p>✅ HitPay confirmed payment of <b>${total}</b> for order <b>${ref}</b> from ${esc(pr.name ?? "")} (${esc(pr.email ?? "")}).</p><p><b>Delivery details:</b> ${esc(pr.purpose ?? "-")}</p><p>Items are in the "Awaiting payment" email with the same order number.</p>` }).catch((e) => console.error("webhook: shop email FAILED", ref, String(e)));
  console.log("webhook: paid", ref, total);
  // Tell Atlas (AI HQ): Team Chat message now, and in the 9am WhatsApp brief.
  if (process.env.ORDERS_SECRET) await fetch(process.env.HQ_ORDERS_URL ?? "https://ai-headquarters-lemon.vercel.app/api/orders", {
    method: "POST", headers: { authorization: `Bearer ${process.env.ORDERS_SECRET}`, "content-type": "application/json" },
    body: JSON.stringify({ ref: pr.reference_number ?? pr.id, total, name: pr.name ?? "", details: pr.purpose ?? "" }), signal: AbortSignal.timeout(8000),
  }).then((r) => { if (!r.ok) console.error("webhook: Atlas notify failed", r.status); }).catch((e) => console.error("webhook: Atlas notify failed", String(e)));
  if (pr.email) await sendEmail({
    to: [pr.email], reply_to: SHOP_EMAIL, subject: `Your Ace Asia Pet Care order ${ref} is confirmed 🐾`,
    html: `<p>Hi ${esc(pr.name ?? "there")},</p><p>Thank you for your order! We've received your payment of <b>${total}</b> for order <b>${ref}</b>.</p><p>We deliver within Singapore in 3–5 business days. If no one is home, we'll leave your parcel at the doorstep.</p><p>Questions? Just reply to this email.</p><p>Warm regards,<br>Ace Asia Pet Care</p>`,
  }).catch((e) => console.error("webhook: customer email FAILED", ref, String(e)));
  return NextResponse.json({ ok: true });
}
