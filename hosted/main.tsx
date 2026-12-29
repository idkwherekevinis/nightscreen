import { createRoot } from "react-dom/client"
import { setApiTransport } from "@/lib/api"
import { App } from "@/hosted/app"
import { createConnection } from "@/hosted/connection"
import { isPhoneOrTablet } from "@/hosted/device"
import "./styles.css"

const connection = createConnection({ phone: isPhoneOrTablet(navigator) })
setApiTransport(connection.transport)
connection.start()

createRoot(document.getElementById("root")!).render(
  <App connection={connection} page={location.pathname.startsWith("/remote") ? "remote" : "dashboard"} />,
)
