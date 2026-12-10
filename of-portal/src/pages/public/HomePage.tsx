import { useConfig } from "../../config";
import { Link } from "../../router";

export function HomePage() {
  const { apiBaseUrl } = useConfig();
  return (
    <>
      <h1>Portal para terceros del módulo de finanzas abiertas</h1>
      <p className="lead">
        El módulo permite que la entidad comparta los datos de sus clientes con terceros autorizados, siempre con el
        consentimiento previo, expreso e informado del consumidor financiero.
      </p>

      <section aria-labelledby="que-es">
        <h2 id="que-es">Qué es</h2>
        <ul>
          <li>
            <strong>API para terceros.</strong> Datos de identificación, cuentas y depósitos, créditos de consumo y la
            información para estudiar la portabilidad de un crédito de consumo. Cada respuesta se limita a las categorías y
            al propósito que el consumidor autorizó.
          </li>
          <li>
            <strong>Consentimiento.</strong> El consumidor autoriza o rechaza cada solicitud en una pantalla propia del módulo
            y puede revocarla en cualquier momento desde «Mis autorizaciones». La revocación tiene efecto inmediato.
          </li>
          <li>
            <strong>Seguridad.</strong> OAuth 2.0 con el perfil de seguridad FAPI 2.0: solicitudes de autorización enviadas
            por canal directo (PAR), PKCE, autenticación del cliente con <code>private_key_jwt</code> y tokens ligados a una
            llave con DPoP.
          </li>
          <li>
            <strong>Trazabilidad.</strong> Cada acceso, rechazo, consentimiento y revocación queda en un registro encadenado
            que la entidad puede verificar.
          </li>
        </ul>
      </section>

      <section aria-labelledby="como">
        <h2 id="como">Cómo integrarse</h2>
        <ol className="steps">
          <li>
            <Link to="/solicitud">Solicita la habilitación</Link> con los datos de tu empresa y de tu aplicación, incluida la
            llave pública con la que firmarás.
          </li>
          <li>La entidad valida la solicitud y habilita al tercero. Desde ese momento tu aplicación puede obtener tokens.</li>
          <li>
            Integra el flujo de autorización y las consultas siguiendo la <Link to="/guia">guía paso a paso</Link> y la{" "}
            <a href={`${apiBaseUrl}/api/docs`}>especificación navegable</a>.
          </li>
          <li>
            Prueba de punta a punta en el <Link to="/entorno-de-pruebas">entorno de pruebas</Link>, con datos simulados y
            consumidores de prueba.
          </li>
        </ol>
      </section>

      <section aria-labelledby="estandar">
        <h2 id="estandar">Sobre el estándar</h2>
        <p>
          Los estándares de intercambio de la Superintendencia Financiera aún son proyectos. El módulo responde con su propio
          formato provisional (<code>base-0.1</code>), indicado en la cabecera <code>Exchange-Profile</code> de cada
          respuesta. Cuando se publique el formato oficial, se incorporará como un perfil nuevo sin cambiar las reglas de
          consentimiento.
        </p>
      </section>
    </>
  );
}
