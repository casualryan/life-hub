import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { Capture } from "./Capture.tsx";
import { FocusWindow } from "./Focus.tsx";
import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  location.hash === "#capture" ? <Capture />
  : location.hash.startsWith("#focus-") ? <FocusWindow kind={location.hash.includes("pill") ? "pill" : "cover"} timer={location.hash.endsWith("-timer")} />
  : <App />,
);
