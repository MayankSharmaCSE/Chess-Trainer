import DetailedAnalysisPage from "@/components/games/review/DetailedAnalysisPage";

export const metadata = {
  title: "Detailed analysis — ChessLens",
};

export default async function GameAnalysisPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Same page container as the Game Review route, so the shared board renders at the same size.
  return (
    <div className="min-h-screen bg-[#161512] font-body text-[#E9E7E2] antialiased">
      <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 sm:py-8">
        <DetailedAnalysisPage id={id} />
      </main>
    </div>
  );
}
