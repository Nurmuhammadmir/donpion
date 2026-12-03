const API_URL = import.meta.env.VITE_API_URL || "http://localhost:4100/api";
const TOKEN_KEY = "flower-shop-manager-token";

// Where uploaded product photos are actually served from (the server's
// /uploads static route) — derived from the API URL so there's only one
// place to change when deploying to a real domain. Same derivation as
// admin/src/lib/api.ts.
export const ASSET_ORIGIN = API_URL.replace(/\/api\/?$/, "");

export function resolveImageUrl(src: string): string {
  if (!src) return src;
  if (/^https?:\/\//i.test(src)) return src;
  return `${ASSET_ORIGIN}${src.startsWith("/") ? "" : "/"}${src}`;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// Same pattern as admin/src/lib/api.ts: any page's 401 (expired/invalid
// token, not just the one-time check on mount) runs this, AuthContext
// registers itself here so the token/state is cleared from one place.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  if (!res.ok) {
    if (res.status === 401) onUnauthorized?.();
    const body = await res.json().catch(() => ({ message: res.statusText }));
    throw new ApiError(body.message || "Request failed", res.status);
  }

  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

// ---- Typed convenience wrappers — the manager API surface --------------
// Every one of these hits a route mounted under /api/manager/... and
// forced to the logged-in manager's own branch server-side (see
// server/src/routes/manager.routes.js) — none of these take a branch/
// branchId param, on purpose: there is nothing for this app to pass.

import type {
  Branch,
  ChatList,
  ChatMessage,
  ChatSummary,
  Conversation,
  Flower,
  Lead,
  LeadStatus,
  Order,
  Product,
  WarehouseOverview,
} from "./types";

export function getBranches() {
  return api<Branch[]>("/branches");
}

export function getStockFlowers(search?: string) {
  const qs = search ? `?search=${encodeURIComponent(search)}` : "";
  return api<Flower[]>(`/manager/stock/flowers${qs}`);
}

export function getStockOverview() {
  return api<WarehouseOverview>("/manager/stock/overview");
}

export function searchManagerProducts(query: string) {
  const qs = query.trim() ? `?search=${encodeURIComponent(query.trim())}&limit=20` : "?limit=20";
  return api<{ items: Product[] }>(`/manager/products${qs}`);
}

export function getManagerOrders(params: { status?: string; limit?: number } = {}) {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  qs.set("limit", String(params.limit ?? 50));
  return api<{ items: Order[]; total: number }>(`/manager/orders?${qs.toString()}`);
}

// No branchId field here, deliberately — the server derives it from the
// logged-in manager's own account, never from the client.
export function createManagerSale(payload: {
  items: { productId: string; quantity: number }[];
  paymentMethod: "cash" | "card";
  customerName?: string;
  customerPhone?: string;
}) {
  return api<Order>("/manager/sell", { method: "POST", body: JSON.stringify(payload) });
}

export function getManagerLeads(params: { status?: string; channel?: string } = {}) {
  const qs = new URLSearchParams();
  if (params.status) qs.set("status", params.status);
  if (params.channel) qs.set("channel", params.channel);
  const query = qs.toString();
  return api<Lead[]>(`/manager/leads${query ? `?${query}` : ""}`);
}

// «Беру» — the first manager to call this owns the lead (409 for everyone
// after, with who took it). Returns the lead with the phone unmasked.
export function claimManagerLead(id: string) {
  return api<Lead>(`/manager/leads/${id}/claim`, { method: "POST" });
}

// Owner only: give the lead back to every manager.
export function releaseManagerLead(id: string) {
  return api<Lead>(`/manager/leads/${id}/release`, { method: "POST" });
}

// Owner only. Back to "new" (free) is releaseManagerLead, not a status.
export function updateManagerLeadStatus(id: string, status: Exclude<LeadStatus, "new">) {
  return api<Lead>(`/manager/leads/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
}

// ---- Чаты: the shop's Telegram account (Telegram Business) ------------

export function getChatsSummary() {
  return api<ChatSummary>("/manager/chats/summary");
}

export function getChats(filter?: "free" | "mine") {
  return api<ChatList>(`/manager/chats${filter ? `?filter=${filter}` : ""}`);
}

export function getChat(id: string) {
  return api<{ conversation: Conversation; messages: ChatMessage[]; hasMore: boolean; cursor: string }>(`/manager/chats/${id}`);
}

// Everything new, edited or deleted since the cursor the last call returned.
export function getChatChanges(id: string, after: string) {
  return api<{ conversation: Conversation; messages: ChatMessage[]; cursor: string }>(
    `/manager/chats/${id}/messages?after=${encodeURIComponent(after)}`
  );
}

export function getOlderChatMessages(id: string, beforeMessageId: number) {
  return api<{ messages: ChatMessage[]; hasMore: boolean }>(`/manager/chats/${id}/messages?before=${beforeMessageId}`);
}

export function claimChat(id: string) {
  return api<Conversation>(`/manager/chats/${id}/claim`, { method: "POST" });
}

export function releaseChat(id: string) {
  return api<Conversation>(`/manager/chats/${id}/release`, { method: "POST" });
}

// Answering a free chat takes it (409 if someone else got there first).
export function sendChatMessage(id: string, text: string) {
  return api<{ message: ChatMessage | null; conversation: Conversation }>(`/manager/chats/${id}/messages`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
}

export function sendChatProduct(id: string, productId: string) {
  return api<{ message: ChatMessage | null; conversation: Conversation }>(`/manager/chats/${id}/product`, {
    method: "POST",
    body: JSON.stringify({ productId }),
  });
}

// A customer's photo/voice/file — needs the auth header, so it can't be a
// plain <img src>: fetched as a blob and shown through an object URL.
export async function fetchChatFile(id: string, messageId: number): Promise<Blob> {
  const token = getToken();
  const res = await fetch(`${API_URL}/manager/chats/${id}/files/${messageId}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    if (res.status === 401) onUnauthorized?.();
    const body = await res.json().catch(() => ({ message: res.statusText }));
    throw new ApiError(body.message || "Не удалось загрузить файл", res.status);
  }
  return res.blob();
}

// One-time t.me deep link (15 min) for linking Telegram from a normal browser.
export function createTelegramLink() {
  return api<{ url: string }>("/manager/telegram/link", { method: "POST" });
}

// Inside the bot's Mini App: Telegram's signed initData links this chat directly.
export function linkTelegramWebApp(initData: string) {
  return api<{ telegramChatCount: number }>("/manager/telegram/webapp", {
    method: "POST",
    body: JSON.stringify({ initData }),
  });
}
