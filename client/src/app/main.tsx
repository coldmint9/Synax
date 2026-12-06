import { RuntimeAccessGate } from "../features/runtime/RuntimeAccessGate";
import { DataMigrationGate } from "../features/data-migration/DataMigrationGate";
import { StorageUpgradeGate } from "../features/storage-upgrade/StorageUpgradeGate";
import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/noto-sans-sc/wght.css";
import "../index.css";
import "../shared/design/fonts.css";
import "katex/dist/katex.min.css";
import { hydrateShellPreferences } from "../shared/state/shellStore";
import {
  hydrateThemePreferences,
  startThemeRuntime,
} from "../shared/state/themeStore";
import { installScrollRevealScrollbar } from "../shared/lib/scrollRevealScrollbar";
import { ErrorToastBridge } from "../shared/ui/ErrorToastBridge";
import { ToastContainer } from "../shared/ui/ToastContainer";
import { AnimateUIProvider } from "../shared/design/animateMotion";

hydrateThemePreferences();
hydrateShellPreferences();
installScrollRevealScrollbar();
const stopThemeRuntime = startThemeRuntime();
if (import.meta.hot) import.meta.hot.dispose(stopThemeRuntime);

function bootstrap() {
  ReactDOM.createRoot(document.getElementById("app")!).render(
    <React.StrictMode>
      <BrowserRouter>
        <AnimateUIProvider>
          <ErrorToastBridge />
          <ToastContainer />
          <RuntimeAccessGate>
            { }
            <DataMigrationGate>
              { }
              <StorageUpgradeGate>
                <App />
              </StorageUpgradeGate>
            </DataMigrationGate>
          </RuntimeAccessGate>
        </AnimateUIProvider>
      </BrowserRouter>
    </React.StrictMode>,
  );
}

bootstrap();
