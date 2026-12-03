export interface Branch {
  _id: string;
  name: string;
  address: string;
  phone: string;
  workingHours: string;
  isActive: boolean;
  isMain: boolean;
}

export type FlowerType = "flower" | "greenery" | "packaging" | "ribbon" | "basket";

export const FLOWER_TYPE_LABELS: Record<FlowerType, string> = {
  flower: "Цветок",
  greenery: "Зелень",
  packaging: "Упаковка",
  ribbon: "Лента",
  basket: "Корзина/коробка",
};

export interface Flower {
  _id: string;
  name: string;
  category: { _id: string; name: string } | string | null;
  type: FlowerType;
  stock: number;
  costPrice: number;
  unit: string;
  isActive: boolean;
}

export interface Product {
  _id: string;
  name: string;
  slug: string;
  kind: "bouquet" | "addon";
  price: number;
  stock: number;
  images: string[];
  isActive: boolean;
}

export interface WarehouseItem {
  _id: string;
  name: string;
  slug: string;
  category: { _id: string; name: string } | null;
  stock: number;
  costPrice: number;
  isActive: boolean;
  image: string;
  lowStock: boolean;
}

export interface WarehouseOverview {
  threshold: number;
  totalValue: number;
  items: WarehouseItem[];
}

export interface OrderItem {
  name: string;
  slug: string;
  image: string;
  price: number;
  quantity: number;
}

export interface Order {
  _id: string;
  orderNumber: string;
  customer: {
    name: string;
    phone: string;
    address?: string;
  };
  items: OrderItem[];
  source: "online" | "pos";
  totalAmount: number;
  status: "new" | "confirmed" | "delivering" | "completed" | "cancelled";
  createdAt: string;
}

export const ORDER_STATUS_LABELS: Record<Order["status"], string> = {
  new: "Новый",
  confirmed: "Подтверждён",
  delivering: "Доставляется",
  completed: "Завершён",
  cancelled: "Отменён",
};

// Лиды — заявки с сайта и из Instagram (server/src/models/Lead.js).
// Неподтверждённые заказы (status:"new") показываются на той же странице
// рядом, но это отдельный тип (см. Order выше) — не Lead.
export type LeadChannel = "site_form" | "instagram";
export type LeadStatus = "new" | "contacted" | "closed";

export interface LeadMessage {
  text: string;
  at: string;
}

export interface Lead {
  _id: string;
  channel: LeadChannel;
  name: string;
  phone: string;
  message: string;
  messages: LeadMessage[];
  instagramUserId: string;
  instagramUsername: string;
  status: LeadStatus;
  // Leads are shared: whoever taps «Беру» first owns it (Manager id), with
  // their name as of that moment. null = free for anyone. The server masks
  // `phone` ("+998 90 •••-••-67") unless the lead is yours.
  assignedTo: string | null;
  assignedName: string;
  assignedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  new: "Свободна",
  contacted: "В работе",
  closed: "Закрыта",
};

export const LEAD_CHANNEL_LABELS: Record<LeadChannel, string> = {
  site_form: "Сайт",
  instagram: "Instagram",
};

// Чаты — переписка клиентов с Telegram-аккаунтом магазина (Telegram
// Business, server/src/utils/telegramBusiness.js). Общие, как лиды: кто
// нажал «Беру» или ответил первым, тот и ведёт.
export interface Conversation {
  _id: string;
  chatId: string;
  name: string;
  username: string;
  lastMessageAt: string | null;
  lastMessageText: string;
  lastDirection: "in" | "out";
  // Customer messages since the last answer.
  waitingCount: number;
  assignedTo: string | null;
  assignedName: string;
  assignedAt: string | null;
  isMine: boolean;
  // Why answering from the panel is impossible right now (Telegram's
  // 24-hour rule, the bot switched off…), or null.
  replyBlocker: string | null;
  replyWindowEndsAt: string | null;
  account: { name: string; username: string } | null;
  createdAt: string;
}

export type ChatMediaKind =
  | "photo"
  | "video"
  | "animation"
  | "video_note"
  | "voice"
  | "audio"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "other";

export interface ChatMedia {
  kind: ChatMediaKind;
  label: string;
  hasFile: boolean;
  fileName?: string;
  mimeType?: string;
  duration?: number | null;
  emoji?: string;
  latitude?: number | null;
  longitude?: number | null;
  phone?: string;
  contactName?: string;
}

export interface ChatMessage {
  _id: string;
  // Telegram's id — also the chat's order.
  messageId: number;
  direction: "in" | "out";
  text: string;
  media: ChatMedia | null;
  // Outgoing only: the manager who answered from the panel; "" = typed in
  // the shop's Telegram app itself.
  sentByName: string;
  fromPanel: boolean;
  date: string;
  editedAt: string | null;
  deletedAt: string | null;
  updatedAt: string;
}

export interface ChatList {
  connected: boolean;
  accounts: { name: string; username: string; canReply: boolean }[];
  counts: { free: number; mine: number };
  items: Conversation[];
}

export interface ChatSummary {
  connected: boolean;
  free: number;
  mineWaiting: number;
}
