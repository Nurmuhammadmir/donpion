import { useCallback, useEffect, useState } from "react";
import { Camera, Hand, MessageCircle, Phone, ShoppingBag, Undo2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
  ApiError,
  claimManagerLead,
  getManagerLeads,
  getManagerOrders,
  releaseManagerLead,
  updateManagerLeadStatus,
} from "@/lib/api";
import type { Lead, Order } from "@/lib/types";

// Leads are a race — whoever taps «Беру» first gets the customer. A list
// that's a minute old would still offer «Беру» on leads someone already
// took, so it refreshes itself while the page is open.
const REFRESH_MS = 20_000;

function formatDate(iso: string) {
  return new Date(iso).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function formatUZS(amount: number) {
  return `${new Intl.NumberFormat("ru-RU").format(Math.round(amount))} сум`;
}

// How long the lead waited before someone took it.
function reactionText(lead: Lead) {
  if (!lead.assignedAt) return "";
  const minutes = Math.round((new Date(lead.assignedAt).getTime() - new Date(lead.createdAt).getTime()) / 60000);
  if (minutes < 1) return "меньше чем за минуту";
  if (minutes < 60) return `за ${minutes} мин`;
  return `за ${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}

// A lead row is either a real Lead document (site_form/instagram) or a
// just-placed, unconfirmed online Order (status:"new") shown here as a
// signal only — confirming/advancing a real order stays in admin/, this
// page never changes an order's own status.
type Row = { kind: "lead"; at: string; lead: Lead } | { kind: "order"; at: string; order: Order };
type Filter = "all" | "free" | "mine" | "site_form" | "instagram" | "order";

const isFree = (lead: Lead) => !lead.assignedTo && lead.status !== "closed";

export default function Leads() {
  const { manager } = useAuth();
  const myId = manager?.id;
  const [leads, setLeads] = useState<Lead[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [releasing, setReleasing] = useState<Lead | null>(null);

  // A failed background refresh keeps what's on screen rather than
  // blanking the list over a network blip.
  const load = useCallback(() => {
    Promise.all([getManagerLeads({}).catch(() => null), getManagerOrders({ status: "new" }).catch(() => null)])
      .then(([l, o]) => {
        if (l) setLeads(l);
        if (o) setOrders(o.items);
      })
      .finally(() => setLoading(false));
  }, []);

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

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const isMine = (lead: Lead) => Boolean(myId) && lead.assignedTo === myId;

  const act = async (lead: Lead, request: () => Promise<Lead>, success?: string) => {
    setBusyId(lead._id);
    try {
      const updated = await request();
      setLeads((prev) => prev.map((l) => (l._id === updated._id ? updated : l)));
      if (success) setNotice({ tone: "ok", text: success });
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof ApiError ? err.message : "Не получилось — попробуйте ещё раз" });
      // Usually "someone was faster" — show the list as it really is now.
      load();
    } finally {
      setBusyId(null);
    }
  };

  const freeCount = leads.filter(isFree).length;
  const mineCount = leads.filter((l) => isMine(l) && l.status !== "closed").length;

  const rows: Row[] = [
    ...leads.map((lead): Row => ({ kind: "lead", at: lead.createdAt, lead })),
    ...orders.map((order): Row => ({ kind: "order", at: order.createdAt, order })),
  ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

  const filtered = rows.filter((row) => {
    if (filter === "all") return true;
    if (row.kind === "order") return filter === "order";
    if (filter === "free") return isFree(row.lead);
    if (filter === "mine") return isMine(row.lead) && row.lead.status !== "closed";
    return row.lead.channel === filter;
  });

  const pills: { key: Filter; label: string }[] = [
    { key: "all", label: "Все" },
    { key: "free", label: freeCount ? `Свободные · ${freeCount}` : "Свободные" },
    { key: "mine", label: mineCount ? `Мои · ${mineCount}` : "Мои" },
    { key: "site_form", label: "С сайта" },
    { key: "instagram", label: "Instagram" },
    { key: "order", label: orders.length ? `Новые заказы · ${orders.length}` : "Новые заказы" },
  ];

  const emptyText =
    filter === "free"
      ? "Свободных заявок нет — все разобраны."
      : filter === "mine"
        ? "У вас нет заявок в работе. Возьмите свободную — кнопка «Беру»."
        : "Пока ничего нет.";

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="font-display text-xl font-semibold text-ink">Лиды</h1>
      <p className="mb-4 mt-1 text-sm text-graphite">
        Заявки общие: кто первым нажал «Беру», тот и ведёт клиента — ему откроется телефон.
      </p>

      <div className="mb-4 flex gap-2 overflow-x-auto no-scrollbar">
        {pills.map((pill) => (
          <button key={pill.key} type="button" onClick={() => setFilter(pill.key)} className="pill flex-none" data-active={filter === pill.key}>
            {pill.label}
          </button>
        ))}
      </div>

      {loading && rows.length === 0 && <p className="card text-sm text-graphite">Загрузка…</p>}
      {!loading && filtered.length === 0 && <p className="card text-sm text-graphite">{emptyText}</p>}

      <ul className="space-y-3">
        {filtered.map((row) =>
          row.kind === "order" ? (
            <li key={`order-${row.order._id}`} className="card flex items-start gap-3 p-4 sm:p-5">
              <span className="flex h-9 w-9 flex-none items-center justify-center rounded-lg bg-sapphire-50 text-sapphire-700">
                <ShoppingBag className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-ink">
                    Заказ {row.order.orderNumber} · {row.order.customer.name}
                  </span>
                  <span className="flex-none text-xs text-graphite">{formatDate(row.order.createdAt)}</span>
                </div>
                <p className="mt-1 text-xs text-graphite">{row.order.customer.phone}</p>
                <p className="mt-1 text-sm text-ink">{formatUZS(row.order.totalAmount)} · новый, необработан</p>
              </div>
            </li>
          ) : (
            <LeadCard
              key={`lead-${row.lead._id}`}
              lead={row.lead}
              mine={isMine(row.lead)}
              busy={busyId === row.lead._id}
              onClaim={() => act(row.lead, () => claimManagerLead(row.lead._id), "Заявка ваша — телефон открыт")}
              onClose={() => act(row.lead, () => updateManagerLeadStatus(row.lead._id, "closed"), "Заявка закрыта")}
              onReopen={() => act(row.lead, () => updateManagerLeadStatus(row.lead._id, "contacted"))}
              onRelease={() => setReleasing(row.lead)}
            />
          )
        )}
      </ul>

      {releasing && (
        <ConfirmDialog
          title="Вернуть заявку в общие?"
          message="Её снова увидят все менеджеры, и взять её сможет любой. Телефон клиента у вас скроется."
          confirmLabel="Вернуть"
          onConfirm={() => {
            const lead = releasing;
            setReleasing(null);
            act(lead, () => releaseManagerLead(lead._id), "Заявка снова общая");
          }}
          onCancel={() => setReleasing(null)}
        />
      )}

      {notice && (
        <div
          role="status"
          className={`anim-dropdown fixed inset-x-4 bottom-[calc(76px_+_var(--safe-bottom))] z-40 rounded-xl px-4 py-3 text-sm font-medium text-white shadow-md md:inset-x-auto md:bottom-8 md:right-8 md:max-w-sm ${
            notice.tone === "ok" ? "bg-navy" : "bg-hermes-600"
          }`}
        >
          {notice.text}
        </div>
      )}
    </div>
  );
}

function LeadCard({
  lead,
  mine,
  busy,
  onClaim,
  onClose,
  onReopen,
  onRelease,
}: {
  lead: Lead;
  mine: boolean;
  busy: boolean;
  onClaim: () => void;
  onClose: () => void;
  onReopen: () => void;
  onRelease: () => void;
}) {
  const free = isFree(lead);
  const closed = lead.status === "closed";
  const who =
    lead.channel === "instagram" ? (lead.instagramUsername ? `@${lead.instagramUsername}` : "Instagram") : lead.name || "Без имени";

  const badge = free
    ? { text: "Свободна", className: "bg-hermes-50 text-hermes-700" }
    : closed
      ? { text: lead.assignedName ? `Закрыта · ${mine ? "вы" : lead.assignedName}` : "Закрыта", className: "bg-canvas text-graphite" }
      : mine
        ? { text: `В работе у вас · взяли ${reactionText(lead)}`, className: "bg-emerald-50 text-emerald-700" }
        : { text: `Ведёт ${lead.assignedName || "другой менеджер"} · ${reactionText(lead)}`, className: "bg-sapphire-50 text-sapphire-700" };

  return (
    <li className={`card flex items-start gap-3 p-4 sm:p-5 ${free ? "ring-1 ring-hermes-300" : ""} ${closed ? "opacity-70" : ""}`}>
      <span className="flex h-9 w-9 flex-none items-center justify-center rounded-lg bg-hermes-50 text-hermes-600">
        {lead.channel === "instagram" ? <Camera className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-ink">{who}</span>
          <span className="flex-none text-xs text-graphite">{formatDate(lead.createdAt)}</span>
        </div>

        <span className={`mt-1.5 inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${badge.className}`}>{badge.text}</span>

        {lead.phone &&
          (mine ? (
            <a
              href={`tel:${lead.phone.replace(/[^\d+]/g, "")}`}
              className="mt-2 flex w-fit items-center gap-1.5 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-sm font-medium text-emerald-700 transition-colors hover:bg-emerald-100"
            >
              <Phone className="h-3.5 w-3.5" />
              {lead.phone}
            </a>
          ) : (
            <p className="mt-1.5 text-xs text-graphite">
              {lead.phone}
              {free && " — откроется тому, кто возьмёт"}
            </p>
          ))}

        {lead.message && <p className="mt-1.5 whitespace-pre-line break-words text-sm text-ink">{lead.message}</p>}

        {free && (
          <button type="button" onClick={onClaim} disabled={busy} className="btn-primary mt-3 w-full sm:w-auto">
            <Hand className="h-4 w-4" />
            {busy ? "Секунду…" : "Беру"}
          </button>
        )}
        {mine && !closed && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={onClose} disabled={busy} className="pill">
              Закрыть заявку
            </button>
            <button type="button" onClick={onRelease} disabled={busy} className="pill">
              <Undo2 className="h-3.5 w-3.5" />
              Вернуть в общие
            </button>
          </div>
        )}
        {mine && closed && (
          <button type="button" onClick={onReopen} disabled={busy} className="pill mt-3">
            Вернуть в работу
          </button>
        )}
      </div>
    </li>
  );
}
