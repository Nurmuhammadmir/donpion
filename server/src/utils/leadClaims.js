import mongoose from "mongoose";
import Lead from "../models/Lead.js";

// Leads are shared by every manager (see models/Lead.js): whoever taps
// «Беру» first owns the lead. Every ownership change here is ONE conditional
// findOneAndUpdate, so when two managers tap at the same moment — in the
// panel, in Telegram, or one in each — exactly one of them wins.
//
// Deliberately imports no Telegram code: both the HTTP controllers and the
// bot call into this, and announcing the result is the caller's job.

// "Free" = nobody holds it and it isn't closed. `assignedTo: null` also
// matches leads saved before the field existed.
export const FREE_LEAD_FILTER = { assignedTo: null, status: { $ne: "closed" } };

export function isLeadOwner(lead, manager) {
  return Boolean(lead?.assignedTo) && String(lead.assignedTo) === String(manager._id);
}

// → { outcome: "claimed" | "already_yours" | "taken" | "closed" | "not_found", lead? }
export async function claimLead(leadId, manager) {
  if (!mongoose.isValidObjectId(leadId)) return { outcome: "not_found" };

  const lead = await Lead.findOneAndUpdate(
    { _id: leadId, ...FREE_LEAD_FILTER },
    { $set: { assignedTo: manager._id, assignedName: manager.name, assignedAt: new Date(), status: "contacted" } },
    { new: true }
  );
  if (lead) return { outcome: "claimed", lead };

  const current = await Lead.findById(leadId);
  if (!current) return { outcome: "not_found" };
  if (isLeadOwner(current, manager)) return { outcome: "already_yours", lead: current };
  if (current.assignedTo) return { outcome: "taken", lead: current };
  return { outcome: "closed", lead: current };
}

// Back to the shared pool — only ever by whoever holds it. Null if they don't.
export function releaseLead(leadId, manager) {
  if (!mongoose.isValidObjectId(leadId)) return Promise.resolve(null);
  return Lead.findOneAndUpdate(
    { _id: leadId, assignedTo: manager._id },
    { $set: { assignedTo: null, assignedName: "", assignedAt: null, status: "new" } },
    { new: true }
  );
}

// Hides everything but the operator code and the last two digits —
// "+998 90 123-45-67" → "+998 90 •••-••-67". Enough to recognise a repeat
// customer, not enough to call before claiming: otherwise two managers
// could both ring the same person and «кто быстрее» would mean nothing.
export function maskPhone(phone) {
  const text = String(phone || "");
  const digits = text.replace(/\D/g, "");
  if (!digits) return text;
  if (digits.length <= 4) return text.replace(/\d/g, "•");
  const keepHead = digits.startsWith("998") && digits.length >= 11 ? 5 : 2;
  let seen = 0;
  return text.replace(/\d/g, (digit) => {
    seen += 1;
    return seen <= keepHead || seen > digits.length - 2 ? digit : "•";
  });
}
