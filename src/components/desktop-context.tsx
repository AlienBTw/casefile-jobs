"use client";

import { createContext, useContext, type ReactNode } from "react";

// Whether the screen is served by the desktop app, on the user's own computer
// (isDesktopApp in src/lib/desktop.ts), so the wording can say "on this
// computer" rather than "your server". False without a provider, as on a server.

const DesktopContext = createContext(false);

export function DesktopProvider({ desktop, children }: { desktop: boolean; children: ReactNode }) {
  return <DesktopContext value={desktop}>{children}</DesktopContext>;
}

export const useInDesktopApp = () => useContext(DesktopContext);
