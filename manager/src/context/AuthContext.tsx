import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, clearToken, linkTelegramWebApp, setToken, setUnauthorizedHandler, ApiError } from "@/lib/api";
import { insideTelegram, telegramInitData } from "@/lib/telegram";

interface ManagerUser {
  id: string;
  name: string;
  email: string;
  // Every manager is pinned to exactly one branch — there is no CEO/
  // all-branches case here, unlike admin/'s AdminUser.branch.
  branch: string;
  // Telegram chats linked to @donpionmanagerbot for new-lead/order alerts.
  telegramChatCount: number;
}

interface AuthContextValue {
  manager: ManagerUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [manager, setManager] = useState<ManagerUser | null>(null);
  const [loading, setLoading] = useState(true);
  const telegramLinkTried = useRef(false);

  const logout = () => {
    clearToken();
    setManager(null);
    telegramLinkTried.current = false;
  };

  setUnauthorizedHandler(logout);

  const refresh = useCallback(async () => {
    try {
      const res = await api<{ manager: ManagerUser }>("/manager/auth/me");
      setManager(res.manager);
    } catch {
      // A 401 already logged out via the unauthorized handler; anything
      // else (a network blip on a focus refresh) keeps the current state.
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  // Opened as the bot's Mini App: link this Telegram chat once per session.
  // The server ignores a chat that's already linked, so this is safe to
  // repeat on every open — and it covers a shared account where each
  // person's own phone needs linking, not just the first one.
  const managerId = manager?.id;
  useEffect(() => {
    if (!managerId || !insideTelegram || telegramLinkTried.current) return;
    telegramLinkTried.current = true;
    linkTelegramWebApp(telegramInitData)
      .then(({ telegramChatCount }) => setManager((prev) => (prev ? { ...prev, telegramChatCount } : prev)))
      .catch(() => {});
  }, [managerId]);

  const login = async (email: string, password: string) => {
    const res = await api<{ manager: ManagerUser; token: string }>("/manager/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    setToken(res.token);
    setManager(res.manager);
  };

  return <AuthContext.Provider value={{ manager, loading, login, logout, refresh }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export { ApiError };
