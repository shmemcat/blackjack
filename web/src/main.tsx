import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/components.css";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { AppProvider } from "./context/AppContext";
import { ThemeProvider } from "./context/ThemeContext";
import { App } from "./App";

const rawBase = import.meta.env.BASE_URL.replace(/\/$/, "");

function registerServiceWorker() {
  if (
    import.meta.env.MODE === "test" ||
    !("serviceWorker" in navigator) ||
    !window.isSecureContext
  ) {
    return;
  }
  const register = () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, {
        scope: import.meta.env.BASE_URL,
      })
      .catch(() => {});
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

async function start() {
  if (document.fonts) {
    let timeout: number | undefined;
    try {
      await Promise.race([
        Promise.allSettled([
          document.fonts.load('700 1em "Josefin Sans"'),
          document.fonts.load('400 1em "Outfit"'),
          document.fonts.load('600 1em "Outfit"'),
        ]),
        new Promise<void>((resolve) => {
          timeout = window.setTimeout(resolve, 3000);
        }),
      ]);
    } catch {
      // Keep the app usable if a font download fails.
    } finally {
      window.clearTimeout(timeout);
    }
  }

  registerServiceWorker();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <BrowserRouter basename={rawBase || undefined}>
        <ThemeProvider>
          <ErrorBoundary>
            <AppProvider>
              <App />
            </AppProvider>
          </ErrorBoundary>
        </ThemeProvider>
      </BrowserRouter>
    </StrictMode>,
  );
}

void start();
