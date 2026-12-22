import { BellRing, BrainCircuit, ChartColumn, ChartLine, ClipboardCheck, GitCompare, History, House, Inbox, Plug, Timer, Trophy, Users, WandSparkles } from "lucide-react";

/** The navigation by work stage; settings sit at the bottom. */
export const NAV_GROUPS = [
  { key: null, items: [{ href: "/", key: "home", icon: House }] },
  {
    key: "ads",
    items: [
      { href: "/leads", key: "leads", icon: Inbox },
      { href: "/approvals", key: "approvals", icon: ClipboardCheck },
      { href: "/accounts", key: "accounts", icon: ChartColumn },
      { href: "/stats", key: "stats", icon: ChartLine },
      { href: "/manager", key: "manager", icon: BrainCircuit },
      { href: "/compare", key: "compare", icon: GitCompare },
      { href: "/winners", key: "winners", icon: Trophy },
      { href: "/alerts", key: "alerts", icon: BellRing },
      { href: "/changes", key: "changes", icon: History },
      { href: "/generator", key: "generator", icon: WandSparkles },
    ],
  },
  {
    key: "settings",
    items: [
      { href: "/integrations", key: "integrations", icon: Plug },
      { href: "/settings/leads", key: "leadSettings", icon: Timer },
      { href: "/team", key: "team", icon: Users },
    ],
  },
] as const;
