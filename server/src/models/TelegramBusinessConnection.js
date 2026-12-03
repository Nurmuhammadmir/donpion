import mongoose from "mongoose";

// The shop's own Telegram account (Telegram Premium → Settings → Telegram
// Business → Chatbots) with @donpionmanagerbot connected to it: customers
// write to that account as usual, managers read and answer them from the
// panel, and the answers go out from that same account.
//
// Telegram lets ANY Premium user connect any public bot, so a connection
// only starts feeding the managers' inbox once it's approved — by an admin
// in the panel, or automatically when it's the owner's own account (see
// utils/telegramBusiness.js). Until then its messages aren't even stored.
const telegramBusinessConnectionSchema = new mongoose.Schema(
  {
    // business_connection.id — what every send on its behalf must carry.
    connectionId: { type: String, required: true, unique: true },
    // The business account itself (its Telegram user id) and the private
    // chat the bot can use to talk to that account's owner.
    telegramUserId: { type: String, required: true },
    userChatId: { type: String, default: "" },
    name: { type: String, default: "" },
    username: { type: String, default: "" },
    // Mirrors Telegram: false once the bot is removed/paused there.
    isEnabled: { type: Boolean, default: true },
    // Rights the account granted the bot (business_connection.rights).
    canReply: { type: Boolean, default: false },
    canRead: { type: Boolean, default: false },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
    decidedBy: { type: String, default: "" },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

telegramBusinessConnectionSchema.index({ telegramUserId: 1 });

export default mongoose.model("TelegramBusinessConnection", telegramBusinessConnectionSchema);
