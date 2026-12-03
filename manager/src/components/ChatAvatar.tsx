// Initials on a color picked from the name — Telegram profile photos would
// need a bot API round-trip per customer, initials are instant and stable.
const PALETTE = [
  "bg-hermes-100 text-hermes-700",
  "bg-sapphire-100 text-sapphire-700",
  "bg-emerald-100 text-emerald-700",
  "bg-amber-100 text-amber-800",
  "bg-violet-100 text-violet-700",
  "bg-rose-100 text-rose-700",
];

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export default function ChatAvatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const color = PALETTE[hash % PALETTE.length];
  const box = size === "sm" ? "h-9 w-9 text-xs" : "h-11 w-11 text-sm";
  return <span className={`flex flex-none items-center justify-center rounded-full font-semibold ${box} ${color}`}>{initials(name)}</span>;
}

// "14:05" today, "вчера", otherwise "3 дек" — the chat-list convention.
export function formatChatTime(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  const now = new Date();
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (sameDay(date, now)) return date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return "вчера";
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "");
}
