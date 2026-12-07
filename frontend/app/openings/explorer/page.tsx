import OpeningExplorerClient, { type Tab } from "@/components/openings/OpeningExplorerClient";

export const metadata = {
  title: "Chess Opening Explorer — ChessLens",
  description:
    "Explore every ECO opening and variation on an interactive board: search, move tree, theory, traps, statistics from real games, learning and practice modes, and your own repertoire.",
};

const TABS: Tab[] = ["explore", "learn", "practice", "traps", "repertoire"];

export default async function OpeningsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const tab = TABS.includes(one("tab") as Tab) ? (one("tab") as Tab) : "explore";
  const line = (one("line") ?? "").split(",").filter((m) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m)).slice(0, 80);
  const opening = Number(one("opening")) || null;
  const trap = one("trap") ?? null;
  return (
    <div className="min-h-screen bg-[#1E1D1A] font-body text-[#E9E7E2] antialiased selection:bg-emerald-500 selection:text-white">
      <OpeningExplorerClient initialTab={trap ? "traps" : tab} initialLine={line} initialOpening={opening} initialTrap={trap} />
    </div>
  );
}
