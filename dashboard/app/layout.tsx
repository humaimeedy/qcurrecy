import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const host =
    requestHeaders.get("x-forwarded-host") ??
    requestHeaders.get("host") ??
    "localhost:3000";
  const protocol =
    requestHeaders.get("x-forwarded-proto") ??
    (host.startsWith("localhost") || host.startsWith("127.0.0.1")
      ? "http"
      : "https");
  const origin = `${protocol}://${host}`;

  return {
    title: "Q-Currency Protocol Observatory",
    description:
      "Interactive dashboard for the reserve-backed Q-Currency QT1 simulation, local verification, and settlement evidence.",
    icons: {
      icon: "/og.png",
      shortcut: "/og.png",
    },
    openGraph: {
      title: "Q-Currency Protocol Observatory",
      description:
        "See quantum transfer evidence and permissioned reserve settlement working together.",
      images: [
        {
          url: `${origin}/og.png`,
          width: 1800,
          height: 1000,
          alt: "Q-Currency Protocol Observatory",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "Q-Currency Protocol Observatory",
      description:
        "Interactive QT1 simulation and reserve settlement evidence.",
      images: [`${origin}/og.png`],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
