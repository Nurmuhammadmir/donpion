import { useCallback, useEffect, useState } from "react";
import { Check, Send } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { createTelegramLink } from "@/lib/api";
import { insideTelegram } from "@/lib/telegram";

type LinkState = { status: "idle" | "loading" | "error" } | { status: "ready"; url: string };

// Two steps on purpose: the link is fetched first and only then shown as a
// real <a>, which the manager taps — a window.open() after an await gets
// eaten by popup blockers (Safari in particular).
function useTelegramLink() {
  const { manager, refresh } = useAuth();
  const [state, setState] = useState<LinkState>({ status: "idle" });
  const count = manager?.telegramChatCount ?? 0;

  const prepare = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const { url } = await createTelegramLink();
      setState({ status: "ready", url });
    } catch {
      setState({ status: "error" });
    }
  }, []);

  // Linking completes inside Telegram, not here — re-check on return.
  useEffect(() => {
    if (state.status !== "ready") return;
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [state.status, refresh]);

  useEffect(() => setState({ status: "idle" }), [count]);

  return { state, prepare, count };
}

export function TelegramSidebarItem() {
  const { state, prepare, count } = useTelegramLink();

  if (state.status === "ready") {
    return (
      <div className="px-3 py-2">
        <a
          href={state.url}
          target="_blank"
          rel="noreferrer"
          className="flex items-center gap-3 rounded-md bg-sapphire-50 px-3 py-2.5 text-sm font-medium text-sapphire-700 transition-colors hover:bg-sapphire-100"
        >
          <Send className="h-[18px] w-[18px] flex-none" />
          Открыть Telegram
        </a>
        <p className="mt-1.5 px-1 text-[11px] leading-snug text-graphite">
          Нажмите «Старт» в боте — ссылка действует 15 минут.
        </p>
      </div>
    );
  }

  if (count > 0) {
    return (
      <div className="px-3 py-2.5">
        <div className="flex items-center gap-3 text-sm font-medium text-ink">
          <Check className="h-[18px] w-[18px] flex-none text-sapphire-600" />
          Telegram подключён
        </div>
        {!insideTelegram && (
          <button
            type="button"
            onClick={prepare}
            disabled={state.status === "loading"}
            className="ml-[30px] mt-1 text-xs text-graphite underline-offset-2 hover:text-ink hover:underline"
          >
            {state.status === "loading" ? "Создаём ссылку…" : "Подключить ещё телефон"}
          </button>
        )}
      </div>
    );
  }

  // Inside the Mini App the chat links itself (AuthContext) — nothing to press.
  if (insideTelegram) return null;

  return (
    <button
      type="button"
      onClick={prepare}
      disabled={state.status === "loading"}
      className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium text-graphite transition-colors hover:bg-sapphire-50 hover:text-sapphire-700"
    >
      <Send className="h-[18px] w-[18px] flex-none" />
      {state.status === "loading" ? "Создаём ссылку…" : state.status === "error" ? "Не удалось — ещё раз" : "Подключить Telegram"}
    </button>
  );
}

export function TelegramHeaderChip() {
  const { state, prepare, count } = useTelegramLink();
  if (insideTelegram || count > 0) return null;

  if (state.status === "ready") {
    return (
      <a
        href={state.url}
        target="_blank"
        rel="noreferrer"
        className="flex items-center gap-1 rounded-full bg-sapphire-50 px-2.5 py-1 text-[11px] font-medium text-sapphire-700"
      >
        <Send className="h-3.5 w-3.5" />
        Открыть
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={prepare}
      disabled={state.status === "loading"}
      className="flex items-center gap-1 rounded-full border border-hairline px-2.5 py-1 text-[11px] font-medium text-graphite"
    >
      <Send className="h-3.5 w-3.5" />
      {state.status === "loading" ? "…" : "Telegram"}
    </button>
  );
}
