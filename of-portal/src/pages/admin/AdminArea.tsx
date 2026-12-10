import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createAdminApi, type AdminSession } from "../../api/admin";
import type { ThirdParty } from "../../api/types";
import { useConfig } from "../../config";
import { Link, Redirect, matchPath } from "../../router";
import { AccessLogPage } from "./AccessLogPage";
import { AdminLogin } from "./AdminLogin";
import { ConsentDetailPage } from "./ConsentDetailPage";
import { ConsentsPage } from "./ConsentsPage";
import { AdminContext, type AdminContextValue } from "./context";
import { NotificationsPage } from "./NotificationsPage";
import { PortabilityPage } from "./PortabilityPage";
import { ThirdPartiesPage } from "./ThirdPartiesPage";
import { ThirdPartyDetailPage } from "./ThirdPartyDetailPage";

const SECTIONS = [
  ["/admin/terceros", "Terceros"],
  ["/admin/consentimientos", "Consentimientos"],
  ["/admin/accesos", "Registro de accesos"],
  ["/admin/portabilidad", "Portabilidad"],
  ["/admin/notificaciones", "Notificaciones"],
] as const;

function route(path: string): ReactNode {
  if (path === "/admin") return <Redirect to="/admin/terceros" />;
  if (path === "/admin/terceros") return <ThirdPartiesPage />;
  const thirdParty = matchPath("/admin/terceros/:id", path);
  if (thirdParty) return <ThirdPartyDetailPage id={thirdParty.id!} />;
  if (path === "/admin/consentimientos") return <ConsentsPage />;
  const consent = matchPath("/admin/consentimientos/:id", path);
  if (consent) return <ConsentDetailPage id={consent.id!} />;
  if (path === "/admin/accesos") return <AccessLogPage />;
  if (path === "/admin/portabilidad") return <PortabilityPage />;
  if (path === "/admin/notificaciones") return <NotificationsPage />;
  return (
    <>
      <h1>Página no encontrada</h1>
      <p>
        <Link to="/admin/terceros">Volver a la administración</Link>
      </p>
    </>
  );
}

export function AdminArea({ path }: { path: string }) {
  const { apiBaseUrl } = useConfig();
  const [session, setSession] = useState<AdminSession | null>(null);
  const [expired, setExpired] = useState(false);
  const [thirdParties, setThirdParties] = useState<ThirdParty[]>([]);
  const [version, setVersion] = useState(0);

  const logout = useCallback(() => {
    setSession(null);
    setThirdParties([]);
  }, []);

  const api = useMemo(
    () =>
      session
        ? createAdminApi(apiBaseUrl, session, () => {
            setExpired(true);
            logout();
          })
        : null,
    [apiBaseUrl, session, logout],
  );

  useEffect(() => {
    if (!api) return;
    let active = true;
    api
      .listThirdParties()
      .then((page) => active && setThirdParties(page.data))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, version]);

  const value = useMemo<AdminContextValue | null>(
    () => (api && session ? { api, session, thirdParties, refreshThirdParties: () => setVersion((v) => v + 1), logout } : null),
    [api, session, thirdParties, logout],
  );

  if (!value) {
    return (
      <AdminLogin
        expired={expired}
        onSignedIn={(signedIn) => {
          setExpired(false);
          setSession(signedIn);
        }}
      />
    );
  }

  return (
    <AdminContext.Provider value={value}>
      <div className="admin-bar">
        <p>
          Administración de la entidad
          {value.session.actor ? (
            <>
              {" · "}
              <span>Funcionario: {value.session.actor}</span>
            </>
          ) : null}
        </p>
        <button type="button" className="secondary small" onClick={logout}>
          Cerrar sesión
        </button>
      </div>
      <nav aria-label="Administración" className="subnav">
        <ul>
          {SECTIONS.map(([to, label]) => (
            <li key={to}>
              <Link to={to} className={path === to || path.startsWith(`${to}/`) ? "active" : undefined}>
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {route(path)}
    </AdminContext.Provider>
  );
}
