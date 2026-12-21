// Entry point: transfer-link capture (first, so the code leaves the address bar at once), the
// "Keep" bookmark mark and install offer, fonts + styles, service-worker and stale-key cleanup,
// touch guard, settings → <html>, optional dev-only fake API, render.
import "@fontsource-variable/instrument-sans/wdth.css";
import "@fontsource-variable/fraunces/soft.css";
import "./styles/app.css";
import "./styles/school.css";
import "./styles/save.css";
import "./styles/jar.css";
import "./styles/keep.css";
import "./styles/ask.css";
import "./styles/secrets.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { installTouchGuard } from "./features/workbench/drag.ts";
import { bindSettingsToDocument } from "./state/settings.ts";
import { removeKey } from "./lib/storage.ts";
import { captureKeptEntry, watchInstall } from "./lib/keep.ts";
import { captureTransferLink } from "./lib/transferLink.ts";

// `/#transfer=<code>` (Settings QR): strip the bearer code from the URL before anything else runs.
captureTransferLink();
// "Keep" (lib/keep.ts): `?b=1` (a bookmark made from its card) is noted for the boot's entry and
// leaves the address bar; and the browser's offer to install the game is kept from the start,
// as Chrome can make it long before the install toast is due.
captureKeptEntry();
watchInstall();

/**
 * Belt-and-braces for returning 2023 players: public/service-worker.js already replaces
 * the old Workbox worker, but unregister anything still registered on this origin.
 */
function unregisterServiceWorkers(): void {
  navigator.serviceWorker
    ?.getRegistrations()
    .then((regs) => Promise.all(regs.map((r) => r.unregister())))
    .catch(() => {});
}

async function start(): Promise<void> {
  unregisterServiceWorkers();
  // Keys left in localStorage by removed features. This loop can be deleted after 2027-03-01.
  for (const k of ["ia:arms", "ia:exp", "ia:coachDone", "ia:idleCard", "ia:idleTest"]) removeKey(k);
  installTouchGuard();
  bindSettingsToDocument();
  // Dev-only stand-in backend (`npx vite`, then open /?fake). Stripped from production builds.
  if (import.meta.env.DEV && location.search.includes("fake")) {
    const { installFakeApi } = await import("./dev/fakeApi.ts");
    installFakeApi();
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
