"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  CircleAlert,
  Check,
  Info,
  LogOut,
  Menu,
  Pencil,
  RefreshCw,
  Settings,
  UserRound,
  X,
} from "lucide-react";
import { Avatar } from "@/components/profile/ui";
import EditProfileDialog from "./EditProfileDialog";
import { api, platformLabel, type GameSummary } from "@/lib/bff";
import { LibraryProvider, useLibrary } from "./LibraryProvider";
import { NAV_ITEMS, pageTitle } from "./nav";

const COLLAPSED_KEY = "chesslens.sidebar.collapsed";

export default function AppShell({ children }: { children: ReactNode }) {
  return (
    <LibraryProvider>
      <Shell>{children}</Shell>
    </LibraryProvider>
  );
}

function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read the persisted choice once after mount (no SSR access to storage)
      setCollapsed(localStorage.getItem(COLLAPSED_KEY) === "1");
    } catch {
      /* storage unavailable */
    }
  }, []);

  // Close the mobile drawer whenever the route changes.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- route change is an external event
  useEffect(() => setDrawerOpen(false), [pathname]);

  function toggleCollapsed() {
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      } catch {
        /* storage unavailable */
      }
      return !c;
    });
  }

  return (
    <div className="flex min-h-screen bg-ct-bg font-body text-ct-text antialiased">
      {/* Desktop sidebar */}
      <aside
        className={`sticky top-0 hidden h-screen shrink-0 border-r border-ct-border bg-ct-sidebar transition-[width] duration-200 lg:flex lg:flex-col ${
          collapsed ? "w-[72px]" : "w-64"
        }`}
      >
        <Sidebar collapsed={collapsed} onToggle={toggleCollapsed} />
      </aside>

      {/* Mobile / tablet drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setDrawerOpen(false)}
            className="absolute inset-0 bg-black/60"
          />
          <aside className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-ct-border bg-ct-sidebar">
            <Sidebar collapsed={false} onClose={() => setDrawerOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <TopHeader onOpenDrawer={() => setDrawerOpen(true)} />
        <main className="min-w-0 flex-1">{children}</main>
      </div>
      <EditProfileDialog />
      <Toaster />
    </div>
  );
}

function Logo({ collapsed }: { collapsed: boolean }) {
  return (
    <Link href="/dashboard" className="flex items-center gap-2.5 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-ct-gold">
      <span
        aria-hidden="true"
        className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-ct-gold font-chesspieces text-[22px] leading-none text-ct-bg"
      >
        ♞
      </span>
      {!collapsed && (
        <span className="font-display text-lg font-extrabold tracking-tight">
          Chess<span className="text-ct-gold">Lens</span>
        </span>
      )}
    </Link>
  );
}

function Sidebar({
  collapsed,
  onToggle,
  onClose,
}: {
  collapsed: boolean;
  onToggle?: () => void;
  onClose?: () => void;
}) {
  const pathname = usePathname();
  const { user, accounts, version } = useLibrary();
  const [latestGameId, setLatestGameId] = useState<number | null>(null);

  // "Game Analysis" opens the newest game's review.
  useEffect(() => {
    api<{ games: GameSummary[] }>("games?limit=1")
      .then((d) => setLatestGameId(d.games[0]?.id ?? null))
      .catch(() => setLatestGameId(null));
  }, [version]);

  return (
    <>
      <div className={`flex h-16 items-center border-b border-ct-border px-4 ${collapsed ? "justify-center" : "justify-between"}`}>
        <Logo collapsed={collapsed} />
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            className="rounded-lg p-2 text-ct-muted hover:bg-ct-surface hover:text-ct-text"
          >
            <X size={18} />
          </button>
        )}
      </div>

      <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-4">
        <ul className="grid gap-1">
          {NAV_ITEMS.map((item) => {
            const active = item.match(pathname);
            const href = item.key === "analysis" && latestGameId ? `/games/${latestGameId}` : item.href;
            const Icon = item.icon;
            return (
              <li key={item.key}>
                <Link
                  href={href}
                  title={collapsed ? item.label : undefined}
                  aria-current={active ? "page" : undefined}
                  className={`group relative flex h-10 items-center gap-3 rounded-[10px] px-3 text-sm font-semibold transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ct-gold ${
                    collapsed ? "justify-center px-0" : ""
                  } ${
                    active
                      ? "bg-ct-gold/12 text-ct-gold"
                      : "text-ct-muted hover:bg-ct-surface hover:text-ct-text"
                  }`}
                >
                  {active && <span aria-hidden="true" className="absolute inset-y-2 left-0 w-[3px] rounded-r bg-ct-gold" />}
                  <Icon size={18} className="shrink-0 transition-transform duration-150 group-hover:scale-110" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="border-t border-ct-border p-3">
        {!collapsed && accounts.length > 0 && (
          <ul className="mb-3 grid gap-1.5 px-1" aria-label="Connected chess accounts">
            {accounts.map((a) => (
              <li key={a.id} className="flex items-center gap-2 text-xs">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${a.status === "sync_failed" ? "bg-ct-error" : "bg-ct-success"}`}
                />
                <span className="truncate font-semibold text-ct-text">{a.username}</span>
                <span className="ml-auto shrink-0 text-ct-muted">{platformLabel(a.platform)}</span>
              </li>
            ))}
          </ul>
        )}
        {!collapsed && accounts.length === 0 && (
          <Link href="/connect" className="mb-3 block rounded-lg px-1 text-xs font-semibold text-ct-gold hover:underline">
            Connect Chess.com / Lichess →
          </Link>
        )}
        <Link
          href="/profile"
          title="Player profile"
          className={`flex items-center gap-2.5 rounded-[10px] bg-ct-card p-2 transition-colors hover:bg-ct-surface ${collapsed ? "justify-center" : ""}`}
        >
          <Avatar name={user?.username ?? "?"} src={user?.avatar_url} size="xs" className="!rounded-full" />
          {!collapsed && (
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{user?.username ?? "…"}</p>
              <p className="truncate text-xs text-ct-muted">{user?.email ?? ""}</p>
            </div>
          )}
        </Link>
        {onToggle && (
          <button
            type="button"
            onClick={onToggle}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={`mt-2 flex h-9 w-full items-center gap-2 rounded-[10px] px-3 text-xs font-semibold text-ct-muted transition-colors hover:bg-ct-surface hover:text-ct-text ${
              collapsed ? "justify-center px-0" : ""
            }`}
          >
            {collapsed ? <ChevronsRight size={16} /> : <><ChevronsLeft size={16} /> Collapse</>}
          </button>
        )}
      </div>
    </>
  );
}

function TopHeader({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  const pathname = usePathname();
  const { accounts, selectedId, select, refresh, refreshing } = useLibrary();

  return (
    <header className="sticky top-0 z-40 flex h-16 items-center gap-3 border-b border-ct-border bg-ct-bg/95 px-4 backdrop-blur sm:px-6">
      <button
        type="button"
        onClick={onOpenDrawer}
        aria-label="Open navigation"
        className="rounded-lg p-2 text-ct-muted hover:bg-ct-surface hover:text-ct-text lg:hidden"
      >
        <Menu size={20} />
      </button>
      <h1 className="truncate font-display text-lg font-bold sm:text-xl">{pageTitle(pathname)}</h1>

      <div className="ml-auto flex items-center gap-2">
        {accounts.length > 1 && (
          <label className="hidden md:block">
            <span className="sr-only">Chess account</span>
            <select
              value={selectedId ?? ""}
              onChange={(e) => select(e.target.value ? Number(e.target.value) : null)}
              className="h-9 rounded-[10px] border border-ct-border bg-ct-card px-3 text-sm font-semibold text-ct-text hover:border-ct-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ct-gold"
            >
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.username} · {platformLabel(a.platform)}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing}
          className="inline-flex h-9 items-center gap-2 rounded-[10px] bg-ct-gold px-3.5 text-sm font-bold text-ct-bg transition-colors hover:bg-ct-gold-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ct-gold disabled:opacity-70"
        >
          <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />
          <span className="hidden sm:inline">{refreshing ? "Refreshing…" : "Refresh Games"}</span>
        </button>
        <UserMenu />
      </div>
    </header>
  );
}

function UserMenu() {
  const router = useRouter();
  const { user, setEditProfileOpen } = useLibrary();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account menu"
        className="flex items-center gap-2 rounded-full border border-ct-border bg-ct-card p-1 pr-2.5 transition-colors hover:border-ct-gold/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ct-gold"
      >
        <Avatar name={user?.username ?? "?"} src={user?.avatar_url} size="sm" className="!rounded-full" />
        <span className="hidden max-w-[140px] truncate text-sm font-semibold md:block">{user?.username ?? "…"}</span>
        <ChevronDown size={14} className={`text-ct-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-12 w-64 overflow-hidden rounded-[12px] border border-ct-border bg-ct-card shadow-xl">
          <div className="flex items-center gap-3 border-b border-ct-border px-3.5 py-3">
            <Avatar name={user?.username ?? "?"} src={user?.avatar_url} size="md" className="!rounded-full" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">{user?.username ?? "…"}</p>
              <p className="truncate text-xs text-ct-muted">{user?.email ?? ""}</p>
            </div>
          </div>
          <Link role="menuitem" href="/profile" onClick={() => setOpen(false)} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm hover:bg-ct-surface focus-visible:bg-ct-surface focus-visible:outline-none">
            <UserRound size={15} className="text-ct-muted" /> View Profile
          </Link>
          <button
            role="menuitem"
            type="button"
            onClick={() => {
              setOpen(false);
              setEditProfileOpen(true);
            }}
            className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm hover:bg-ct-surface focus-visible:bg-ct-surface focus-visible:outline-none"
          >
            <Pencil size={15} className="text-ct-muted" /> Edit Profile
          </button>
          <Link role="menuitem" href="/settings" onClick={() => setOpen(false)} className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm hover:bg-ct-surface focus-visible:bg-ct-surface focus-visible:outline-none">
            <Settings size={15} className="text-ct-muted" /> Account Settings
          </Link>
          <button
            role="menuitem"
            type="button"
            onClick={logout}
            className="flex w-full items-center gap-2.5 border-t border-ct-border px-3.5 py-2.5 text-left text-sm text-ct-error hover:bg-ct-surface"
          >
            <LogOut size={15} /> Logout
          </button>
        </div>
      )}
    </div>
  );
}

function Toaster() {
  const { toasts, dismiss } = useLibrary();
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-4 right-4 z-[60] grid w-[min(360px,calc(100vw-2rem))] gap-2">
      {toasts.map((t) => {
        const Icon = t.kind === "success" ? Check : t.kind === "error" ? CircleAlert : Info;
        const tone =
          t.kind === "success" ? "text-ct-success" : t.kind === "error" ? "text-ct-error" : "text-ct-gold";
        return (
          <div
            key={t.id}
            role={t.kind === "error" ? "alert" : "status"}
            className="pointer-events-auto flex items-start gap-3 rounded-[12px] border border-ct-border bg-ct-card p-3.5 text-sm shadow-xl animate-in fade-in slide-in-from-bottom-2"
          >
            <Icon size={18} className={`mt-0.5 shrink-0 ${tone}`} />
            <p className="flex-1">{t.message}</p>
            <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss" className="text-ct-muted hover:text-ct-text">
              <X size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
