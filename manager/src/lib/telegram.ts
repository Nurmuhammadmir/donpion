interface TelegramWebApp {
  initData: string;
  ready(): void;
  expand(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
}

export const telegramWebApp = (window as unknown as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;

// telegram-web-app.js defines WebApp in any tab — only a non-empty initData
// means the panel is really running inside Telegram.
export const telegramInitData = telegramWebApp?.initData || "";
export const insideTelegram = telegramInitData !== "";
