"use client";

import { classMeta } from "@/lib/review";

/** Icon chip for a move classification (color + symbol, no branding). */
export function ClassificationIcon({
  classification,
  size = 18,
}: {
  classification: string | null | undefined;
  size?: number;
}) {
  const meta = classMeta(classification);
  if (!meta) return null;
  return (
    <span
      aria-hidden="true"
      className="grid flex-none place-items-center rounded-full font-bold leading-none text-[#1E1D1A]"
      style={{
        width: size,
        height: size,
        backgroundColor: meta.color,
        fontSize: Math.max(9, size * 0.52),
      }}
    >
      {meta.icon}
    </span>
  );
}

/** Full badge: icon + label, tinted for the dark review theme. */
export default function MoveClassification({
  classification,
  size = "md",
}: {
  classification: string | null | undefined;
  size?: "sm" | "md";
}) {
  const meta = classMeta(classification);
  if (!meta) return null;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-semibold ${
        size === "sm" ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"
      }`}
      style={{ backgroundColor: `${meta.color}22`, color: meta.color }}
    >
      <ClassificationIcon classification={classification} size={size === "sm" ? 14 : 17} />
      {meta.label}
    </span>
  );
}