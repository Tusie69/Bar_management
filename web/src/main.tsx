import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import { App } from "./app/app"
import { EnvBanner } from "./components/env-banner"
import { recordCrash } from "./services/incident/capture"

createRoot(document.getElementById("root")!, {
  // Nhật ký sự cố: màn hình trắng hoặc trang lỗi của router đều đi qua hai chỗ này.
  onUncaughtError: (error) => {
    console.error(error)
    recordCrash(error, "Màn hình bị trắng")
  },
  onCaughtError: (error) => {
    console.error(error)
    recordCrash(error, "Màn hình báo lỗi, không mở được")
  },
}).render(
  <StrictMode>
    {/* TU-41: đứng ngoài router để mọi cổng (/admin, /letan, /phucvu, /chebien…) đều có. */}
    <EnvBanner />
    <App />
  </StrictMode>,
)
