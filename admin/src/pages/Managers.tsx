import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Check, Copy, KeyRound, MessageCircle, Pencil, Power, Send, Trash2, UserPlus } from "lucide-react";
import Modal from "@/components/Modal";
import { useAuth } from "@/context/AuthContext";
import { useBranch } from "@/context/BranchContext";
import {
  ApiError,
  createManagerAccount,
  decideTelegramBusiness,
  deleteManagerAccount,
  getManagerAccounts,
  getTelegramBusiness,
  updateManagerAccount,
} from "@/lib/api";
import type { ManagerAccount, TelegramBusinessAccount, TelegramBusinessSetup } from "@/lib/types";

const MANAGER_URL = (import.meta.env.VITE_MANAGER_URL as string | undefined) || "https://manager.donpion.uz";
const MANAGER_BOT = (import.meta.env.VITE_MANAGER_BOT as string | undefined) || "donpionmanagerbot";

// Unambiguous characters only — this password gets read off a screen and
// typed on a phone.
function generatePassword(length = 8) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function formatReaction(ms: number) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "меньше минуты";
  if (minutes < 60) return `${minutes} мин`;
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}

type FormState = { name: string; login: string; password: string; branch: string };
type Credentials = { name: string; login: string; password: string };
type Pending = { kind: "toggle" | "delete"; manager: ManagerAccount };

// «Менеджеры» — accounts for manager.donpion.uz. Each manager belongs to
// one branch (its stock, its sales); leads and Telegram chats are shared by
// everyone. Also home of «Telegram магазина» — the shop account whose
// customer chats the managers answer from their panel.
export default function Managers() {
  const { admin } = useAuth();
  const { branches, isCEO } = useBranch();
  // Mirrors the server: a branch-pinned admin only manages its own branch.
  const pinnedBranch = !isCEO && admin?.branch ? admin.branch : null;
  const headOffice = !pinnedBranch;

  const [managers, setManagers] = useState<ManagerAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ManagerAccount | "new" | null>(null);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(() => {
    getManagerAccounts()
      .then((list) => {
        setManagers(list);
        setLoadError(null);
      })
      .catch((err) => setLoadError(err instanceof ApiError ? err.message : "Не удалось загрузить менеджеров"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const runPending = async () => {
    if (!pending) return;
    const { kind, manager } = pending;
    setPending(null);
    setActionError(null);
    try {
      if (kind === "delete") await deleteManagerAccount(manager.id);
      else await updateManagerAccount(manager.id, { isActive: !manager.isActive });
      load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Не получилось — попробуйте ещё раз");
    }
  };

  return (
    <div className="max-w-5xl">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold text-ink">Менеджеры</h1>
        <button type="button" onClick={() => setEditing("new")} className="btn-primary">
          <UserPlus className="h-4 w-4" />
          Добавить менеджера
        </button>
      </div>
      <p className="mb-6 max-w-2xl text-sm text-graphite">
        Аккаунты для панели{" "}
        <a href={MANAGER_URL} target="_blank" rel="noreferrer" className="text-sapphire-600 hover:underline">
          {MANAGER_URL.replace(/^https?:\/\//, "")}
        </a>
        . Менеджер привязан к филиалу — видит его склад и продаёт от его имени. Лиды и чаты общие: кто первым взял, тот и ведёт.
      </p>

      {loadError && <p className="mb-4 text-sm text-hermes-600">{loadError}</p>}
      {actionError && <p className="mb-4 text-sm text-hermes-600">{actionError}</p>}
      {loading && <p className="card text-sm text-graphite">Загрузка…</p>}
      {!loading && !loadError && managers.length === 0 && (
        <p className="card text-sm text-graphite">Менеджеров пока нет — добавьте первого, и он сможет войти в панель.</p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {managers.map((m) => (
          <ManagerCard
            key={m.id}
            manager={m}
            onEdit={() => setEditing(m)}
            onToggle={() => setPending({ kind: "toggle", manager: m })}
            onDelete={() => setPending({ kind: "delete", manager: m })}
          />
        ))}
      </div>

      {headOffice && <TelegramShopCard />}

      {editing && (
        <ManagerForm
          manager={editing === "new" ? null : editing}
          branches={branches.map((b) => ({ id: b._id, name: b.name }))}
          pinnedBranchName={pinnedBranch ? branches.find((b) => b._id === pinnedBranch)?.name ?? "ваш филиал" : null}
          onClose={() => setEditing(null)}
          onSaved={(saved, password) => {
            setEditing(null);
            load();
            if (password) setCredentials({ name: saved.name, login: saved.login, password });
          }}
        />
      )}

      {credentials && <CredentialsModal credentials={credentials} onClose={() => setCredentials(null)} />}

      {pending && (
        <Modal onClose={() => setPending(null)} maxWidth="max-w-sm">
          <h2 className="font-display text-lg font-semibold text-ink">
            {pending.kind === "delete"
              ? `Удалить ${pending.manager.name}?`
              : pending.manager.isActive
                ? `Отключить ${pending.manager.name}?`
                : `Включить ${pending.manager.name}?`}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-graphite">
            {pending.kind === "delete"
              ? "Аккаунт удалится насовсем. Взятые заявки и чаты вернутся в общие — их увидят и смогут взять другие менеджеры."
              : pending.manager.isActive
                ? "Войти в панель будет нельзя, уведомления перестанут приходить. Взятые заявки и чаты вернутся в общие. Включить обратно можно в любой момент."
                : "Менеджер снова сможет войти со своим логином и паролем."}
          </p>
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setPending(null)} className="btn-secondary">
              Отмена
            </button>
            <button
              type="button"
              onClick={runPending}
              className={pending.kind === "delete" || pending.manager.isActive ? "btn-primary !bg-hermes-600 hover:!bg-hermes-700" : "btn-primary"}
            >
              {pending.kind === "delete" ? "Удалить" : pending.manager.isActive ? "Отключить" : "Включить"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ManagerCard({
  manager: m,
  onEdit,
  onToggle,
  onDelete,
}: {
  manager: ManagerAccount;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  return (
    <div className={`card flex flex-col gap-4 p-5 ${m.isActive ? "" : "opacity-70"}`}>
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-navy text-sm font-semibold text-white">
          {m.name.trim().charAt(0).toUpperCase() || "?"}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium text-ink">{m.name}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                m.isActive ? "bg-emerald-50 text-emerald-700" : "bg-canvas text-graphite"
              }`}
            >
              {m.isActive ? "Активен" : "Отключён"}
            </span>
          </div>
          <p className="mt-0.5 text-sm text-graphite">
            Логин: <span className="font-mono text-ink">{m.login}</span>
          </p>
          <p className="text-sm text-graphite">Филиал: {m.branch?.name ?? "—"}</p>
        </div>
      </div>

      <div className="space-y-1 text-xs text-graphite">
        <p className="flex items-center gap-1.5">
          <Send className="h-3.5 w-3.5 flex-none" />
          {m.telegramChatCount
            ? `Уведомления в Telegram: ${m.telegramChatCount} ${m.telegramChatCount === 1 ? "телефон" : "телефона"}`
            : "Telegram не подключён — уведомления не приходят"}
        </p>
        <p className="flex items-center gap-1.5">
          <MessageCircle className="h-3.5 w-3.5 flex-none" />
          {m.leadsTaken
            ? `За 30 дней взял(а) ${m.leadsTaken} ${m.leadsTaken === 1 ? "заявку" : "заявок"}${
                m.avgClaimMs !== null ? ` · в среднем за ${formatReaction(m.avgClaimMs)}` : ""
              }`
            : "За 30 дней заявок не брал(а)"}
        </p>
      </div>

      <div className="mt-auto flex flex-wrap gap-2 border-t border-hairline pt-3">
        <button type="button" onClick={onEdit} className="pill">
          <Pencil className="h-3.5 w-3.5" /> Изменить
        </button>
        <button type="button" onClick={onToggle} className="pill">
          <Power className="h-3.5 w-3.5" /> {m.isActive ? "Отключить" : "Включить"}
        </button>
        <button type="button" onClick={onDelete} className="pill hover:border-hermes-300 hover:text-hermes-600">
          <Trash2 className="h-3.5 w-3.5" /> Удалить
        </button>
      </div>
    </div>
  );
}

function Field({ label, hint, required, children }: { label: string; hint?: ReactNode; required?: boolean; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-graphite">
        {label}
        {required && <span className="text-hermes-500"> *</span>}
      </span>
      {children}
      {hint && <span className="mt-1 block text-xs text-graphite">{hint}</span>}
    </label>
  );
}

function ManagerForm({
  manager,
  branches,
  pinnedBranchName,
  onClose,
  onSaved,
}: {
  manager: ManagerAccount | null;
  branches: { id: string; name: string }[];
  pinnedBranchName: string | null;
  onClose: () => void;
  // password: the new one to hand over, if one was set
  onSaved: (saved: ManagerAccount, password: string | null) => void;
}) {
  const creating = manager === null;
  const [form, setForm] = useState<FormState>(() => ({
    name: manager?.name ?? "",
    login: manager?.login ?? "",
    password: creating ? generatePassword() : "",
    branch: manager?.branch?.id ?? (branches.length === 1 ? branches[0].id : ""),
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (field: keyof FormState) => (e: { target: { value: string } }) => setForm((prev) => ({ ...prev, [field]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!pinnedBranchName && !form.branch) {
      setError("Выберите филиал");
      return;
    }
    setSaving(true);
    const password = form.password.trim();
    try {
      const saved = creating
        ? await createManagerAccount({
            name: form.name,
            login: form.login,
            password,
            ...(pinnedBranchName ? {} : { branch: form.branch }),
          })
        : await updateManagerAccount(manager.id, {
            name: form.name,
            login: form.login,
            ...(password ? { password } : {}),
            ...(pinnedBranchName ? {} : { branch: form.branch }),
          });
      onSaved(saved, password || null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <h2 className="font-display text-lg font-semibold text-ink">{creating ? "Новый менеджер" : `Изменить: ${manager.name}`}</h2>

        <Field label="Имя" required>
          <input required value={form.name} onChange={set("name")} className="input" placeholder="Мадина" autoFocus />
        </Field>

        <Field label="Логин" required hint="Латиница, цифры, точка, дефис, _ или @ — от 3 до 40 символов. Регистр не важен.">
          <input
            required
            value={form.login}
            onChange={set("login")}
            className="input font-mono"
            placeholder="madina"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
        </Field>

        <Field
          label={creating ? "Пароль" : "Новый пароль"}
          required={creating}
          hint={
            creating
              ? "Минимум 6 символов. После сохранения покажем данные для входа — их можно скопировать и отправить менеджеру."
              : "Оставьте пустым, чтобы не менять. После смены менеджер выйдет со всех устройств, а его Telegram отвяжется до нового входа."
          }
        >
          <div className="flex gap-2">
            <input
              required={creating}
              minLength={6}
              value={form.password}
              onChange={set("password")}
              className="input font-mono"
              autoComplete="new-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder={creating ? "" : "не менять"}
            />
            <button
              type="button"
              onClick={() => setForm((prev) => ({ ...prev, password: generatePassword() }))}
              className="btn-secondary flex-none !px-3"
              title="Сгенерировать пароль"
            >
              <KeyRound className="h-4 w-4" />
              <span className="hidden sm:inline">Сгенерировать</span>
            </button>
          </div>
        </Field>

        {pinnedBranchName ? (
          <p className="rounded-xl bg-canvas px-3.5 py-2.5 text-sm text-graphite">
            Филиал: <span className="font-medium text-ink">{pinnedBranchName}</span> — менеджеры добавляются в ваш филиал.
          </p>
        ) : (
          <Field label="Филиал" required hint="Его склад менеджер видит и от его имени продаёт.">
            <select required value={form.branch} onChange={set("branch")} className="input">
              <option value="" disabled>
                Выберите филиал
              </option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </Field>
        )}

        {error && <p className="text-sm text-hermes-600">{error}</p>}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} className="btn-secondary">
            Отмена
          </button>
          <button type="submit" disabled={saving} className="btn-primary">
            {saving ? "Сохраняем…" : creating ? "Создать" : "Сохранить"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// Shown once after creating a manager or setting a new password — the only
// moment the password is visible, ready to paste into a message.
function CredentialsModal({ credentials, onClose }: { credentials: Credentials; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = [
    `Панель менеджера DonPion: ${MANAGER_URL}`,
    `Логин: ${credentials.login}`,
    `Пароль: ${credentials.password}`,
    "",
    `Уведомления о заявках и чатах: откройте @${MANAGER_BOT} в Telegram и войдите через кнопку «Панель».`,
  ].join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Modal onClose={onClose} maxWidth="max-w-md">
      <h2 className="font-display text-lg font-semibold text-ink">Данные для входа — {credentials.name}</h2>
      <p className="mt-1 text-sm text-graphite">Пароль показывается только сейчас — скопируйте и отправьте его менеджеру.</p>
      <pre className="mt-4 whitespace-pre-wrap break-words rounded-xl border border-hairline bg-canvas p-4 font-mono text-sm text-ink">{text}</pre>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" onClick={onClose} className="btn-secondary">
          Готово
        </button>
        <button type="button" onClick={copy} className="btn-primary">
          {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          {copied ? "Скопировано" : "Скопировать"}
        </button>
      </div>
    </Modal>
  );
}

const STATUS_CHIP: Record<TelegramBusinessAccount["status"], { text: string; className: string }> = {
  pending: { text: "Ждёт подтверждения", className: "bg-amber-50 text-amber-800" },
  approved: { text: "Подключён", className: "bg-emerald-50 text-emerald-700" },
  rejected: { text: "Отклонён", className: "bg-canvas text-graphite" },
};

// «Telegram магазина»: the shop's own Telegram account (Telegram Business)
// connected to the managers' bot. Customers write to it as usual; managers
// read and answer from their panel, and answers go out from this account.
function TelegramShopCard() {
  const [setup, setSetup] = useState<TelegramBusinessSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Switching off the account that's live hides every chat from managers —
  // that one asks first.
  const [confirmOff, setConfirmOff] = useState<TelegramBusinessAccount | null>(null);

  const load = useCallback(() => {
    getTelegramBusiness()
      .then((data) => {
        setSetup(data);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить"));
  }, []);

  useEffect(load, [load]);

  const decide = async (account: TelegramBusinessAccount, decision: "approve" | "reject") => {
    setBusyId(account.id);
    try {
      await decideTelegramBusiness(account.id, decision);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не получилось — попробуйте ещё раз");
    } finally {
      setBusyId(null);
    }
  };

  const botName = setup?.bot?.username || MANAGER_BOT;
  const connections = setup?.connections ?? [];
  const hasApproved = connections.some((c) => c.status === "approved");

  return (
    <section className="card mt-10 p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-sapphire-50 text-sapphire-600">
          <MessageCircle className="h-5 w-5" />
        </span>
        <div>
          <h2 className="font-display text-xl font-semibold text-ink">Telegram магазина</h2>
          <p className="mt-1 max-w-2xl text-sm text-graphite">
            Клиенты пишут в обычный Telegram магазина, а менеджеры видят переписку в своей панели и отвечают оттуда — клиент получает
            ответ от имени магазина. Кто первым ответил или нажал «Беру», тот и ведёт чат.
          </p>
        </div>
      </div>

      {error && <p className="mt-4 text-sm text-hermes-600">{error}</p>}
      {setup && !setup.bot && (
        <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Бот менеджеров не настроен на сервере — чаты недоступны.</p>
      )}
      {setup?.bot && !setup.bot.canConnectToBusiness && (
        <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Сначала включите бизнес-режим бота: в Telegram откройте @BotFather → /mybots → @{botName} → Bot Settings → Business Mode → Turn on.
        </p>
      )}

      {connections.length > 0 && (
        <ul className="mt-5 divide-y divide-hairline overflow-hidden rounded-xl border border-hairline">
          {connections.map((c) => {
            const chip = c.status === "approved" && !c.isEnabled ? { text: "Отключён в Telegram", className: "bg-amber-50 text-amber-800" } : STATUS_CHIP[c.status];
            return (
              <li key={c.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{c.name || "Без имени"}</span>
                    {c.username && <span className="text-sm text-graphite">@{c.username}</span>}
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${chip.className}`}>{chip.text}</span>
                  </div>
                  <p className="mt-1 text-xs text-graphite">
                    {c.canReply ? "Бот может отвечать" : "⚠️ Боту не разрешено отвечать — включите это в настройках чат-бота"}
                    {" · "}
                    {c.canRead ? "отмечает прочитанным" : "не отмечает прочитанным"}
                    {c.chats ? ` · чатов: ${c.chats}` : ""}
                    {c.decidedBy && c.status !== "pending" ? ` · решение: ${c.decidedBy}` : ""}
                  </p>
                </div>
                <div className="flex flex-none gap-2">
                  {c.status !== "approved" && (
                    <button type="button" onClick={() => decide(c, "approve")} disabled={busyId === c.id} className="btn-primary !py-2">
                      Разрешить
                    </button>
                  )}
                  {c.status !== "rejected" && (
                    <button
                      type="button"
                      onClick={() => (c.status === "approved" ? setConfirmOff(c) : decide(c, "reject"))}
                      disabled={busyId === c.id}
                      className="btn-secondary !py-2"
                    >
                      {c.status === "approved" ? "Отключить" : "Отклонить"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <details className="group mt-5" open={!hasApproved}>
        <summary className="cursor-pointer text-sm font-medium text-sapphire-600 hover:underline">Как подключить Telegram магазина</summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-graphite">
          <li>
            На аккаунте магазина (куда пишут клиенты) нужен <b className="text-ink">Telegram Premium</b> — без него в настройках нет раздела «Telegram
            для бизнеса».
          </li>
          <li>
            В этом аккаунте: Настройки → <b className="text-ink">Telegram для бизнеса</b> → <b className="text-ink">Чат-боты</b> → введите{" "}
            <span className="font-mono text-ink">@{botName}</span> и добавьте.
          </li>
          <li>
            Доступ — ко всем личным чатам (можно исключить личные контакты). Разрешите боту <b className="text-ink">отвечать на сообщения</b> и{" "}
            <b className="text-ink">отмечать их прочитанными</b>.
          </li>
          <li>
            Аккаунт появится здесь — нажмите <b className="text-ink">«Разрешить»</b>. Пока не разрешите, сообщения в панель не попадают: подключить
            бота может любой, поэтому каждый новый аккаунт подтверждается вручную.
          </li>
        </ol>
        <p className="mt-3 text-xs text-graphite">
          Ограничение Telegram: из панели можно ответить в течение 24 часов после последнего сообщения клиента. Позже — только из самого приложения
          Telegram, пока клиент не напишет снова.
        </p>
      </details>

      {confirmOff && (
        <Modal onClose={() => setConfirmOff(null)} maxWidth="max-w-sm">
          <h2 className="font-display text-lg font-semibold text-ink">Отключить {confirmOff.username ? `@${confirmOff.username}` : confirmOff.name}?</h2>
          <p className="mt-2 text-sm leading-relaxed text-graphite">
            Менеджеры перестанут видеть его чаты, новые сообщения в панель приходить не будут. Сама переписка в Telegram не пострадает. Разрешить
            снова можно здесь же.
          </p>
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setConfirmOff(null)} className="btn-secondary">
              Отмена
            </button>
            <button
              type="button"
              onClick={() => {
                const account = confirmOff;
                setConfirmOff(null);
                decide(account, "reject");
              }}
              className="btn-primary !bg-hermes-600 hover:!bg-hermes-700"
            >
              Отключить
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
