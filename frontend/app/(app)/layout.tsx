import type { ReactNode } from "react";
import AppShell from "@/components/shell/AppShell";

/** Every signed-in page shares the sidebar + top header shell. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
