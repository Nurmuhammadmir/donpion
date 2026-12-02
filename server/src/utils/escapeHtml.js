// Telegram's parse_mode "HTML" rejects the whole message (so the alert is
// silently lost) if customer-typed text contains a bare <, > or &.
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
