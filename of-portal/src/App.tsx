import { useEffect, useRef, type ReactNode } from "react";
import { ConfigContext, useConfig, type PortalConfig } from "./config";
import { AdminArea } from "./pages/admin/AdminArea";
import { ConsumersPage } from "./pages/public/ConsumersPage";
import { GuidePage } from "./pages/public/GuidePage";
import { HomePage } from "./pages/public/HomePage";
import { NotFoundPage } from "./pages/public/NotFoundPage";
import { RegistrationPage } from "./pages/public/RegistrationPage";
import { SandboxPage } from "./pages/public/SandboxPage";
import { Link, Router, useRouter } from "./router";

const PUBLIC_ROUTES: Record<string, { title: string; render: () => ReactNode }> = {
  "/": { title: "Inicio", render: () => <HomePage /> },
  "/guia": { title: "Guía de integración", render: () => <GuidePage /> },
  "/solicitud": { title: "Solicitud de habilitación", render: () => <RegistrationPage /> },
  "/entorno-de-pruebas": { title: "Entorno de pruebas", render: () => <SandboxPage /> },
  "/consumidores": { title: "Consumidores", render: () => <ConsumersPage /> },
};

function Routes() {
  const { path } = useRouter();
  const normalized = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const route = PUBLIC_ROUTES[normalized];
  useEffect(() => {
    if (route) document.title = `${route.title} · Finanzas abiertas`;
  }, [route]);
  if (normalized === "/admin" || normalized.startsWith("/admin/")) return <AdminArea path={normalized} />;
  return route ? route.render() : <NotFoundPage />;
}

function Layout() {
  const { path } = useRouter();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const config = useConfig();

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus();
  }, [path]);

  const inAdmin = path === "/admin" || path.startsWith("/admin/");
  return (
    <>
      <a className="skip-link" href="#contenido">
        Saltar al contenido
      </a>
      <header className="site-header">
        <div className="container header-inner">
          <Link to="/" className="brand">
            Finanzas abiertas
            <span className="brand-sub">Portal para terceros</span>
          </Link>
          <nav aria-label="Principal">
            <ul className="nav">
              <li><Link to="/guia">Guía</Link></li>
              <li><a href={`${config.apiBaseUrl}/api/docs`}>Especificación</a></li>
              <li><Link to="/solicitud">Solicitar habilitación</Link></li>
              <li><Link to="/entorno-de-pruebas">Entorno de pruebas</Link></li>
              <li><Link to="/consumidores">Consumidores</Link></li>
              <li><Link to="/admin" className={inAdmin ? "active" : undefined}>Administración</Link></li>
            </ul>
          </nav>
        </div>
      </header>
      <main id="contenido" ref={main} tabIndex={-1} className="container main">
        <Routes />
      </main>
      <footer className="site-footer">
        <div className="container">
          <p>
            Módulo de finanzas abiertas. Construido sobre la Circular Externa 004 de 2024; los estándares de intercambio de la
            Superintendencia Financiera se incorporarán en la capa de adaptación cuando se publiquen.
          </p>
        </div>
      </footer>
    </>
  );
}

export function App({ config }: { config: PortalConfig }) {
  return (
    <ConfigContext.Provider value={config}>
      <Router>
        <Layout />
      </Router>
    </ConfigContext.Provider>
  );
}
