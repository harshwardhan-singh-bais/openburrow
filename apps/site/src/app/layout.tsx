import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { Nav } from "@/components/nav";
import "./site.css";

export const metadata: Metadata = {
  title: "OpenBurrow: your coding agents, in one chat",
  description:
    "Claude Code, Codex, Gemini, OpenCode and more share one room on your machine. Mention one, hand off work, invite your team.",
};

// Clerk's widgets take the page's own tokens, so sign-in looks like the site.
const appearance = {
  variables: {
    colorPrimary: "var(--color-accent)",
    colorPrimaryForeground: "var(--color-accent-ink)",
    colorBackground: "var(--color-paper-2)",
    colorForeground: "var(--color-ink)",
    colorMutedForeground: "var(--color-muted)",
    colorInput: "var(--color-paper)",
    colorInputForeground: "var(--color-ink)",
    colorBorder: "var(--color-rule-2)",
    fontFamily: "var(--font-body)",
    borderRadius: "0",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <ClerkProvider appearance={appearance}>
      <html lang="en">
        <head>
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
          <link
            rel="stylesheet"
            href="https://fonts.googleapis.com/css2?family=Martian+Mono:wdth,wght@75..112.5,400..700&display=swap"
          />
          {/* Marks scripting on before paint, so animated lines start hidden only when they can play. */}
          <script dangerouslySetInnerHTML={{ __html: "document.documentElement.classList.add('js')" }} />
        </head>
        <body>
          <a className="skip" href="#main">Skip to content</a>
          <Nav />
          <main id="main">{children}</main>
        </body>
      </html>
    </ClerkProvider>
  );
}
