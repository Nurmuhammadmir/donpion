import crypto from "crypto";
import { fiscalSettings, receiptLines, vatIncluded } from "./fiscal.js";

// Click's Merchant API, not the Shop API that Prepare/Complete belong to.
// Spec: docs.click.uz/merchant-api/fiscalization.
const SUBMIT_URL = "https://api.click.uz/v2/merchant/payment/ofd_data/submit_items";

// Whether a paid Click order can get its receipt: the fiscal codes, the TIN,
// and the Merchant API user that signs the request.
export function clickReceiptReady() {
  const settings = fiscalSettings();
  return Boolean(
    settings?.tin &&
      process.env.CLICK_MERCHANT_USER_ID?.trim() &&
      process.env.CLICK_SECRET_KEY &&
      process.env.CLICK_SERVICE_ID
  );
}

// Merchant API requests are signed with the service's secret key:
// "merchant_user_id:sha1(timestamp + secret_key):timestamp", timestamp in
// Unix seconds.
function authHeader() {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = crypto.createHash("sha1").update(`${timestamp}${process.env.CLICK_SECRET_KEY}`).digest("hex");
  return `${process.env.CLICK_MERCHANT_USER_ID.trim()}:${digest}:${timestamp}`;
}

// Hands Click the receipt lines of a paid order, so Click fiscalizes the
// receipt and shows it in the buyer's app. paymentId is the click_paydoc_id
// from the Shop API request. Call only when clickReceiptReady(). Never
// throws: resolves to { ok: true } or { ok: false, error }.
export async function submitClickReceipt(order, paymentId) {
  const settings = fiscalSettings();
  const lines = receiptLines(order);
  const body = {
    service_id: Number(process.env.CLICK_SERVICE_ID),
    payment_id: Number(paymentId),
    items: lines.map((line) => {
      const sum = line.price * line.count;
      return {
        Name: line.title,
        SPIC: settings.ikpu,
        PackageCode: settings.packageCode,
        GoodPrice: line.price,
        Price: sum,
        Amount: line.count,
        Discount: line.discount,
        VAT: vatIncluded(sum - line.discount, settings.vatPercent),
        VATPercent: settings.vatPercent,
        CommissionInfo: { TIN: settings.tin },
      };
    }),
    received_ecash: lines.reduce((paid, line) => paid + line.price * line.count - line.discount, 0),
    received_cash: 0,
    received_card: 0,
  };

  try {
    console.log("[click-fiscal] →", JSON.stringify(body));
    const res = await fetch(SUBMIT_URL, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", Auth: authHeader() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => null);
    console.log("[click-fiscal] ←", res.status, JSON.stringify(data));
    if (data?.error_code === 0) return { ok: true };
    return { ok: false, error: data?.error_note || `HTTP ${res.status}` };
  } catch (err) {
    console.error("[click-fiscal] request failed:", err.message);
    return { ok: false, error: err.message };
  }
}
