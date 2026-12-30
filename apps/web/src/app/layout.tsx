import "@fontsource/barlow-semi-condensed/latin-400.css";
import "@fontsource/barlow-semi-condensed/latin-500.css";
import "@fontsource/barlow-semi-condensed/latin-600.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { getUser } from "../api";
import { Header } from "../components/header";
import "./globals.css";

export const metadata: Metadata = { title: "DROPSLOP" };
export const viewport: Viewport = { themeColor: "#171614", colorScheme: "dark" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await getUser();
  return (
    // Browser extensions add attributes to this tag before React loads. Only affects this one tag.
    <html lang="en" suppressHydrationWarning>
      <body>
        <Header login={user?.login ?? null} signedOut={user === null} />
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </body>
    </html>
  );
}
