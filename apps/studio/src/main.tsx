import { createRoot } from "react-dom/client";
import { api } from "./api.ts";
import { App } from "./App.tsx";
import { MotionProvider } from "./motion.tsx";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";
import "@fontsource/dm-serif-display/400.css";
import "./tailwind.css";
import "./styles.css";
// Links to other sites open in the person's browser: Blender's window can't show them (and a plain browser tab
// would leave Loranze). Every page, every link: one listener.
document.addEventListener("click", (e) => {
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || e.defaultPrevented || !/^https?:$/.test(a.protocol) || a.origin === location.origin) return;
  e.preventDefault();
  api.openUrl(a.href).then((r) => { if (!r.opened) window.open(a.href, "_blank", "noopener"); }).catch(() => window.open(a.href, "_blank", "noopener"));
}, true);

createRoot(document.getElementById("root")!).render(<MotionProvider><App /></MotionProvider>);
