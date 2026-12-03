import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { Inbox, LogOut, MessageCircle, ShoppingCart, Warehouse } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { getBranches, getChatsSummary } from "@/lib/api";
import ConfirmDialog from "@/components/ConfirmDialog";
import { TelegramHeaderChip, TelegramSidebarItem } from "@/components/TelegramConnect";
import type { ChatSummary } from "@/lib/types";

// A handful of sections — no BranchSwitcher/GlobalSearch/BranchProvider
// like admin/'s AdminLayout: a manager has exactly one branch (server-
// forced, never a UI choice) and nothing here to search across.
const LEADS = { to: "/", label: "Лиды", icon: Inbox, end: true };
// Only once the shop's Telegram is connected — until then there's
// nothing a manager could do there.
const CHATS = { to: "/chats", label: "Чаты", icon: MessageCircle, end: false };
const REST = [
  { to: "/stock", label: "Склад", icon: Warehouse, end: false },
  { to: "/sell", label: "Продажа", icon: ShoppingCart, end: false },
];
const SUMMARY_REFRESH_MS = 30_000;

export default function ManagerLayout() {
  const { manager, logout } = useAuth();
  const location = useLocation();
  const [branchName, setBranchName] = useState<string | null>(null);
  // Logging out of a shared branch phone means someone retyping the
  // password, so it always asks first — and on phones it lives in the
  // header, not in the bottom tab bar right next to the thumb.
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [chats, setChats] = useState<ChatSummary | null>(null);

  useEffect(() => {
    if (!manager) return;
    getBranches()
      .then((branches) => setBranchName(branches.find((b) => b._id === manager.branch)?.name ?? null))
      .catch(() => setBranchName(null));
  }, [manager]);

  // The Чаты badge: customers waiting in a free chat or one of mine.
  // Re-checked on every page change too, so answering clears it quickly.
  useEffect(() => {
    const load = () => {
      if (document.visibilityState === "visible") getChatsSummary().then(setChats).catch(() => {});
    };
    load();
    const timer = setInterval(load, SUMMARY_REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [location.pathname]);

  const chatsBadge = chats ? chats.free + chats.mineWaiting : 0;
  const NAV = [LEADS, ...(chats?.connected || location.pathname.startsWith("/chats") ? [CHATS] : []), ...REST];

  return (
    <div className="flex h-screen overflow-hidden bg-canvas">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 flex-none flex-col overflow-y-auto border-r border-hairline bg-paper px-4 py-6 md:flex">
        <div className="mb-1 px-1">
          <span className="font-display text-xl font-semibold text-ink">DonPion</span>
          <span className="ml-1.5 text-xs text-graphite">Менеджер</span>
        </div>
        <p className="mb-6 px-1 text-xs text-graphite">{branchName ?? "—"}</p>

        <nav className="flex flex-1 flex-col gap-1">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium transition-colors ${
                  isActive ? "bg-navy text-white" : "text-graphite hover:bg-hermes-50 hover:text-ink"
                }`
              }
            >
              <item.icon className="h-[18px] w-[18px] flex-none" />
              <span className="flex-1">{item.label}</span>
              {item.to === CHATS.to && chatsBadge > 0 && (
                <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-hermes-500 px-1.5 text-[11px] font-semibold text-white">
                  {chatsBadge}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-hairline pt-3">
          <TelegramSidebarItem />
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-sm font-medium text-graphite transition-colors hover:bg-hermes-50 hover:text-ink"
          >
            <LogOut className="h-[18px] w-[18px] flex-none" />
            Выйти
          </button>
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <header className="z-20 flex flex-none items-center justify-between border-b border-hairline bg-paper px-4 py-3 md:hidden">
          <span className="font-display text-lg font-semibold text-ink">
            DonPion<span className="ml-1 text-xs font-normal text-graphite">Менеджер</span>
          </span>
          <div className="flex items-center gap-2">
            <TelegramHeaderChip />
            <span className="text-xs text-graphite">{branchName ?? "—"}</span>
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              aria-label="Выйти"
              title="Выйти"
              className="-mr-2 flex h-9 w-9 items-center justify-center rounded-full text-graphite transition-colors hover:bg-hermes-50 hover:text-ink"
            >
              <LogOut className="h-[18px] w-[18px]" />
            </button>
          </div>
        </header>

        <main className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-4 mobile-nav-spacer md:p-8 md:pb-8">
          <Outlet />
        </main>

        {/* Mobile bottom tab bar */}
        <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t border-hairline bg-paper mobile-nav-height md:hidden">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `flex flex-1 flex-col items-center justify-center gap-1 py-2 text-[11px] font-medium ${
                  isActive ? "text-hermes-600" : "text-graphite"
                }`
              }
            >
              <span className="relative">
                <item.icon className="h-5 w-5" />
                {item.to === CHATS.to && chatsBadge > 0 && (
                  <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-hermes-500 px-1 text-[10px] font-semibold leading-none text-white">
                    {chatsBadge}
                  </span>
                )}
              </span>
              {item.label}
            </NavLink>
          ))}
        </nav>
      </div>

      {confirmLogout && (
        <ConfirmDialog
          title="Выйти из панели?"
          message={
            <>
              Чтобы вернуться, понадобится снова ввести логин и пароль.
              {manager?.telegramChatCount ? " Уведомления в Telegram продолжат приходить." : ""}
            </>
          }
          confirmLabel="Выйти"
          cancelLabel="Остаться"
          onConfirm={() => {
            setConfirmLogout(false);
            logout();
          }}
          onCancel={() => setConfirmLogout(false)}
        />
      )}
    </div>
  );
}
