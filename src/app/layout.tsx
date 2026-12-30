import type { Metadata } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";

import { DesktopProvider } from "@/components/desktop-context";
import { Toaster } from "@/components/toast";
import { fontVariables } from "@/fonts";
import { isDesktopApp } from "@/lib/desktop";
import { COLOR_SCHEME_COOKIE, parseColorScheme } from "@/lib/ui-preferences";

import "./globals.css";

export function generateMetadata(): Metadata {
  return {
    title: { default: "Casefile Jobs", template: "%s · Casefile Jobs" },
    description: isDesktopApp() ? "Your job search, on this computer." : "Your job search, on your server.",
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Every page renders per request: its scripts carry that request's CSP nonce (E11-5).
  await connection();
  // Light or dark as chosen in the sidebar; without a choice, the system's.
  const scheme = parseColorScheme((await cookies()).get(COLOR_SCHEME_COOKIE)?.value);
  return (
    <html lang="en" data-theme={scheme} className={`${fontVariables} h-full antialiased`}>
      <body className="min-h-full">
        <DesktopProvider desktop={isDesktopApp()}>{children}</DesktopProvider>
        <Toaster />
      </body>
    </html>
  );
}
