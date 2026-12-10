import { useConfig } from "../../config";

export function ConsumersPage() {
  const { apiBaseUrl } = useConfig();
  return (
    <>
      <h1>Consumidores</h1>
      <p className="lead">
        Si autorizaste a un tercero a consultar tus datos, puedes ver tus autorizaciones y revocarlas en cualquier momento.
      </p>
      <p>
        <a className="button" href={`${apiBaseUrl}/consumer/authorizations`}>
          Ir a «Mis autorizaciones»
        </a>
      </p>
      <p className="muted">
        La revocación tiene efecto inmediato: el tercero deja de poder consultar tus datos con esa autorización.
      </p>
    </>
  );
}
