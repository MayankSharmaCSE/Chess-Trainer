import TrainingClient from "@/components/training/TrainingClient";

export const metadata = {
  title: "Training — ChessLens",
};

export default function TrainingPage() {
  return (
    <div className="min-h-full font-body text-[#E9E7E2] antialiased">
      <TrainingClient />
    </div>
  );
}
