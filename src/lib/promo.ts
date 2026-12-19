// Discount codes. Checked again on the server at checkout, so the browser can never invent a discount.
// Discount is on products only; the delivery fee is worked out from the full product total (before discount).
type Promo = { percent: number; endsBefore: string };
const PROMOS: Record<string, Promo> = {
  // Christmas special: 10% off products, last day 31 Dec 2026 (Singapore time).
  BLESSED10: { percent: 10, endsBefore: "2027-01-01T00:00:00+08:00" },
};

export function findPromo(code: unknown, now = new Date()) {
  const c = String(code ?? "").trim().toUpperCase();
  const p = PROMOS[c];
  if (!p || now >= new Date(p.endsBefore)) return null;
  return { code: c, percent: p.percent };
}

export const discountCents = (subtotal: number, percent: number) => Math.round((subtotal * percent) / 100);
