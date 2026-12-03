import mongoose from "mongoose";

// Whatever a message carries besides text. The file itself stays on
// Telegram's servers — the panel fetches it through the server's file proxy
// by fileId (GET /api/manager/chats/:id/files/:messageId).
const mediaSchema = new mongoose.Schema(
  {
    kind: {
      type: String,
      enum: ["photo", "video", "animation", "video_note", "voice", "audio", "document", "sticker", "location", "contact", "other"],
      required: true,
    },
    fileId: { type: String, default: "" },
    fileName: { type: String, default: "" },
    mimeType: { type: String, default: "" },
    duration: { type: Number, default: null },
    emoji: { type: String, default: "" },
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    phone: { type: String, default: "" },
    contactName: { type: String, default: "" },
  },
  { _id: false }
);

const telegramMessageSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: "TelegramConversation", required: true },
    // Telegram's message_id inside that private chat.
    messageId: { type: Number, required: true },
    direction: { type: String, enum: ["in", "out"], required: true },
    text: { type: String, default: "" },
    media: { type: mediaSchema, default: null },
    // Who answered from the panel. An outgoing message with no sender was
    // typed in the shop's Telegram app itself.
    sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "Manager", default: null },
    sentByName: { type: String, default: "" },
    date: { type: Date, required: true },
    editedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Also the chat's order: message_id only ever grows within a chat, while
// `date` has 1-second resolution (an album arrives as several messages in
// the same second), so paging and sorting go by messageId, not by date.
telegramMessageSchema.index({ conversation: 1, messageId: 1 }, { unique: true });
// The panel polls "what changed since…" — new, edited and deleted alike.
telegramMessageSchema.index({ conversation: 1, updatedAt: 1 });

export default mongoose.model("TelegramMessage", telegramMessageSchema);
