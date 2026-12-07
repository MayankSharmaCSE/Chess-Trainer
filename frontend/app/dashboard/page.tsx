import Link from "next/link";
import DashboardBackground from "@/components/dashboard/DashboardBackground";
import DashboardClient from "@/components/dashboard/DashboardClient";
import ProgressChart from "@/components/progress/ProgressChart";

export const metadata = {
  title: "Dashboard — ChessLens",
};

// Every button gets a 1px border (transparent on the filled ones) so all of
// them share the same box height and their labels sit on one baseline.
const QUICK_LINKS = [
  { href: "/bots", label: "AI Bot Arena", icon: "⚔", className: "border-transparent bg-emerald-600 text-white hover:bg-emerald-500 focus-visible:outline-emerald-600" },
  { href: "/endgame", label: "Endgame Drills", icon: "♞", className: "border-transparent bg-violet-600 text-white hover:bg-violet-500 focus-visible:outline-violet-600" },
  { href: "/openings", label: "Opening Training", icon: "♜", className: "border-transparent bg-amber-500 text-slate-950 hover:bg-amber-400 focus-visible:outline-amber-500" },
  { href: "/weaknesses", label: "Open weakness map", className: "border-transparent bg-sky-500 text-slate-950 hover:bg-sky-400 focus-visible:outline-sky-400" },
  { href: "/connect", label: "Connect account", className: "border-slate-700/70 bg-[#111A2E]/80 text-slate-100 backdrop-blur-sm hover:border-slate-500 focus-visible:outline-slate-300" },
  { href: "/games", label: "Game library", className: "border-slate-700/70 bg-[#111A2E]/80 text-slate-100 backdrop-blur-sm hover:border-slate-500 focus-visible:outline-slate-300" },
  { href: "/profile", label: "Player profile", className: "border-transparent bg-[#C8372D] text-white hover:bg-[#AD2C23] focus-visible:outline-[#C8372D]" },
];

export default function DashboardPage() {
  return (
    <div className="min-h-screen bg-[#0B1120] font-body text-slate-100 antialiased">
      <DashboardBackground />
      <main className="relative z-10 mx-auto w-full max-w-[960px] px-5 py-12">
        <p className="text-sm text-slate-400">
          <Link href="/#top" className="underline underline-offset-2 hover:text-slate-100">Home</Link>
          {" / Dashboard"}
        </p>
        <h1 className="mt-2 font-display text-[clamp(1.8rem,3.4vw,2.6rem)] font-extrabold tracking-[-0.01em]">
          Dashboard
        </h1>
        <div className="mt-6 rounded-[18px] border border-slate-700/70 bg-[#111A2E]/80 p-5 shadow-[0_10px_36px_rgba(0,0,0,0.10)] backdrop-blur-md">
          <DashboardClient />
        </div>
        {/* AI Chess Bot Arena Banner */}
        <div className="mt-6 overflow-hidden rounded-[18px] border border-slate-800 bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-[#0B1120] p-6 text-white shadow-lg">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-0.5 text-xs font-semibold text-emerald-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                New Feature
              </div>
              <h2 className="mt-2 font-display text-xl font-bold text-white">AI Chess Bot Arena</h2>
              <p className="mt-1 text-sm text-slate-300">
                Play against 9 calibrated AI bots (ratings 400 to 2000), see real-time moves, and analyze your performance with Stockfish.
              </p>
            </div>
            <Link
              href="/bots"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 shrink-0"
            >
              <span>Enter Arena</span>
              <span>⚔</span>
            </Link>
          </div>
        </div>
        {/* Endgame Drills Banner */}
        <div className="mt-6 overflow-hidden rounded-[18px] border border-slate-800 bg-gradient-to-r from-[#101A2E] via-[#16233A] to-[#0B1120] p-6 text-white shadow-lg">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-violet-500/30 bg-violet-500/10 px-3 py-0.5 text-xs font-semibold text-violet-300">
                <span className="h-1.5 w-1.5 rounded-full bg-violet-400 animate-pulse" />
                New Feature
              </div>
              <h2 className="mt-2 font-display text-xl font-bold text-white">Endgame Drills</h2>
              <p className="mt-1 text-sm text-slate-300">
                Master rook mates, the bishop &amp; knight W-pattern, two-knight coordination and pawn promotion — 20 verified positions with hints and star scoring.
              </p>
            </div>
            <Link
              href="/endgame"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-violet-500 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-violet-400 shrink-0"
            >
              <span>Master the Endgame</span>
              <span>♞</span>
            </Link>
          </div>
        </div>
        <div className="mt-6 rounded-[18px] border border-slate-700/70 bg-[#111A2E]/80 p-5 shadow-[0_10px_36px_rgba(0,0,0,0.10)] backdrop-blur-md sm:p-6">
          <h2 className="font-display text-xl font-bold">Progress over time</h2>
          <p className="mt-1 text-sm text-slate-400">
            Rating, accuracy and mistakes per game — plus training completion.
          </p>
          <div className="mt-4">
            <ProgressChart />
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-3 text-sm">
          {QUICK_LINKS.map(({ href, label, icon, className }) => (
            <Link
              key={href}
              href={href}
              className={`inline-flex h-11 flex-1 basis-auto items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] border px-4 font-semibold leading-none transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${className}`}
            >
              <span>{label}</span>
              {icon && <span aria-hidden="true">{icon}</span>}
            </Link>
          ))}
        </div>
      </main>
    </div>
  );
}
