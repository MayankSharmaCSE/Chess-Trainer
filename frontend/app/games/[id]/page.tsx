import GameReview from "@/components/games/review/GameReview";

export const metadata = {
  title: "Game review — ChessLens",
};

export default async function GamePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="min-h-screen bg-[#1E1D1A] font-body text-[#E9E7E2] antialiased">
      <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 sm:py-8">
        <GameReview id={id} />
      </main>
    </div>
  );
}