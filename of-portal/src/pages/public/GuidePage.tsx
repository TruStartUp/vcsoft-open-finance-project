import { CodeBlock } from "../../components/CodeBlock";
import { useConfig } from "../../config";
import { guideSnippets } from "../../lib/snippets";
import { Link } from "../../router";

const STEPS = [
  ["registro", "1. Registro"],
  ["habilitacion", "2. Habilitación"],
  ["credenciales", "3. Llaves, private_key_jwt y DPoP"],
  ["autorizacion", "4. Solicitud de autorización (PAR y PKCE)"],
  ["consentimiento", "5. Consentimiento del consumidor"],
  ["token", "6. Intercambio del código"],
  ["datos", "7. Consulta de datos"],
  ["portabilidad", "8. Portabilidad de crédito de consumo"],
  ["consentimientos", "9. Consentimientos y token de refresco"],
  ["notificaciones", "10. Notificaciones firmadas"],
  ["autogestion", "11. Autogestión de la aplicación"],
] as const;

export function GuidePage() {
  const { apiBaseUrl } = useConfig();
  const s = guideSnippets(apiBaseUrl);
  return (
    <>
      <h1>Guía de integración paso a paso</h1>
      <p className="lead">
        Recorrido completo de un tercero: desde la solicitud de habilitación hasta la consulta de datos con el consentimiento
        del consumidor. Los ejemplos usan Node.js 22 y la librería <code>jose</code>; cualquier librería OAuth 2.0 con soporte
        de PAR, PKCE, <code>private_key_jwt</code> y DPoP sirve igual.
      </p>
      <p>
        El detalle de cada ruta, sus parámetros, respuestas y códigos de error está en la{" "}
        <a href={`${apiBaseUrl}/api/docs`}>especificación navegable</a> (también en{" "}
        <a href={`${apiBaseUrl}/api/openapi.yaml`}>OpenAPI 3.1</a>). Los puntos de acceso del servidor de autorización se
        publican en el documento de descubrimiento:
      </p>
      <CodeBlock label="Descubrimiento" code={s.discovery} />

      <nav aria-labelledby="indice" className="toc">
        <h2 id="indice">Contenido</h2>
        <ol>
          {STEPS.map(([id, title]) => (
            <li key={id}>
              <a href={`#${id}`}>{title.replace(/^\d+\. /, "")}</a>
            </li>
          ))}
        </ol>
      </nav>

      <section aria-labelledby="registro">
        <h2 id="registro">1. Registro</h2>
        <p>
          Genera la llave con la que tu aplicación firmará sus aserciones de cliente y registra al tercero con su primera
          aplicación, desde el <Link to="/solicitud">formulario de solicitud</Link> o directamente en la API. Se aceptan
          ES256 y PS256 (RSA de al menos 2048 bits). También puedes publicar tu JWKS en una URL https y registrar{" "}
          <code>jwks_uri</code> en lugar de <code>jwks</code>.
        </p>
        <CodeBlock label="Generar la llave de firma" code={s.keys} />
        <CodeBlock label="Registrar al tercero" code={s.register} />
        <p>
          La respuesta (<code>201</code>) trae el identificador del tercero y el <code>client_id</code> de la aplicación. El
          tercero queda <strong>pendiente</strong>. La ruta tiene un límite de solicitudes por conexión: si lo superas,
          recibes <code>429</code> con la cabecera <code>Retry-After</code>.
        </p>
      </section>

      <section aria-labelledby="habilitacion">
        <h2 id="habilitacion">2. Habilitación</h2>
        <p>
          La entidad valida la solicitud y habilita al tercero. Mientras esté pendiente, suspendido o revocado, el servidor de
          autorización responde <code>invalid_client</code> y no emite tokens. Si la entidad suspende al tercero, sus
          consentimientos se suspenden; si lo habilita de nuevo, se reactivan los que sigan vigentes; si lo revoca, se revocan
          todos.
        </p>
      </section>

      <section aria-labelledby="credenciales">
        <h2 id="credenciales">3. Llaves, private_key_jwt y DPoP</h2>
        <p>
          Cada llamada al servidor de autorización se autentica con una aserción <code>private_key_jwt</code> de un solo uso,
          cuya audiencia es el emisor (<code>{`${apiBaseUrl}/oauth`}</code>). Los tokens quedan ligados a una llave DPoP: cada
          solicitud lleva una prueba nueva firmada con esa llave, con el método (<code>htm</code>), la URL sin parámetros
          (<code>htu</code>), un <code>jti</code> único, un <code>iat</code> de menos de 60 segundos y, cuando hay token, su
          hash (<code>ath</code>).
        </p>
        <CodeBlock label="Funciones de apoyo" code={s.helpers} />
      </section>

      <section aria-labelledby="autorizacion">
        <h2 id="autorizacion">4. Solicitud de autorización (PAR y PKCE)</h2>
        <p>
          El consentimiento se pide como un <em>Rich Authorization Request</em> de tipo <code>customer_data_access</code>, con
          las categorías de datos (<code>customer_profile</code>, <code>deposit_accounts</code>, <code>consumer_loans</code>,{" "}
          <code>consumer_loan_portability</code>), el propósito, una descripción en lenguaje claro y la fecha hasta la que se
          pide. La portabilidad exige el propósito <code>credit_portability_assessment</code> junto con{" "}
          <code>consumer_loans</code>. Cada propósito necesita su propio consentimiento. La solicitud se envía por canal
          directo (PAR) y con PKCE <code>S256</code>.
        </p>
        <CodeBlock label="Solicitud de autorización enviada (PAR)" code={s.par} />
      </section>

      <section aria-labelledby="consentimiento">
        <h2 id="consentimiento">5. Consentimiento del consumidor</h2>
        <p>
          Lleva el navegador del consumidor a <code>authorizeUrl</code>. El módulo lo identifica y le muestra quién solicita,
          qué datos, para qué y hasta cuándo, con dos acciones explícitas: autorizar o no autorizar. Luego lo devuelve a tu
          URI de redirección con el código, el <code>state</code> y el emisor (<code>iss</code>).
        </p>
        <CodeBlock label="Validar el retorno" code={s.callback} />
      </section>

      <section aria-labelledby="token">
        <h2 id="token">6. Intercambio del código</h2>
        <CodeBlock label="Obtener el token" code={s.token} />
        <p>
          El token de acceso dura pocos minutos y es opaco. El token de refresco y el consentimiento terminan a más tardar en
          la fecha autorizada.
        </p>
      </section>

      <section aria-labelledby="datos">
        <h2 id="datos">7. Consulta de datos</h2>
        <p>
          Las rutas de <code>/open-finance</code> exigen <code>Authorization: DPoP &lt;token&gt;</code> y una prueba DPoP con{" "}
          <code>ath</code>. Solo devuelven las categorías consentidas; una categoría no autorizada responde{" "}
          <code>403 data_category_not_consented</code>, y un consentimiento revocado, vencido o suspendido responde{" "}
          <code>403 consent_not_active</code>. Cada acceso y cada rechazo quedan en el registro de accesos.
        </p>
        <CodeBlock label="Llamadas a la API de datos" code={s.data} />
      </section>

      <section aria-labelledby="portabilidad">
        <h2 id="portabilidad">8. Portabilidad de crédito de consumo</h2>
        <p>
          Con un consentimiento que incluya <code>consumer_loan_portability</code>, pide la información de un crédito para
          estudiar su traslado. Un crédito pagado responde <code>409 consumer_loan_not_eligible</code>.
        </p>
        <CodeBlock label="Solicitud de portabilidad" code={s.portability} />
      </section>

      <section aria-labelledby="consentimientos">
        <h2 id="consentimientos">9. Consentimientos y token de refresco</h2>
        <p>
          Con un token de credenciales del cliente y el alcance <code>consents</code> consultas el estado de tus
          consentimientos o los terminas. La terminación tiene efecto inmediato sobre los tokens emitidos con ese
          consentimiento.
        </p>
        <CodeBlock label="Consultar y terminar un consentimiento" code={s.consents} />
        <CodeBlock label="Refrescar el token" code={s.refresh} />
      </section>

      <section aria-labelledby="notificaciones">
        <h2 id="notificaciones">10. Notificaciones firmadas</h2>
        <p>
          Si registraste una <code>notification_uri</code>, el módulo te avisa cuando un consentimiento se revoca (por el
          consumidor o la entidad), vence, se suspende o se reactiva. El aviso es un Security Event Token (RFC 8417) enviado
          como <code>application/secevent+jwt</code> y firmado con una llave publicada en{" "}
          <code>{`${apiBaseUrl}/open-finance/notifications/jwks`}</code>. No se notifica la terminación que hace el propio
          tercero. En producción, la URI debe ser https y no puede apuntar a direcciones privadas.
        </p>
        <p>
          El campo <code>reason</code> trae siempre un código de un catálogo fijo, por ejemplo <code>revoked_by_consumer</code>,{" "}
          <code>revoked_by_entity</code>, <code>validity_ended</code> o <code>third_party_suspended</code>. También recibes un
          aviso de revocación si el módulo revoca el consentimiento porque se presentó dos veces el mismo código de
          autorización (<code>authorization_code_replay</code>) o un token de refresco ya rotado (
          <code>refresh_token_replay</code>), aunque la petición repetida llegue autenticada como tu aplicación: tómalo como
          señal de que una copia de tus credenciales o tokens pudo filtrarse, revisa tu integración y pide al consumidor que
          vuelva a autorizar.
        </p>
        <CodeBlock label="Verificar una notificación" code={s.notifications} />
      </section>

      <section aria-labelledby="autogestion">
        <h2 id="autogestion">11. Autogestión de la aplicación</h2>
        <p>
          Con un token de credenciales del cliente y el alcance <code>applications</code>, tu aplicación consulta su registro,
          cambia su <code>notification_uri</code> y rota sus llaves (<code>jwks</code> o <code>jwks_uri</code>) sin pasar por
          la entidad. Para rotar sin interrupciones, publica la llave nueva junto a la actual, cambia el firmante y retira la
          anterior en una segunda actualización.
        </p>
        <CodeBlock label="Autogestión" code={s.selfService} />
      </section>
    </>
  );
}
