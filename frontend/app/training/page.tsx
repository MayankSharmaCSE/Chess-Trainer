import Link from "next/link";
import BackButton from "@/components/nav/BackButton";
import TrainingClient from "@/components/training/TrainingClient";

export const metadata = {
  title: "Training — ChessLens",
};

export default function TrainingPage() {
  return (
    <div className="min-h-screen bg-[#0B1120] font-body text-slate-100 antialiased">
      <main className="mx-auto w-full max-w-[960px] px-5 py-12">
        <BackButton fallbackHref="/dashboard" />
        <p className="mt-4 text-sm text-slate-400">
          <Link href="/dashboard" className="underline underline-offset-2 hover:text-slate-100">
            Dashboard
          </Link>
          {" / Training"}
        </p>
        <h1 className="mt-2 font-display text-[clamp(1.8rem,3.4vw,2.6rem)] font-extrabold tracking-[-0.01em]">
          Personalized drills
        </h1>
        <p className="mt-2 text-[15px] text-slate-400">
          Positions you got wrong in your own games. Find Stockfish&apos;s best move — worst blunders first.
        </p>
        <div className="mt-6">
          <TrainingClient />
        </div>
      </main>
    </div>
  );
}
