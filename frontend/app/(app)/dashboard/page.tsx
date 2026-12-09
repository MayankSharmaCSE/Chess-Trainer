import GameLibrary from "@/components/games/GameLibrary";
import ProgressChart from "@/components/progress/ProgressChart";

export const metadata = {
  title: "My Games — ChessLens",
};

/** Home: the game library first; every other feature is in the sidebar. */
export default function DashboardPage() {
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6 lg:px-8">
      <GameLibrary />
      <details className="group mt-8 rounded-[14px] border border-ct-border bg-ct-card">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 sm:p-5">
          <span>
            <span className="block font-display text-lg font-bold">Progress over time</span>
            <span className="block text-sm text-ct-muted">Rating, accuracy and mistakes per game — plus training completion.</span>
          </span>
          <span aria-hidden="true" className="text-ct-muted transition-transform group-open:rotate-180">⌄</span>
        </summary>
        <div className="border-t border-ct-border p-4 sm:p-5">
          <ProgressChart />
        </div>
      </details>
    </div>
  );
}
