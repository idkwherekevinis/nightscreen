import type { Metadata } from "next"
import { Figtree, Syne } from "next/font/google"
import "./globals.css"

const fig = Figtree({
  variable: "--font-figtree",
  subsets: ["latin"],
})

const syne = Syne({
  variable: "--font-syne",
  subsets: ["latin"],
})

export const metadata: Metadata = {
  title: "Nightscreen",
  description:
    "Hands-off anime TV from your shelf, playing in the background on Linux, macOS and Windows.",
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${fig.variable} ${syne.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col font-sans">{children}</body>
    </html>
  )
}
