import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { ConnectScreen } from "@/components/connect-screen"
import { isLoopbackHost } from "@/lib/setup"

export default async function Home() {
  if (!isLoopbackHost((await headers()).get("host"))) redirect("/remote")
  return <ConnectScreen />
}
