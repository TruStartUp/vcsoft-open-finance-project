import { Link } from "../../router";

export function NotFoundPage() {
  return (
    <>
      <h1>Página no encontrada</h1>
      <p>
        La dirección no existe en el portal. <Link to="/">Volver al inicio</Link>.
      </p>
    </>
  );
}
