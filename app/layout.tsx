import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Signal Leads",
  description: "Signal-based lead generation: find and rank companies likely to need a B2B product soon, with cited evidence.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
