import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { loadPortalConfig } from "./config";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);

loadPortalConfig()
  .then((config) => {
    root.render(
      <StrictMode>
        <App config={config} />
      </StrictMode>,
    );
  })
  .catch((error: unknown) => {
    root.render(
      <main className="container" id="contenido">
        <h1>El portal no está configurado</h1>
        <p>No se encontró una URL válida de la API ({error instanceof Error ? error.message : "configuración inválida"}).</p>
      </main>,
    );
  });
