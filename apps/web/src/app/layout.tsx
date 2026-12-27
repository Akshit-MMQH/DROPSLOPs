import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "DROPSLOP" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: "3rem" }}>{children}</body>
    </html>
  );
}
