import "@fontsource/barlow-semi-condensed/latin-400.css";
import "@fontsource/barlow-semi-condensed/latin-500.css";
import "@fontsource/barlow-semi-condensed/latin-600.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Header } from "../components/header";
import "./globals.css";

export const metadata: Metadata = { title: "DROPSLOP" };
export const viewport: Viewport = { themeColor: "#171614", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Header />
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </body>
    </html>
  );
}
