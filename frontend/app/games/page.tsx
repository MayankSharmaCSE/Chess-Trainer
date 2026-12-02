import Link from "next/link";
import BackButton from "@/components/nav/BackButton";
import GamesClient from "@/components/games/GamesClient";

export const metadata = {
  title: "Game library — ChessLens",
};

export default async function GamesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { account } = await searchParams;
  const initialAccountId = typeof account === "string" ? Number(account) || null : null;
  return (
    <div className="min-h-screen bg-[#0B1120] font-body text-slate-100 antialiased">
      <main className="mx-auto w-full max-w-[860px] px-5 py-12">
        <BackButton fallbackHref="/dashboard" />
        <p className="mt-4 text-sm text-slate-400">
          <Link href="/dashboard" className="underline underline-offset-2 hover:text-slate-100">
            Dashboard
          </Link>
          {" / Games"}
        </p>
        <h1 className="mt-2 font-display text-[clamp(1.8rem,3.4vw,2.6rem)] font-extrabold tracking-[-0.01em]">
          Game library
        </h1>
        <div className="mt-6">
          <GamesClient initialAccountId={initialAccountId} />
        </div>
      </main>
    </div>
  );
}
