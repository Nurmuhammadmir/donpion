import { somToTiyin } from "./payme.js";

// Online payments get their fiscal receipt (чек) from Payme and Click
// themselves, through their own virtual cash registers: we only hand over
// the receipt lines. Payme reads them from CheckPerformTransaction's
// `detail` (payme.controller.js), Click from a Merchant API call made after
// Complete (clickFiscal.js). The buyer then finds the receipt in their Payme
// or Click app.

// The codes the tax office expects on every line, from .env: one IKPU for
// the whole shop (tasnif.soliq.uz, e.g. 00603001008000000 «Срезанные цветы»),
// its package code, the VAT rate, and the company's TIN (ИНН — Click wants
// it on each line). null until the first three are all set, so no receipt
// data ever goes out half-filled.
export function fiscalSettings() {
  const ikpu = process.env.FISCAL_IKPU?.trim();
  const packageCode = process.env.FISCAL_PACKAGE_CODE?.trim();
  const vat = process.env.FISCAL_VAT_PERCENT?.trim();
  if (!ikpu || !packageCode || !vat || !Number.isFinite(Number(vat))) return null;
  return { ikpu, packageCode, vatPercent: Number(vat), tin: process.env.FISCAL_TIN?.trim() || "" };
}

// Click caps a line's name at 63 characters; Payme documents no limit, so
// both get the same safe length.
const MAX_TITLE = 63;

// The order as receipt lines in tiyin that add up to exactly what's charged.
// The gap between the items and the order total (the «Пионы» points the
// customer spent) is spread over the lines as a discount, in proportion to
// each line's sum, and the rounding remainder goes to lines that still have
// room. If the items can't explain the total at all, the whole order becomes
// a single line.
export function receiptLines(order) {
  const total = somToTiyin(order.totalAmount);
  const lines = (order.items || []).map((item) => ({
    title: String(item.name || "").slice(0, MAX_TITLE),
    price: somToTiyin(item.price),
    count: item.quantity,
  }));
  const gross = lines.reduce((sum, line) => sum + line.price * line.count, 0);
  const discount = gross - total;

  if (!lines.length || gross <= 0 || discount < 0) {
    return [{ title: `Заказ ${order.orderNumber}`, price: total, count: 1, discount: 0 }];
  }

  // BigInt keeps discount × line sum exact even for large orders.
  let left = discount;
  for (const line of lines) {
    line.discount = Number((BigInt(discount) * BigInt(line.price * line.count)) / BigInt(gross));
    left -= line.discount;
  }
  for (const line of lines) {
    if (!left) break;
    const take = Math.min(line.price * line.count - line.discount, left);
    line.discount += take;
    left -= take;
  }
  return lines;
}

// The VAT inside a VAT-inclusive sum (Uzbek receipts list prices with VAT
// already in them), in tiyin.
export function vatIncluded(amount, vatPercent) {
  return vatPercent ? Math.round((amount * vatPercent) / (100 + vatPercent)) : 0;
}
