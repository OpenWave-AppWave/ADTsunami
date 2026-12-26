import type { Metadata, Viewport } from "next";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { ThemeProvider } from "next-themes";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { InputModality } from "@/components/input-modality";
import { Messages } from "@/components/messages";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Locale } from "@/lib/locale";
import "./globals.css";

// Almanach type (design-system/DESIGN.md, Type): IBM Plex Sans for words and figures (tabular), IBM Plex Mono only for
// codes, identifiers and keys; two weights, latin-ext. next/font adds a metric-matched fallback, so the swap does not
// shift layout.
const plexSans = IBM_Plex_Sans({ subsets: ["latin", "latin-ext"], weight: ["400", "500"], variable: "--font-plex-sans" });
// Not loaded ahead: most pages show no code at all, and the browser fetches it where one does.
const plexMono = IBM_Plex_Mono({ subsets: ["latin", "latin-ext"], weight: ["400", "500"], variable: "--font-plex-mono", preload: false });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("meta");
  return { title: { default: "ADTsunami", template: "%s · ADTsunami" }, description: t("description") };
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfaf8" },
    { media: "(prefers-color-scheme: dark)", color: "#191714" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [locale, timeZone, nonce] = await Promise.all([getLocale(), getTimeZone(), headers().then((h) => h.get("x-nonce") ?? undefined)]);
  return (
    <html lang={locale} className={`${plexSans.variable} ${plexMono.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="min-h-full font-sans">
        <InputModality />
        <Messages locale={locale as Locale} timeZone={timeZone}>
          {/* The theme script runs before hydration: it needs the page's CSP nonce (src/proxy.ts). */}
          <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange nonce={nonce}>
            <TooltipProvider>{children}</TooltipProvider>
          </ThemeProvider>
        </Messages>
      </body>
    </html>
  );
}
