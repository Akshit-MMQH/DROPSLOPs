import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { getUser } from "../api";
import { Footer } from "../components/footer";
import { Header } from "../components/header";
import { SmoothScroll } from "../components/smooth-scroll";
import { readSettings } from "../settings";
import "./globals.css";

export const metadata: Metadata = { title: "DROPSLOP" };
export const viewport: Viewport = { themeColor: "#000000", colorScheme: "dark" };

const wide = localFont({
  src: "../../node_modules/@fontsource-variable/zalando-sans-expanded/files/zalando-sans-expanded-latin-wght-normal.woff2",
  weight: "200 900",
  variable: "--wide",
  fallback: ["Wide stand-in", "sans-serif"],
  adjustFontFallback: false,
});
const sans = localFont({
  src: "../../node_modules/@fontsource-variable/zalando-sans/files/zalando-sans-latin-wght-normal.woff2",
  weight: "200 900",
  variable: "--sans",
});
const mono = localFont({
  src: "../../node_modules/@fontsource-variable/roboto-mono/files/roboto-mono-latin-wght-normal.woff2",
  weight: "100 700",
  variable: "--mono",
  fallback: ["Mono stand-in", "ui-monospace", "monospace"],
  adjustFontFallback: false,
});

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page depends on who asks for it, and the settings only exist while the server runs, not during a build.
  await connection();
  const user = await getUser();
  return (
    // Browser extensions add attributes to this tag before React loads. Only affects this one tag.
    // Every page starts at its top. The header keeps `data-top` up to date from there.
    <html
      lang="en"
      className={`${wide.variable} ${sans.variable} ${mono.variable}`}
      data-top=""
      suppressHydrationWarning
    >
      <body>
        <SmoothScroll />
        <Header login={user?.login ?? null} signedOut={user === null} />
        <main id="main" tabIndex={-1}>
          {children}
        </main>
        <Footer sites={readSettings().sites.host} signedOut={user === null} />
      </body>
    </html>
  );
}
