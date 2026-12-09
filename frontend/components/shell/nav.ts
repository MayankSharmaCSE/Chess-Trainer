import {
  BookOpen,
  Crown,
  Dumbbell,
  FileUp,
  LayoutDashboard,
  Library,
  Link2,
  Microscope,
  Swords,
  Target,
  UserRound,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  key: string;
  label: string;
  href: string;
  icon: LucideIcon;
  /** Is this item the current page? */
  match: (pathname: string) => boolean;
}

const starts = (prefix: string) => (p: string) => p === prefix || p.startsWith(`${prefix}/`);

/**
 * Every feature of the app, in sidebar order. "Game Analysis" points at the
 * newest game's review (resolved at runtime; see AppShell), and is the
 * active item on any single-game page.
 */
export const NAV_ITEMS: NavItem[] = [
  { key: "home", label: "Home", href: "/dashboard", icon: LayoutDashboard, match: starts("/dashboard") },
  { key: "library", label: "Game Library", href: "/games", icon: Library, match: (p) => p === "/games" },
  { key: "analysis", label: "Game Analysis", href: "/games", icon: Microscope, match: (p) => /^\/games\/\d+/.test(p) },
  { key: "upload", label: "PGN Upload", href: "/upload", icon: FileUp, match: starts("/upload") },
  { key: "openings", label: "Opening Training", href: "/openings", icon: BookOpen, match: starts("/openings") },
  { key: "endgame", label: "Endgame Drills", href: "/endgame", icon: Crown, match: starts("/endgame") },
  { key: "training", label: "Mistake Drills", href: "/training", icon: Dumbbell, match: starts("/training") },
  { key: "bots", label: "AI Bot Arena", href: "/bots", icon: Swords, match: starts("/bots") },
  { key: "weaknesses", label: "Weakness Map", href: "/weaknesses", icon: Target, match: starts("/weaknesses") },
  { key: "profile", label: "Player Profile", href: "/profile", icon: UserRound, match: starts("/profile") },
  { key: "connect", label: "Connect Accounts", href: "/connect", icon: Link2, match: starts("/connect") },
];

/** Title shown in the top header for the current page. */
export function pageTitle(pathname: string): string {
  if (pathname === "/dashboard") return "My Games";
  if (pathname.startsWith("/settings")) return "Account Settings";
  if (/^\/games\/\d+\/analysis/.test(pathname)) return "Interactive Analysis";
  if (/^\/games\/\d+/.test(pathname)) return "Game Review";
  return NAV_ITEMS.find((n) => n.match(pathname))?.label ?? "ChessLens";
}
