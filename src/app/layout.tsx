import type { Metadata } from "next"
import { JetBrains_Mono, Jersey_25 } from "next/font/google"
import "./globals.css"

/** Monospace for everything you read and press. */
const mono = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
})

/** Chunky pixel type for names and the wordmark. */
const pixel = Jersey_25({
  variable: "--font-jersey",
  weight: "400",
  subsets: ["latin"],
})

export const metadata: Metadata = {
  title: "Nightscreen",
  description:
    "Hands-off anime TV from your shelf, playing in the background on Linux, macOS and Windows.",
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${mono.variable} ${pixel.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col font-sans">{children}</body>
    </html>
  )
}
