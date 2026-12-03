import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { MessageCircle } from "lucide-react";
import ChatAvatar, { formatChatTime } from "@/components/ChatAvatar";
import { getChats } from "@/lib/api";
import type { ChatList, Conversation } from "@/lib/types";

// A new customer message should show up without anyone reaching for
// refresh — but this list is cheap, a chat page polls much faster.
const REFRESH_MS = 15_000;

type Filter = "all" | "free" | "mine";

export default function Chats() {
  const [filter, setFilter] = useState<Filter>("all");
  const [data, setData] = useState<ChatList | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    getChats(filter === "all" ? undefined : filter)
      .then((list) => {
        setData(list);
        setFailed(false);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  }, [filter]);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const account = data?.accounts[0];
  const pills: { key: Filter; label: string }[] = [
    { key: "all", label: "Все" },
    { key: "free", label: data?.counts.free ? `Свободные · ${data.counts.free}` : "Свободные" },
    { key: "mine", label: data?.counts.mine ? `Мои · ${data.counts.mine}` : "Мои" },
  ];

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="font-display text-xl font-semibold text-ink">Чаты</h1>
      <p className="mb-4 mt-1 text-sm text-graphite">
        {account ? (
          <>
            Переписка с клиентами в Telegram магазина{account.username ? ` (@${account.username})` : ""}. Кто первым нажал «Беру» или
            ответил — тот и ведёт клиента.
          </>
        ) : (
          "Переписка с клиентами в Telegram магазина — прямо отсюда."
        )}
      </p>

      {data && !data.connected && (
        <div className="card mb-4 border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {data.items.length
            ? "Telegram магазина сейчас отключён от бота — новые сообщения не приходят, ответить можно только из приложения Telegram. Сообщите администратору."
            : "Telegram магазина ещё не подключён. Его подключает администратор: Админка → Менеджеры → Telegram магазина."}
        </div>
      )}

      <div className="mb-4 flex gap-2 overflow-x-auto no-scrollbar">
        {pills.map((pill) => (
          <button key={pill.key} type="button" onClick={() => setFilter(pill.key)} className="pill flex-none" data-active={filter === pill.key}>
            {pill.label}
          </button>
        ))}
      </div>

      {loading && !data && <p className="card text-sm text-graphite">Загрузка…</p>}
      {failed && !data && <p className="card text-sm text-hermes-600">Не удалось загрузить чаты — проверьте интернет.</p>}
      {data && data.items.length === 0 && (data.connected || filter !== "all") && (
        <div className="card flex flex-col items-center px-6 py-10 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-hermes-50 text-hermes-600">
            <MessageCircle className="h-6 w-6" />
          </span>
          <p className="mt-3 text-sm text-graphite">
            {filter === "free"
              ? "Свободных чатов нет — все разобраны."
              : filter === "mine"
                ? "У вас пока нет чатов. Ответьте клиенту или нажмите «Беру»."
                : "Пока никто не писал. Как только клиент напишет в Telegram магазина, чат появится здесь."}
          </p>
        </div>
      )}

      <ul className="space-y-2">
        {data?.items.map((c) => (
          <ChatRow key={c._id} conversation={c} />
        ))}
      </ul>
    </div>
  );
}

function ChatRow({ conversation: c }: { conversation: Conversation }) {
  const free = !c.assignedTo;
  const status = free
    ? { text: "Свободен", className: "bg-hermes-50 text-hermes-700" }
    : c.isMine
      ? { text: "Ваш", className: "bg-emerald-50 text-emerald-700" }
      : { text: `Ведёт ${c.assignedName || "коллега"}`, className: "bg-sapphire-50 text-sapphire-700" };

  return (
    <li>
      <Link
        to={`/chats/${c._id}`}
        className={`card flex items-center gap-3 p-3.5 transition-colors hover:border-hermes-300 sm:p-4 ${
          free && c.waitingCount > 0 ? "ring-1 ring-hermes-300" : ""
        }`}
      >
        <ChatAvatar name={c.name} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-semibold text-ink">
              {c.name}
              {c.username && <span className="ml-1.5 font-normal text-graphite">@{c.username}</span>}
            </span>
            <span className="flex-none text-xs text-graphite">{formatChatTime(c.lastMessageAt)}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-2">
            <p className={`min-w-0 flex-1 truncate text-sm ${c.waitingCount > 0 ? "font-medium text-ink" : "text-graphite"}`}>
              {c.lastDirection === "out" && <span className="text-graphite">Вы: </span>}
              {c.lastMessageText}
            </p>
            {c.waitingCount > 0 && (
              <span className="flex h-5 min-w-[20px] flex-none items-center justify-center rounded-full bg-hermes-500 px-1.5 text-[11px] font-semibold text-white">
                {c.waitingCount}
              </span>
            )}
          </div>
          <span className={`mt-1.5 inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${status.className}`}>{status.text}</span>
        </div>
      </Link>
    </li>
  );
}
