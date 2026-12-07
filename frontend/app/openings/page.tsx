import OpeningLibrary from "@/components/openings/training/OpeningLibrary";

export const metadata = {
  title: "Opening Training — ChessLens",
  description:
    "Learn chess openings lesson by lesson on an interactive board, then train them in Practice, Arena and Streak modes. Track progress and build your repertoire.",
};

export default function OpeningTrainingPage() {
  return (
    <div className="min-h-screen bg-[#1E1D1A] font-body text-[#E9E7E2] antialiased selection:bg-emerald-500 selection:text-white">
      <OpeningLibrary />
    </div>
  );
}
