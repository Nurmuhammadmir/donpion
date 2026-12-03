import mongoose from "mongoose";

const alertSchema = new mongoose.Schema(
  { chatId: { type: String, required: true }, messageId: { type: Number, required: true } },
  { _id: false }
);

// One customer's private chat with the shop's Telegram Business account,
// as seen by the managers' inbox. Shared like leads: free until someone
// takes it (or simply answers first), then only that manager replies.
const telegramConversationSchema = new mongoose.Schema(
  {
    // Keyed by the business ACCOUNT, not the connection: reconnecting the
    // bot gets a new connection id, and the history must stay one thread.
    accountId: { type: String, required: true },
    // The latest connection id this chat was seen on — the one to send with.
    connectionId: { type: String, required: true },
    // The customer's Telegram user id (= the private chat id).
    chatId: { type: String, required: true },
    firstName: { type: String, default: "" },
    lastName: { type: String, default: "" },
    username: { type: String, default: "" },

    lastMessageAt: { type: Date, default: null },
    lastMessageText: { type: String, default: "" },
    lastDirection: { type: String, enum: ["in", "out"], default: "in" },
    // Telegram lets a business bot answer only within 24h of the
    // customer's last message — this is what that window is measured from.
    lastIncomingAt: { type: Date, default: null },
    lastIncomingMessageId: { type: Number, default: null },
    // Highest incoming message already marked as read in Telegram.
    readMessageId: { type: Number, default: null },
    // Customer messages since the last answer (from the panel or the app).
    waitingCount: { type: Number, default: 0 },

    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "Manager", default: null },
    assignedName: { type: String, default: "" },
    assignedAt: { type: Date, default: null },

    // @donpionmanagerbot alerts about this chat — edited when it's taken.
    telegramAlerts: { type: [alertSchema], default: [] },
    // Last "a customer is waiting" broadcast / ping to the owner — both
    // throttled so a customer sending five messages isn't five alerts.
    alertedAt: { type: Date, default: null },
    ownerPingedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

telegramConversationSchema.index({ accountId: 1, chatId: 1 }, { unique: true });
telegramConversationSchema.index({ lastMessageAt: -1 });
telegramConversationSchema.index({ assignedTo: 1, lastMessageAt: -1 });

export default mongoose.model("TelegramConversation", telegramConversationSchema);
