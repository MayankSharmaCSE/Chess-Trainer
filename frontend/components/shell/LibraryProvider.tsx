"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, platformLabel, type ConnectedAccount } from "@/lib/bff";

export interface ShellUser {
  id: number;
  username: string;
  email: string;
  created_at?: string;
  /** Profile picture as a data URL; null = initials. */
  avatar_url?: string | null;
}

export interface Toast {
  id: number;
  kind: "success" | "info" | "error";
  message: string;
}

interface SyncResult {
  imported: number;
  skipped: number;
  total: number;
  status?: string;
}

interface LibraryState {
  user: ShellUser | null;
  accounts: ConnectedAccount[];
  accountsLoaded: boolean;
  /** Account the library + Refresh are scoped to (null = all accounts). */
  selectedId: number | null;
  select: (id: number | null) => void;
  refreshing: boolean;
  refresh: () => Promise<void>;
  /** Bumped whenever the set of games may have changed: lists re-fetch on it. */
  version: number;
  reloadAccounts: () => Promise<void>;
  toasts: Toast[];
  notify: (kind: Toast["kind"], message: string) => void;
  dismiss: (id: number) => void;
  /** Replace the signed-in user (e.g. after changing the profile picture). */
  setUser: (user: ShellUser) => void;
  /** The Edit Profile dialog (opened from the header menu or the profile page). */
  editProfileOpen: boolean;
  setEditProfileOpen: (open: boolean) => void;
}

const LibraryContext = createContext<LibraryState | null>(null);

export const SELECTED_ACCOUNT_KEY = "chesslens.games.selectedAccountId";

function readStoredSelection(): number | null {
  try {
    const raw = localStorage.getItem(SELECTED_ACCOUNT_KEY);
    if (!raw || raw === "all") return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function LibraryProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<ShellUser | null>(null);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [version, setVersion] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const notify = useCallback(
    (kind: Toast["kind"], message: string) => {
      const id = ++toastSeq.current;
      setToasts((t) => [...t.slice(-2), { id, kind, message }]);
      setTimeout(() => dismiss(id), kind === "error" ? 8000 : 5000);
    },
    [dismiss],
  );

  const reloadAccounts = useCallback(async () => {
    try {
      const list = await api<ConnectedAccount[]>("accounts");
      setAccounts(list);
      setSelectedId((cur) => (cur != null && !list.some((a) => a.id === cur) ? null : cur));
    } catch {
      /* keep the previous list; pages show their own errors */
    } finally {
      setAccountsLoaded(true);
    }
  }, []);

  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setUser(d?.user ?? null))
      .catch(() => setUser(null));
    api<ConnectedAccount[]>("accounts")
      .then((list) => {
        setAccounts(list);
        const stored = readStoredSelection();
        setSelectedId(stored != null && list.some((a) => a.id === stored) ? stored : null);
      })
      .catch(() => setAccounts([]))
      .finally(() => setAccountsLoaded(true));
  }, []);

  const select = useCallback((id: number | null) => {
    setSelectedId(id);
    try {
      localStorage.setItem(SELECTED_ACCOUNT_KEY, id == null ? "all" : String(id));
    } catch {
      /* storage unavailable: the choice just won't persist */
    }
  }, []);

  /**
   * Refresh Games: ask each account in scope for games played since its newest
   * stored game (the backend skips any game it already has, and never
   * re-analyses), then tell every open list to re-fetch.
   */
  const refresh = useCallback(async () => {
    if (refreshing) return;
    const targets = selectedId != null ? accounts.filter((a) => a.id === selectedId) : accounts;
    if (!targets.length) {
      notify("error", "Connect a Chess.com or Lichess account first (Connect Accounts in the sidebar).");
      return;
    }
    setRefreshing(true);
    let imported = 0;
    let total: number | null = null;
    const failures: string[] = [];
    for (const a of targets) {
      try {
        const r = await api<SyncResult>(`accounts/${a.id}/sync?only_new=true`, { method: "POST" });
        imported += r.imported;
        total = r.total;
      } catch (e) {
        failures.push(`${a.username} (${platformLabel(a.platform)}): ${e instanceof ApiError ? e.message : "refresh failed"}`);
      }
    }
    setRefreshing(false);
    await reloadAccounts();
    setVersion((v) => v + 1);
    if (imported > 0) {
      notify(
        "success",
        `Imported ${imported} new game${imported === 1 ? "" : "s"}${total != null ? ` · ${total} games in your library` : ""}.`,
      );
    } else if (!failures.length) {
      notify("info", "Your game library is already up to date.");
    }
    for (const f of failures) notify("error", f);
  }, [accounts, notify, refreshing, reloadAccounts, selectedId]);

  return (
    <LibraryContext.Provider
      value={{
        user, accounts, accountsLoaded, selectedId, select, refreshing, refresh,
        version, reloadAccounts, toasts, notify, dismiss,
        setUser, editProfileOpen, setEditProfileOpen,
      }}
    >
      {children}
    </LibraryContext.Provider>
  );
}

export function useLibrary(): LibraryState {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error("useLibrary must be used inside <LibraryProvider>");
  return ctx;
}
