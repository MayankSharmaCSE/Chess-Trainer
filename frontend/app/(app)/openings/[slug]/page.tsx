import CourseTrainer, { type Mode } from "@/components/openings/training/CourseTrainer";

export const metadata = {
  title: "Opening Training — ChessLens",
};

const MODES: Mode[] = ["overview", "learn", "practice", "memory", "review", "variations", "arena", "streak"];

export default async function CoursePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const mode = typeof sp.mode === "string" && MODES.includes(sp.mode as Mode) ? (sp.mode as Mode) : "overview";
  return (
    <div className="min-h-full font-body text-[#E9E7E2] antialiased selection:bg-emerald-500 selection:text-white">
      <CourseTrainer key={slug} slug={slug} initialMode={mode} />
    </div>
  );
}
