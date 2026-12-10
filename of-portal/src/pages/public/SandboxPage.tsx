import { useEffect, useState } from "react";
import { ApiError, describeError } from "../../api/http";
import { listSandboxConsumers } from "../../api/public";
import type { SandboxConsumers } from "../../api/types";
import { ErrorNotice, Loading } from "../../components/Notice";
import { useConfig } from "../../config";
import { Link } from "../../router";

const DOCUMENT_TYPES: Record<string, string> = {
  CC: "Cédula de ciudadanía",
  CE: "Cédula de extranjería",
  PA: "Pasaporte",
};

type State = { kind: "loading" } | { kind: "ready"; result: SandboxConsumers } | { kind: "unavailable" } | { kind: "error"; message: string };

export function SandboxPage() {
  const { apiBaseUrl } = useConfig();
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    listSandboxConsumers(apiBaseUrl, controller.signal)
      .then((result) => setState({ kind: "ready", result }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) setState({ kind: "unavailable" });
        else setState({ kind: "error", message: describeError(error) });
      });
    return () => controller.abort();
  }, [apiBaseUrl]);

  return (
    <>
      <h1>Entorno de pruebas</h1>
      <p className="lead">
        En este entorno el módulo no se conecta a los sistemas de la entidad: lee los datos de una fuente simulada con
        clientes ficticios, sus cuentas y sus créditos de consumo. Los datos son deterministas: los mismos consumidores con
        los mismos productos en cada arranque.
      </p>

      <section aria-labelledby="pasos">
        <h2 id="pasos">Cómo probar tu integración</h2>
        <ol className="steps">
          <li>
            <Link to="/solicitud">Solicita la habilitación</Link> de tu aplicación y espera a que la entidad la habilite.
          </li>
          <li>
            Envía una solicitud de autorización (PAR) y lleva al navegador a la pantalla de autorización, como explica la{" "}
            <Link to="/guia">guía</Link>.
          </li>
          <li>
            En la pantalla de identificación, elige el tipo de documento y escribe el número de uno de los consumidores de
            prueba de la tabla. En producción este paso lo realiza el canal de la entidad.
          </li>
          <li>Autoriza o rechaza la solicitud. Con el código que recibes en tu URI de redirección obtienes el token.</li>
          <li>Consulta los datos con el token y una prueba DPoP nueva en cada llamada.</li>
          <li>
            Revoca la autorización como consumidor en{" "}
            <a href={`${apiBaseUrl}/consumer/authorizations`}>«Mis autorizaciones»</a> y comprueba que tu aplicación recibe la
            notificación y que el token deja de servir.
          </li>
        </ol>
      </section>

      <section aria-labelledby="consumidores">
        <h2 id="consumidores">Consumidores de prueba</h2>
        {state.kind === "loading" ? <Loading label="Cargando consumidores de prueba…" /> : null}
        {state.kind === "unavailable" ? (
          <ErrorNotice>Este despliegue no usa la fuente simulada, así que no hay consumidores de prueba disponibles.</ErrorNotice>
        ) : null}
        {state.kind === "error" ? <ErrorNotice>{state.message}</ErrorNotice> : null}
        {state.kind === "ready" ? (
          <div className="table-wrap" tabIndex={0} role="region" aria-labelledby="consumidores">
            <table>
              <caption>
                {state.result.data.length} consumidores ficticios de la fuente simulada. Úsalos solo en este entorno.
              </caption>
              <thead>
                <tr>
                  <th scope="col">Tipo de documento</th>
                  <th scope="col">Número</th>
                  <th scope="col">Nombre</th>
                  <th scope="col">Ciudad</th>
                  <th scope="col">Créditos de consumo</th>
                  <th scope="col">Cuentas y depósitos</th>
                </tr>
              </thead>
              <tbody>
                {state.result.data.map((consumer) => (
                  <tr key={`${consumer.document_type}-${consumer.document_number}`}>
                    <td>{DOCUMENT_TYPES[consumer.document_type] ?? consumer.document_type}</td>
                    <td><code>{consumer.document_number}</code></td>
                    <td>{`${consumer.given_names} ${consumer.family_names}`}</td>
                    <td>{consumer.city}</td>
                    <td className="num">{consumer.consumer_loans}</td>
                    <td className="num">{consumer.deposit_accounts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section aria-labelledby="limites">
        <h2 id="limites">Qué tener en cuenta</h2>
        <ul>
          <li>Los datos son ficticios. No uses datos reales de personas en este entorno.</li>
          <li>Los créditos pagados no se pueden estudiar para portabilidad: sirven para probar ese rechazo.</li>
          <li>
            Las notificaciones solo se entregan a una <code>notification_uri</code> https. Fuera de producción también se
            aceptan direcciones http locales.
          </li>
          <li>Los tokens de acceso duran pocos minutos; usa el token de refresco para obtener uno nuevo.</li>
        </ul>
      </section>
    </>
  );
}
