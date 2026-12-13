import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { startAccess } from "./lib/access.ts";
import { watchKeyboard } from "./lib/keyboard.ts";

if (location.hostname === "localhost") {
  // localhost can also lead to a page that an agent serves, so the key is only kept under 127.0.0.1.
  location.replace(`${location.protocol}//127.0.0.1:${location.port}${location.pathname}${location.search}${location.hash}`);
} else {
  startAccess();
  watchKeyboard();
  createRoot(document.getElementById("root")!).render(<App />);
}
