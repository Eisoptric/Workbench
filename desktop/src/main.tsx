// Sets the language first: modules imported after it may work out their text as they load.
import "./application/language";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Pointer } from "./presentation/pointer/Pointer";
import { ResearchApp } from "./presentation/shell/ResearchApp";
// Bundle the typefaces with the desktop app so no document text or requests go to a font host.
import "@fontsource-variable/cormorant-garamond";
import "@fontsource-variable/eb-garamond";
import "@fontsource-variable/noto-serif-tc";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "./styles/tokens.css";
import "./styles/theme.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

// The same interface opens in the pointer window at #pointer, where it draws only the assistant's pointer.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {location.hash === "#pointer" ? <Pointer /> : <ResearchApp />}
    </QueryClientProvider>
  </StrictMode>,
);
