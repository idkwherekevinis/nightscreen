import type { Metadata } from "next"
import { THEME_SCRIPT } from "@/lib/theme"
import "./globals.css"

export const metadata: Metadata = {
  title: "Nightscreen",
  description:
    "Hands-off TV from your shelf of movies and shows, playing in the background on Linux, macOS and Windows.",
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // The head script sets data-theme before paint, so React must not
    // flag the attribute as a mismatch.
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col font-sans">{children}</body>
    </html>
  )
}
