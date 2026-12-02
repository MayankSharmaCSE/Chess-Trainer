import TrainingClient from "@/components/training/TrainingClient";

export const metadata = {
  title: "Training — ChessLens",
};

export default function TrainingPage() {
  return (
    <div className="min-h-screen bg-[#1E1D1A] font-body text-[#E9E7E2] antialiased">
      <TrainingClient />
    </div>
  );
}
