import GameLibrary from "@/components/games/GameLibrary";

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
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6 lg:px-8">
      <GameLibrary initialAccountId={initialAccountId} />
    </div>
  );
}
