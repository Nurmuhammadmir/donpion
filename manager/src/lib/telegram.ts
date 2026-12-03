interface TelegramWebApp {
  initData: string;
  ready(): void;
  expand(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  openLink?(url: string): void;
}

export const telegramWebApp = (window as unknown as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;

// telegram-web-app.js defines WebApp in any tab — only a non-empty initData
// means the panel is really running inside Telegram.
export const telegramInitData = telegramWebApp?.initData || "";
export const insideTelegram = telegramInitData !== "";

// Inside the Mini App a plain target=_blank link can be swallowed by the
// WebView — Telegram's own openLink hands it to the real browser.
export function openExternal(url: string) {
  if (insideTelegram && telegramWebApp?.openLink) telegramWebApp.openLink(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}
