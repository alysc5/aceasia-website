// Builds the order from the real catalogue (never trusts browser prices), creates a HitPay payment, emails the shop.
import { NextResponse } from "next/server";
import { PRODUCTS, deliveryFor, formatPrice, niceName } from "@/lib/catalogue";
import { SHOP_EMAIL, esc, sendEmail } from "@/lib/email";
import { createPaymentRequest } from "@/lib/hitpay";
import { getOutOfStock } from "@/lib/stock";
import { discountCents, findPromo } from "@/lib/promo";

const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);

export async function POST(req: Request) {
  if (!process.env.HITPAY_API_KEY) return NextResponse.json({ error: "Online payment isn't switched on yet." }, { status: 503 });
  const b = await req.json().catch(() => ({})) as Record<string, unknown>;
  const name = clean(b.name, 100), email = clean(b.email, 200), phone = clean(b.phone, 30);
  const address = clean(b.address, 200), unit = clean(b.unit, 40), postal = clean(b.postal, 6), notes = clean(b.notes, 300);
  if (!name || !phone || !address || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return NextResponse.json({ error: "Please fill in your name, email, phone and address." }, { status: 400 });
  if (!/^\d{6}$/.test(postal)) return NextResponse.json({ error: "Please enter a 6-digit Singapore postal code." }, { status: 400 });

  const oos = new Set(await getOutOfStock());
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 50).map((l) => {
    const p = PRODUCTS.find((x) => x.id === String((l as { id?: unknown }).id));
    const qty = Math.max(1, Math.min(99, Math.floor(Number((l as { qty?: unknown }).qty) || 0)));
    return p && p.priceCents != null && p.available !== false && !oos.has(p.id) ? { p, qty } : null;
  }).filter((x) => x !== null);
  if (!lines.length) return NextResponse.json({ error: "Your bag is empty, or the items are now out of stock." }, { status: 400 });
  if (lines.length < (Array.isArray(b.lines) ? b.lines.length : 0)) return NextResponse.json({ error: "Sorry, something in your bag just went out of stock. Please check your bag." }, { status: 409 });

  const subtotal = lines.reduce((s, { p, qty }) => s + p.priceCents! * qty, 0);
  const rawCode = clean(b.code, 30);
  const promo = rawCode ? findPromo(rawCode) : null;
  if (rawCode && !promo) return NextResponse.json({ error: "That discount code isn't valid or has ended." }, { status: 400 });
  const discount = promo ? discountCents(subtotal, promo.percent) : 0;
  const delivery = deliveryFor(subtotal), total = subtotal - discount + delivery;
  const ref = `AA-${Date.now().toString(36).toUpperCase()}`;
  const origin = new URL(req.url).origin;

  let pr;
  try {
    pr = await createPaymentRequest({
      amount: (total / 100).toFixed(2), currency: "SGD", email, name, phone,
      // Customer details also go into HitPay, so every paid order shows them even if an email fails.
      // Itemised order + customer details, so HitPay shows everything needed to pack and deliver (HitPay limit 255 characters).
      purpose: `${ref} | ${lines.map(({ p, qty }) => `${qty}x ${p.id}`).join(", ")} | items ${formatPrice(subtotal)}${promo ? ` - ${promo.code} ${formatPrice(discount)}` : ""} + delivery ${delivery ? formatPrice(delivery) : "free"} | ${name} ${phone} | ${address}${unit ? " " + unit : ""} S${postal}`.slice(0, 255), reference_number: ref,
      redirect_url: `${origin}/checkout/result`,
      // Without this HitPay never tells the site the order was paid (no PAID email, no customer confirmation).
      webhook: `${origin}/api/hitpay/webhook`,
    });
  } catch (e) {
    console.error("checkout: hitpay failed", ref, String(e));
    return NextResponse.json({ error: "We couldn't start the payment. Please try again." }, { status: 502 });
  }

  const rows = lines.map(({ p, qty }) => `<tr><td>${esc(niceName(p.name))}<br><small>Stock sheet id: ${esc(p.id)}</small></td><td>${qty}</td><td>${formatPrice(p.priceCents! * qty)}</td></tr>`).join("");
  await sendEmail({
    to: [SHOP_EMAIL], reply_to: email, subject: `[Order ${ref}] Awaiting payment: ${formatPrice(total)}`,
    html: `<p><b>Order ${ref}</b> was started. A second email follows once HitPay confirms payment.</p>
<p><b>Customer:</b> ${esc(name)}<br><b>Email:</b> ${esc(email)}<br><b>Phone:</b> ${esc(phone)}<br><b>Address:</b> ${esc(address)}${unit ? `, ${esc(unit)}` : ""}, Singapore ${esc(postal)}<br><b>Notes:</b> ${esc(notes || "-")}</p>
<table cellpadding="6" border="1" style="border-collapse:collapse"><tr><th>Item</th><th>Qty</th><th>Amount</th></tr>${rows}</table>
<p>Subtotal ${formatPrice(subtotal)}${promo ? ` · Code ${esc(promo.code)} (${promo.percent}% off) -${formatPrice(discount)}` : ""} · Delivery ${delivery ? formatPrice(delivery) : "Free"} · <b>Total ${formatPrice(total)}</b></p><p>HitPay payment ID: ${esc(pr.id)}</p>`,
  }).catch((e) => console.error("checkout: shop email FAILED", ref, String(e)));
  console.log("checkout: order started", ref, formatPrice(total));

  return NextResponse.json({ url: pr.url });
}
