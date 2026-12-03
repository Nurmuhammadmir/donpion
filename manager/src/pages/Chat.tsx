import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, FileText, Flower2, Hand, Loader2, MapPin, Play, Search, Send, Undo2, UserRound, X } from "lucide-react";
import ChatAvatar from "@/components/ChatAvatar";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
  ApiError,
  claimChat,
  fetchChatFile,
  getChat,
  getChatChanges,
  getOlderChatMessages,
  releaseChat,
  resolveImageUrl,
  searchManagerProducts,
  sendChatMessage,
  sendChatProduct,
} from "@/lib/api";
import { openExternal } from "@/lib/telegram";
import type { ChatMessage, Conversation, Product } from "@/lib/types";

// A live conversation — the customer is typing on the other end, so this
// polls far more often than the chat list does.
const POLL_MS = 4000;
const NEAR_BOTTOM_PX = 120;

// New, edited and deleted messages all arrive the same way: by messageId.
// An edit to a message older than what's loaded is skipped (it would
// leave a gap) — "Показать ранние" fetches it fresh anyway.
function mergeMessages(current: ChatMessage[], incoming: ChatMessage[], complete: boolean) {
  if (!incoming.length) return current;
  const byId = new Map(current.map((m) => [m.messageId, m]));
  const oldest = current.length ? current[0].messageId : -Infinity;
  for (const m of incoming) {
    if (complete || byId.has(m.messageId) || m.messageId > oldest) byId.set(m.messageId, m);
  }
  return [...byId.values()].sort((a, b) => a.messageId - b.messageId);
}

function formatUZS(amount: number) {
  return `${new Intl.NumberFormat("ru-RU").format(Math.round(amount))} сум`;
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function formatDuration(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;
}

function dayLabel(iso: string) {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "Сегодня";
  if (date.toDateString() === yesterday.toDateString()) return "Вчера";
  return date.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
}

type Busy = null | "send" | "claim" | "release" | "product" | "older";

export default function Chat() {
  const { id = "" } = useParams();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [confirmRelease, setConfirmRelease] = useState(false);
  const [picking, setPicking] = useState(false);

  const cursor = useRef<string | null>(null);
  const hasMoreRef = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const nearBottom = useRef(true);
  // Set before a state change that should end with the view at the bottom
  // (first load, our own answer, a new message while already at the
  // bottom) — or, when older messages are prepended, on the same message.
  const stickToBottom = useRef(false);
  const keepAnchor = useRef<{ height: number; top: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    setConversation(null);
    setMessages([]);
    cursor.current = null;
    getChat(id)
      .then((res) => {
        if (cancelled) return;
        cursor.current = res.cursor;
        hasMoreRef.current = res.hasMore;
        stickToBottom.current = true;
        setConversation(res.conversation);
        setMessages(res.messages);
        setHasMore(res.hasMore);
        setState("ready");
      })
      .catch((err) => {
        if (!cancelled) setState(err instanceof ApiError && err.status === 404 ? "missing" : "error");
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const pollingNow = useRef(false);
  const refreshNow = useCallback(async () => {
    if (pollingNow.current || !cursor.current) return;
    pollingNow.current = true;
    try {
      const res = await getChatChanges(id, cursor.current);
      cursor.current = res.cursor;
      setConversation(res.conversation);
      if (res.messages.length) {
        if (nearBottom.current) stickToBottom.current = true;
        setMessages((prev) => mergeMessages(prev, res.messages, !hasMoreRef.current));
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setState("missing");
    } finally {
      pollingNow.current = false;
    }
  }, [id]);

  useEffect(() => {
    if (state !== "ready") return;
    const tick = () => {
      if (document.visibilityState === "visible") refreshNow();
    };
    const timer = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [state, refreshNow]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (keepAnchor.current) {
      el.scrollTop = el.scrollHeight - keepAnchor.current.height + keepAnchor.current.top;
      keepAnchor.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
      stickToBottom.current = false;
    }
  }, [messages]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  // Photos finish loading after the scroll — keep the view pinned to the
  // bottom if that's where the manager was.
  const onMediaLoad = useCallback(() => {
    const el = scroller.current;
    if (el && nearBottom.current) el.scrollTop = el.scrollHeight;
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (el) nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  };

  const fail = (err: unknown, fallback: string) => {
    setNotice({ tone: "error", text: err instanceof ApiError ? err.message : fallback });
    // Usually "someone else took it" — show the chat as it really is now.
    refreshNow();
  };

  const autoGrow = () => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  };

  useEffect(autoGrow, [draft]);

  const addOwn = (res: { message: ChatMessage | null; conversation: Conversation }) => {
    setConversation(res.conversation);
    if (res.message) {
      stickToBottom.current = true;
      setMessages((prev) => mergeMessages(prev, [res.message as ChatMessage], true));
    }
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setBusy("send");
    try {
      addOwn(await sendChatMessage(id, text));
      setDraft("");
    } catch (err) {
      fail(err, "Не удалось отправить — проверьте интернет");
    } finally {
      setBusy(null);
    }
  };

  // Enter sends on a computer (Shift+Enter = new line); on a phone the
  // keyboard's Enter stays a new line and the button sends.
  const finePointer = typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches;
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && finePointer && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const claim = async () => {
    setBusy("claim");
    try {
      setConversation(await claimChat(id));
      setNotice({ tone: "ok", text: "Чат ваш — ответьте клиенту" });
    } catch (err) {
      fail(err, "Не получилось — попробуйте ещё раз");
    } finally {
      setBusy(null);
    }
  };

  const release = async () => {
    setConfirmRelease(false);
    setBusy("release");
    try {
      setConversation(await releaseChat(id));
      setNotice({ tone: "ok", text: "Чат снова общий" });
    } catch (err) {
      fail(err, "Не получилось — попробуйте ещё раз");
    } finally {
      setBusy(null);
    }
  };

  const sendProduct = async (product: Product) => {
    setPicking(false);
    setBusy("product");
    try {
      addOwn(await sendChatProduct(id, product._id));
      setNotice({ tone: "ok", text: `«${product.name}» отправлен клиенту` });
    } catch (err) {
      fail(err, "Не удалось отправить букет");
    } finally {
      setBusy(null);
    }
  };

  const loadOlder = async () => {
    if (!messages.length || busy) return;
    setBusy("older");
    try {
      const res = await getOlderChatMessages(id, messages[0].messageId);
      const el = scroller.current;
      if (el) keepAnchor.current = { height: el.scrollHeight, top: el.scrollTop };
      hasMoreRef.current = res.hasMore;
      setHasMore(res.hasMore);
      setMessages((prev) => mergeMessages(prev, res.messages, true));
    } catch (err) {
      fail(err, "Не удалось загрузить ранние сообщения");
    } finally {
      setBusy(null);
    }
  };

  if (state === "missing" || state === "error") {
    return (
      <div className="mx-auto max-w-3xl">
        <Link to="/chats" className="pill">
          <ArrowLeft className="h-3.5 w-3.5" /> Все чаты
        </Link>
        <p className="card mt-4 text-sm text-graphite">
          {state === "missing"
            ? "Чат не найден — возможно, Telegram магазина отключили от панели."
            : "Не удалось открыть чат — проверьте интернет и попробуйте ещё раз."}
        </p>
      </div>
    );
  }

  const free = conversation ? !conversation.assignedTo : false;
  const mine = Boolean(conversation?.isMine);
  const blocker = !conversation
    ? null
    : conversation.assignedTo && !mine
      ? `Чат ведёт ${conversation.assignedName || "коллега"} — отвечает только он(а).`
      : conversation.replyBlocker;
  const windowEnds = conversation?.replyWindowEndsAt ? new Date(conversation.replyWindowEndsAt) : null;
  const windowClosingSoon = mine && !blocker && windowEnds && windowEnds.getTime() - Date.now() < 3 * 60 * 60 * 1000;

  return (
    <div className="mx-auto flex h-full max-w-3xl flex-col">
      {/* Header */}
      <div className="flex flex-none items-center gap-3 border-b border-hairline pb-3">
        <Link to="/chats" aria-label="Все чаты" className="-ml-2 flex h-9 w-9 flex-none items-center justify-center rounded-full text-graphite hover:bg-hermes-50 hover:text-ink">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        {conversation ? (
          <>
            <ChatAvatar name={conversation.name} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-ink">
                {conversation.name}
                {conversation.username && <span className="ml-1.5 font-normal text-graphite">@{conversation.username}</span>}
              </p>
              <p className="truncate text-xs text-graphite">
                {free ? "Свободен — ответьте или нажмите «Беру»" : mine ? "Ваш чат" : `Ведёт ${conversation.assignedName || "коллега"}`}
              </p>
            </div>
            {free && (
              <button type="button" onClick={claim} disabled={busy !== null} className="btn-primary flex-none !px-3 !py-2">
                <Hand className="h-4 w-4" />
                Беру
              </button>
            )}
            {mine && (
              <button type="button" onClick={() => setConfirmRelease(true)} disabled={busy !== null} className="pill flex-none">
                <Undo2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Вернуть в общие</span>
                <span className="sm:hidden">Вернуть</span>
              </button>
            )}
          </>
        ) : (
          <div className="h-9 flex-1 animate-pulse rounded-lg bg-hairline/60" />
        )}
      </div>

      {/* Messages */}
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain py-4">
        {state === "loading" && <p className="py-8 text-center text-sm text-graphite">Загрузка…</p>}
        {hasMore && (
          <div className="flex justify-center pb-2">
            <button type="button" onClick={loadOlder} disabled={busy === "older"} className="pill">
              {busy === "older" ? "Загрузка…" : "Показать ранние сообщения"}
            </button>
          </div>
        )}
        {state === "ready" && messages.length === 0 && <p className="py-8 text-center text-sm text-graphite">Сообщений пока нет.</p>}
        {messages.map((m, i) => {
          const showDay = i === 0 || new Date(messages[i - 1].date).toDateString() !== new Date(m.date).toDateString();
          return (
            <div key={m.messageId}>
              {showDay && (
                <div className="flex justify-center py-2">
                  <span className="rounded-full bg-paper px-3 py-1 text-[11px] font-medium text-graphite shadow-sm">{dayLabel(m.date)}</span>
                </div>
              )}
              <Bubble chatId={id} message={m} onMediaLoad={onMediaLoad} />
            </div>
          );
        })}
      </div>

      {/* Composer */}
      <div className="flex-none border-t border-hairline pt-3">
        {blocker ? (
          <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{blocker}</p>
        ) : (
          <>
            {windowClosingSoon && windowEnds && (
              <p className="mb-2 text-xs text-amber-700">
                Ответить через панель можно до {formatTime(windowEnds.toISOString())} — потом только после нового сообщения клиента.
              </p>
            )}
            <form onSubmit={send} className="flex items-end gap-2">
              <button
                type="button"
                onClick={() => setPicking(true)}
                disabled={busy !== null || !conversation}
                title="Отправить букет из каталога"
                aria-label="Отправить букет из каталога"
                className="flex h-11 w-11 flex-none items-center justify-center rounded-xl border border-hairline bg-paper text-hermes-600 transition-colors hover:bg-hermes-50 disabled:opacity-50"
              >
                {busy === "product" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Flower2 className="h-5 w-5" />}
              </button>
              <textarea
                ref={textarea}
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                maxLength={4096}
                disabled={!conversation}
                placeholder={free ? "Ответьте — и чат станет вашим" : "Сообщение…"}
                className="input max-h-40 min-h-[44px] flex-1 resize-none !py-2.5"
              />
              <button
                type="submit"
                disabled={!draft.trim() || busy !== null}
                aria-label="Отправить"
                className="btn-primary h-11 w-11 flex-none !px-0"
              >
                {busy === "send" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
              </button>
            </form>
          </>
        )}
      </div>

      {picking && <ProductPicker onPick={sendProduct} onClose={() => setPicking(false)} />}

      {confirmRelease && (
        <ConfirmDialog
          title="Вернуть чат в общие?"
          message="Его снова увидят все менеджеры, и ответить сможет любой — кто первым ответит, тот и поведёт."
          confirmLabel="Вернуть"
          onConfirm={release}
          onCancel={() => setConfirmRelease(false)}
        />
      )}

      {notice && (
        <div
          role="status"
          className={`anim-dropdown fixed inset-x-4 top-4 z-40 rounded-xl px-4 py-3 text-sm font-medium text-white shadow-md md:inset-x-auto md:right-8 md:top-8 md:max-w-sm ${
            notice.tone === "ok" ? "bg-navy" : "bg-hermes-600"
          }`}
        >
          {notice.text}
        </div>
      )}
    </div>
  );
}

const URL_RE = /(https?:\/\/[^\s]+)/g;

function Linkified({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={part}
            onClick={(e) => {
              e.preventDefault();
              openExternal(part);
            }}
            className="break-all underline"
          >
            {part}
          </a>
        ) : (
          part
        )
      )}
    </>
  );
}

function Bubble({ chatId, message: m, onMediaLoad }: { chatId: string; message: ChatMessage; onMediaLoad: () => void }) {
  const out = m.direction === "out";
  const who = out ? (m.fromPanel ? m.sentByName || "Панель" : "из Telegram") : "";
  return (
    <div className={`flex ${out ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm shadow-sm sm:max-w-[75%] ${
          out ? "rounded-br-md bg-navy text-white" : "rounded-bl-md border border-hairline bg-paper text-ink"
        }`}
      >
        {m.deletedAt ? (
          <p className="italic opacity-70">Сообщение удалено</p>
        ) : (
          <>
            {m.media && <MediaView chatId={chatId} message={m} out={out} onLoad={onMediaLoad} />}
            {m.text && (
              <p className={`whitespace-pre-wrap break-words ${m.media ? "mt-1.5" : ""}`}>
                <Linkified text={m.text} />
              </p>
            )}
          </>
        )}
        <p className={`mt-1 text-right text-[10px] ${out ? "text-white/60" : "text-graphite"}`}>
          {who && `${who} · `}
          {formatTime(m.date)}
          {m.editedAt && !m.deletedAt && " · изменено"}
        </p>
      </div>
    </div>
  );
}

// Photos/voice/files of one message, through the authenticated file proxy.
function useChatFile(chatId: string, messageId: number, enabled: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  useEffect(() => {
    if (!enabled) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    setStatus("loading");
    fetchChatFile(chatId, messageId)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
        setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [chatId, messageId, enabled]);
  return { url, status };
}

function MediaView({ chatId, message, out, onLoad }: { chatId: string; message: ChatMessage; out: boolean; onLoad: () => void }) {
  const media = message.media;
  if (!media) return null;
  const chip = `flex items-center gap-2 rounded-xl px-3 py-2 text-left text-sm transition-colors ${
    out ? "bg-white/10 hover:bg-white/20" : "bg-canvas hover:bg-hermes-50"
  }`;

  if ((media.kind === "photo" || media.kind === "sticker") && media.hasFile) {
    return <ChatImage chatId={chatId} messageId={message.messageId} sticker={media.kind === "sticker"} onLoad={onLoad} />;
  }
  if (media.kind === "sticker") return <p className="text-4xl leading-tight">{media.emoji || "🖼"}</p>;
  if (["voice", "audio", "video", "video_note", "animation"].includes(media.kind) && media.hasFile) {
    return <PlayableMedia chatId={chatId} message={message} chip={chip} />;
  }
  if (media.kind === "document" && media.hasFile) return <DocumentButton chatId={chatId} message={message} chip={chip} />;
  if (media.kind === "location" && media.latitude != null && media.longitude != null) {
    const { latitude, longitude } = media;
    return (
      <button type="button" onClick={() => openExternal(`https://maps.google.com/?q=${latitude},${longitude}`)} className={chip}>
        <MapPin className="h-4 w-4 flex-none" />
        Геопозиция — открыть на карте
      </button>
    );
  }
  if (media.kind === "contact") {
    return (
      <div className={chip}>
        <UserRound className="h-4 w-4 flex-none" />
        <span>
          {media.contactName || "Контакт"}
          {media.phone && (
            <a href={`tel:${media.phone.replace(/[^\d+]/g, "")}`} className="ml-1.5 underline">
              {media.phone}
            </a>
          )}
        </span>
      </div>
    );
  }
  return <p className="italic opacity-80">{media.label}</p>;
}

function ChatImage({ chatId, messageId, sticker, onLoad }: { chatId: string; messageId: number; sticker: boolean; onLoad: () => void }) {
  const { url, status } = useChatFile(chatId, messageId, true);
  const [zoomed, setZoomed] = useState(false);
  if (status === "error") return <p className="text-xs italic opacity-70">Фото не загрузилось — откройте его в Telegram.</p>;
  if (!url) return <div className={`animate-pulse rounded-xl bg-hairline/60 ${sticker ? "h-24 w-24" : "h-48 w-56"}`} />;
  return (
    <>
      <button type="button" onClick={() => !sticker && setZoomed(true)} className="block" aria-label={sticker ? "Стикер" : "Открыть фото"}>
        <img
          src={url}
          alt=""
          onLoad={onLoad}
          className={sticker ? "h-28 w-28 object-contain" : "max-h-72 w-full max-w-[260px] rounded-xl object-cover"}
        />
      </button>
      {zoomed && (
        <div className="anim-backdrop fixed inset-0 z-50 flex items-center justify-center bg-ink/90 p-4" onClick={() => setZoomed(false)} role="presentation">
          <img src={url} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
          <button type="button" aria-label="Закрыть" className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white">
            <X className="h-5 w-5" />
          </button>
        </div>
      )}
    </>
  );
}

// Voice, audio and video only load when asked — a long chat shouldn't
// download every voice message just to be opened.
function PlayableMedia({ chatId, message, chip }: { chatId: string; message: ChatMessage; chip: string }) {
  const media = message.media!;
  const [requested, setRequested] = useState(false);
  const { url, status } = useChatFile(chatId, message.messageId, requested);
  const audio = media.kind === "voice" || media.kind === "audio";

  if (url) {
    return audio ? (
      <audio controls autoPlay src={url} className="w-64 max-w-full" />
    ) : (
      <video
        controls={media.kind !== "animation"}
        autoPlay
        playsInline
        loop={media.kind === "animation"}
        muted={media.kind === "animation"}
        src={url}
        className={`max-h-72 max-w-full ${media.kind === "video_note" ? "h-48 w-48 rounded-full object-cover" : "rounded-xl"}`}
      />
    );
  }
  return (
    <button type="button" onClick={() => setRequested(true)} disabled={status === "loading"} className={chip}>
      {status === "loading" ? <Loader2 className="h-4 w-4 flex-none animate-spin" /> : <Play className="h-4 w-4 flex-none" />}
      <span>
        {media.label}
        {media.duration ? ` · ${formatDuration(media.duration)}` : ""}
        {status === "error" && " — не загрузилось"}
      </span>
    </button>
  );
}

function DocumentButton({ chatId, message, chip }: { chatId: string; message: ChatMessage; chip: string }) {
  const media = message.media!;
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const download = async () => {
    setStatus("loading");
    try {
      const blob = await fetchChatFile(chatId, message.messageId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = media.fileName || "file";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setStatus("idle");
    } catch {
      setStatus("error");
    }
  };
  return (
    <button type="button" onClick={download} disabled={status === "loading"} className={chip}>
      {status === "loading" ? <Loader2 className="h-4 w-4 flex-none animate-spin" /> : <FileText className="h-4 w-4 flex-none" />}
      <span className="break-all">
        {media.fileName || "Файл"}
        {status === "error" && " — не загрузилось"}
      </span>
    </button>
  );
}

// "Отправить букет": the customer gets its photo, name, price and a link.
function ProductPicker({ onPick, onClose }: { onPick: (product: Product) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const handle = setTimeout(() => {
      searchManagerProducts(query)
        .then((res) => setItems(res.items.filter((p) => p.isActive && p.images?.length)))
        .catch(() => setItems([]))
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(handle);
  }, [query]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="anim-backdrop fixed inset-0 z-50 flex items-end justify-center bg-ink/30 sm:items-center sm:p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-picker-title"
        className="anim-modal flex max-h-[85vh] w-full flex-col rounded-t-3xl bg-paper px-5 pt-6 pb-[calc(1.25rem_+_var(--safe-bottom))] shadow-lg sm:max-w-md sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="product-picker-title" className="font-display text-lg font-semibold text-ink">
              Отправить букет
            </h2>
            <p className="mt-1 text-sm text-graphite">Клиенту придёт фото, название, цена и ссылка на сайт.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Закрыть" className="-mr-2 flex h-9 w-9 flex-none items-center justify-center rounded-full text-graphite hover:bg-canvas">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="relative mt-4">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-graphite" />
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Поиск по каталогу…" className="input !pl-10" />
        </div>
        <div className="mt-3 min-h-[120px] flex-1 space-y-2 overflow-y-auto">
          {loading && items.length === 0 ? (
            <p className="px-1 py-2 text-sm text-graphite">Поиск…</p>
          ) : items.length === 0 ? (
            <p className="px-1 py-2 text-sm text-graphite">Ничего не найдено.</p>
          ) : (
            items.map((p) => (
              <button
                key={p._id}
                type="button"
                onClick={() => onPick(p)}
                className="flex w-full items-center gap-3 rounded-xl border border-hairline bg-paper p-2.5 text-left transition-colors hover:border-hermes-500"
              >
                <img src={resolveImageUrl(p.images[0])} alt="" className="h-12 w-12 flex-none rounded-md object-cover" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                  <span className="block text-xs text-graphite">{formatUZS(p.price)}</span>
                </span>
                <Send className="h-4 w-4 flex-none text-hermes-600" />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
