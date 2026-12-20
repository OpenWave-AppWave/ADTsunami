import type { ReactNode } from "react";
import { AppFrame } from "@/components/app-frame";
import { requireMember } from "@/lib/session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { user } = await requireMember();
  return <AppFrame user={{ id: user.id, name: user.name, email: user.email }}>{children}</AppFrame>;
}
