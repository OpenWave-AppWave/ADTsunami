import { BellRing, BrainCircuit, ChartLine, ClipboardCheck, House, Inbox, Lightbulb, Megaphone, Microscope, Plug, Timer, Users, WandSparkles } from "lucide-react";

/** The navigation by work stage; settings sit at the bottom. */
export const NAV_GROUPS = [
  { key: null, items: [{ href: "/", key: "home", icon: House }] },
  {
    key: "ads",
    items: [
      { href: "/leads", key: "leads", icon: Inbox },
      { href: "/approvals", key: "approvals", icon: ClipboardCheck },
      { href: "/campaigns", key: "campaigns", icon: Megaphone },
      { href: "/generator", key: "generator", icon: WandSparkles },
      { href: "/inspirations", key: "inspirations", icon: Lightbulb },
      { href: "/manager", key: "manager", icon: BrainCircuit },
      { href: "/analysis", key: "analysis", icon: Microscope },
      { href: "/stats", key: "stats", icon: ChartLine },
      { href: "/alerts", key: "alerts", icon: BellRing },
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

/** Pages under the menu's "Campaigns", reached by its tabs (`CampaignTabs`) and the command palette. */
export const CAMPAIGN_PAGES = [
  { href: "/campaigns/forms", key: "forms" },
  { href: "/accounts", key: "accounts" },
  { href: "/winners", key: "winners" },
  { href: "/compare", key: "compare" },
  { href: "/changes", key: "changes" },
] as const;

/** The other tabs of the analysis, reached from it and by the command palette. */
export const ANALYSIS_PAGES = [
  { href: "/analysis/details", key: "analysisDetails" },
  { href: "/analysis/reports", key: "reports" },
] as const;
