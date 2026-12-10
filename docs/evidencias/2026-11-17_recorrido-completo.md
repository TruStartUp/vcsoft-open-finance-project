# Recorrido completo de punta a punta

Fecha de la corrida: 17 de noviembre de 2026 (hora de Colombia; los logs están en UTC, ya 18/11).
Commit base: `9465a9c` más el árbol de trabajo descrito al final. Tras el bloque 4c se repitieron el
recorrido y la comprobación en navegador sobre `b49fbd2` más el árbol; sus cifras están en la sección
«Corrida final tras el bloque 4c». Tras la fase 3 se repitieron sobre `70382d1` más el árbol del bloque
5f: sección «Corrida tras la fase 3», al final de este documento.

## Qué se probó y cómo

El recorrido demuestra el diseño del acta 1 (flujos §7.1 a §7.5 y ciclo de vida §8) contra la pila
desplegada con `docker compose up -d --build` en la raíz: PostgreSQL, migraciones y semilla, API y
portal, con los puertos 5462, 3070 y 3071 tomados de `.env`.

Dos programas del proyecto `e2e/` actúan desde fuera, sin importar código del módulo:

- `npm run walkthrough` hace de **tercero real**: genera sus propias claves (PS256 para autenticarse,
  ES256 para DPoP), usa el descubrimiento de OAuth, habla con la API por HTTP y conduce al consumidor
  por las pantallas reales siguiendo sus formularios HTML con su token anti-falsificación, como un
  navegador. Cada paso imprime qué demuestra y el resultado de cada comprobación. Es reanudable: si un
  paso falla, se corrige y se vuelve a lanzar desde ese paso.
- `npm run browser` abre el portal, la referencia de la API, la pantalla de consentimiento y el panel
  del consumidor en **Chromium real** (Playwright) con la CSP aplicada, falla ante cualquier error de
  consola, error de página, petición fallida o violación de CSP, y guarda capturas.

Las notificaciones de consentimiento llegan a un **receptor de webhooks** independiente
(`e2e/receiver/server.mjs`, solo módulos de Node) que el propio recorrido levanta en la red de la
pila y que verifica cada notificación con la JWKS de notificaciones del módulo antes de aceptarla.

Ningún log muestra claves privadas, el token de administración, tokens completos ni el contenido de
un `.env`: los tokens aparecen solo con un prefijo de ocho caracteres y su longitud, y los
identificadores de sesión de autorización, recortados. La ruta local se reemplaza por `<repo>`.

| Log | Contenido |
|---|---|
| [`2026-11-17_e2e_recorrido.log`](2026-11-17_e2e_recorrido.log) | Corrida completa desde cero (`--fresh`): 24 pasos, 203 comprobaciones, todas en verde |
| [`2026-11-17_e2e_navegador.log`](2026-11-17_e2e_navegador.log) | Comprobación en Chromium: 8 áreas, 33 comprobaciones, sin incidencias, 19 capturas |
| [`2026-11-17_e2e_reanudacion.log`](2026-11-17_e2e_reanudacion.log) | Demostración de reanudación: una corrida se detiene tras el paso 3.3 y la segunda invocación continúa desde el 4.1 hasta el final |

## Recorrido paso a paso

Las referencias `R:n` son líneas de `2026-11-17_e2e_recorrido.log`.

| Paso | Qué hace | Qué demuestra | Resultado | Log |
|---|---|---|---|---|
| 0 | Salud de la API y del portal; descubrimiento de OAuth | La pila responde y publica su perfil: PAR obligatorio, solo `private_key_jwt`, PKCE `S256`, DPoP con ES256 y PS256, tipo `customer_data_access` | Correcto | R:7 |
| 1.1 (§7.1) | Un tercero nuevo genera sus claves y pide la habilitación por `POST /registry/third-parties` | Cualquiera puede solicitar, solo con claves públicas; queda pendiente y recibe su `client_id` | 201, estado pendiente, JWKS sin miembros privados | R:18 |
| 1.2 (§7.1) | Pide un token `client_credentials` y un PAR antes de ser habilitado | El servidor de autorización solo reconoce terceros habilitados | Ambos 401 `invalid_client`; el log de la API registra `third_party_pending` para los dos | R:28 a R:33 |
| 1.3 (§7.1) | El administrador, con el token de administración y su nombre de funcionario, lo habilita | Solo la entidad habilita; la decisión queda atribuida en el historial | Sin token: 401; con token: habilitado; historial `pending->enabled by admin:funcionario.recorrido` | R:35 |
| 1.4 (§7.1) | Las mismas claves obtienen un token; el tercero consulta el entorno de pruebas | Las credenciales funcionan tras la habilitación; hay consumidores simulados para probar | Token DPoP con alcance `applications`; estado habilitado; consumidor de prueba con cuentas y créditos | R:42 |
| 2.1 (§7.2) | PAR con PKCE, `private_key_jwt`, DPoP y un `authorization_details` para cuentas y créditos con propósito de finanzas personales y vigencia de 90 días | La solicitud de autorización viaja por el canal trasero, autenticada | 201 con `request_uri` | R:49 |
| 2.2 (§7.2) | El consumidor sigue la redirección, se identifica con el ingreso simulado y aprueba en la pantalla real, enviando los formularios con su token anti-falsificación | Consentimiento previo, expreso e informado: la pantalla muestra razón social, NIT, aplicación, propósito, cada categoría en lenguaje claro y la fecha de fin; no muestra datos personales; hay dos acciones explícitas | CSP restrictiva y `no-store`; redirección al tercero con `code`, `state` intacto e `iss` del servidor | R:54 a R:72 |
| 2.3 (§7.2) | Intercambio del código por un token | El código solo se convierte en token con el verificador PKCE y la misma clave DPoP | Token DPoP de 5 minutos, refresh token, `authorization_details` con el `consent_id` y exactamente las categorías pedidas | R:74 |
| 2.4 (§7.2) | El tercero lee su consentimiento | El gestor responde con una autorización vigente y sus términos | `active`, propósito, categorías y vigencia correctos | R:83 |
| 3.1 (§7.3) | Consulta de productos y del detalle de un crédito | Solo salen las categorías consentidas, por la capa de adaptación | 200, cabecera `Exchange-Profile: base-0.1`, `meta.consent_id` correcto, cuentas y créditos del consumidor | R:89 |
| 3.2 (§7.3) | Pide el perfil del cliente (no consentido); repite una prueba DPoP; usa el token con otra clave; lo usa como `Bearer` | Una categoría no consentida se rechaza con su código; el token no sirve sin la clave del tercero | 403 `data_category_not_consented` con `missing: ["customer_profile"]`; 401 `invalid_dpop_proof`; 401 `invalid_token` («not bound to this DPoP key»); 401 | R:99 |
| 3.3 (§7.3) | Consulta del registro de accesos por consentimiento | Trazabilidad de cada acceso y de cada rechazo | `consent.requested`, `consent.granted`, `token.issued`, `consent.read`, tres `data.access` permitidos y el rechazo de `/open-finance/customer` | R:107 |
| 4.1 (§7.5) | Segundo consentimiento: créditos y portabilidad con el propósito `credit_portability_assessment` | Cada propósito exige su propio consentimiento, con su pantalla | PAR 201, aprobación en pantalla, token con su propio `consent_id` | R:125 a R:150 |
| 4.2 (§7.5) | Solicitud del paquete de portabilidad de un crédito de consumo vigente | El módulo entrega saldo, tasa, tipo de tasa, plazo restante, cuota, próxima fecha de pago y estado, y registra la solicitud | 201 con `Location`, `information_delivered`; el tercero la relee; el administrador la ve | R:159 |
| 4.3 (§5, §7.5) | Cuentas con el consentimiento de portabilidad; portabilidad con el de productos | Un propósito no abre los datos de otro | 403 `data_category_not_consented` y 403 `purpose_not_consented` | R:168 |
| 5.1 | El recorrido levanta el receptor de webhooks en la red `open-finance_default` | El receptor es un servicio independiente al que la API llega por nombre de servicio | Contenedor sano, publicado solo en 127.0.0.1 | R:173 |
| 5.2 (autogestión) | Con `client_credentials` y alcance `applications`, el tercero intenta un destino `http` público y después apunta su `notification_uri` al receptor | Autogestión dentro de la política de destinos | El `http` público se rechaza (400); el cambio queda guardado y registrado como `application.updated` con el campo cambiado | R:179 |
| 6.1 (§7.4) | El consumidor entra a «Mis autorizaciones» y revoca el consentimiento de productos con el formulario del panel | La revocación está en manos del consumidor | Antes: ambos «Vigente»; después: aviso de revocación, productos «Revocada», portabilidad sigue «Vigente» | R:188 |
| 6.2 (§7.4) | El token anterior se usa de inmediato | Efecto inmediato en el servidor de recursos, la introspección y el refresh | Primer uso 16 ms después de revocar: 401 `invalid_token`; introspección `active: false`; refresh `invalid_grant`; el tercero lee `revoked`; el otro consentimiento sigue sirviendo | R:201 a R:209 |
| 6.3 (§7.4) | El receptor recibe la notificación | El módulo avisa al tercero de forma autenticable (SET, RFC 8417 y RFC 8935) | Recibida en unos 4,5 s; firma ES256 verificada por el receptor con la JWKS del módulo y, aparte, por el tercero con `jose`; `iss`, `aud`, tipo de evento y `revoked_by_consumer` correctos; fila de la bandeja entregada en el primer intento con 202. Control: una copia alterada a «active» la rechaza el receptor por `bad_signature` | R:211 a R:225 |
| 7.1 (§8) | El administrador suspende al tercero | Cascada de suspensión: consentimientos suspendidos, tokens cortados, servidor cerrado, el consumidor lo ve y el tercero recibe el aviso | Portabilidad «suspended» (productos sigue «revoked»); token 401; `invalid_client` con `third_party_suspended`; el panel muestra «Suspendida»; SET `suspended` verificado | R:227 |
| 7.2 (§8) | El administrador lo rehabilita | El consentimiento suspendido y aún vigente vuelve, con aviso de reactivación, y el refresh conservado vuelve a servir | `active`; SET `active` con `third_party_reenabled` verificado; nuevo token por refresh; acceso a datos 200 | R:250 |
| 7.3 (§8) | Por último lo revoca | Revocación definitiva | Consentimiento `revoked`; token y refresh rechazados (`invalid_client`, `third_party_revoked`); rehabilitarlo da 409 `invalid_status_transition`; SET `revoked` con `third_party_revoked` verificado | R:268 |
| 8.1 | Verificación de integridad de la cadena | Ninguna entrada se alteró, borró ni insertó | `intact: true`, 122 entradas verificadas | R:288 a R:290 |
| 8.2 | Registro completo del tercero | El registro cuenta toda la historia | Cada evento esperado aparece, con secuencia creciente: consentimientos, tokens, accesos y rechazos, portabilidad, cambio de aplicación, revocación del consumidor, suspensión, reactivación, revocación del tercero y las cuatro entregas de notificación | R:292 |
| 8.3 | Evidencia e historial de cada consentimiento y del tercero | Ninguna transición borra historia | Evidencia del canal web del módulo con versión de términos; historiales `requested->active->revoked` y `requested->active->suspended->active->revoked` con sus actores; historial del tercero completo | R:340 |
| 9 | Registro del receptor y retiro | El recorrido deja la pila como estaba, salvo sus propios registros | Cuatro notificaciones aceptadas y la copia alterada rechazada; receptor retirado | R:350 |

Resultado global: 24 pasos y 203 comprobaciones en verde (R:360).

## Comprobación en un navegador real

Chromium 156 (Chrome Headless Shell 156.0.8078.4) con Playwright 1.64.1, con la CSP aplicada. Las referencias `N:n` son líneas de
`2026-11-17_e2e_navegador.log`; las capturas están en [`capturas/`](capturas/).

| Área | Qué se comprobó | Resultado | Log | Capturas |
|---|---|---|---|---|
| B1 | Inicio, guía y página de consumidores del portal | Cargan con la CSP del portal (sin scripts ni estilos en línea); el enlace a «Mis autorizaciones» apunta a la API | N:7 | 01, 02, 03 |
| B2 | Entorno de pruebas | La tabla de 40 consumidores simulados se llena con un GET entre orígenes a `/sandbox/consumers` | N:18 | 04 |
| B3 | Solicitud de habilitación enviada desde el formulario | POST entre orígenes con verificación previa CORS: 201 y pantalla «Solicitud recibida» con el `client_id` | N:26 | 05, 06 |
| B4 | Administración: ingreso con el token y habilitación del tercero recién registrado | Llamadas con `Authorization` y `X-Admin-Actor` entre orígenes, incluido el POST de habilitación | N:35 | 07, 08 |
| B5 | `/api/docs` | Scalar renderiza las operaciones (consentimientos y, al navegar, portabilidad) con su script alojado en el módulo y una CSP sin orígenes externos | N:50 | 09, 10 |
| B6 | Identificación y pantalla de consentimiento | El consumidor se identifica, ve la pantalla y pulsa «Autorizar»; el navegador sale hacia el tercero con el código, que se canjea y sirve para leer las cuentas | N:59 | 11, 12 |
| B7 | «Mis autorizaciones» | El consentimiento aparece «Vigente»; un clic en «Revocar esta autorización» lo deja «Revocada» y el token del tercero deja de servir (401) | N:70 | 13, 14 |
| B8 | Administración tras la actividad | Al volver al portal pide de nuevo el token (solo en memoria); consentimientos, portabilidad, notificaciones; «La cadena está íntegra» con 164 registros; revocación del tercero del navegador | N:79 | 15 a 19 |

En todas las áreas: cero errores de consola, errores de página, peticiones fallidas o violaciones de
CSP; las 21 llamadas del portal a la API respondieron con
`Access-Control-Allow-Origin: http://localhost:3071` (N:105 a N:109). La ruta de retorno del tercero (`https://app.billetera.example/callback`) no existe en este entorno, así que el navegador se detiene en esa redirección; la comprobación lee el código de ella y no cuenta ese fallo de resolución como incidencia.

## Defectos encontrados y corregidos

1. **Violación de CSP en `/api/docs`.** En Chromium, la referencia de la API se veía bien pero
   generaba una violación de CSP: el paquete de Scalar incluye una librería de esquemas que, al
   cargar, prueba `Function("")` para decidir si compila validadores, y la política (sin
   `'unsafe-eval'`, como debe ser) lo bloquea. Corrección acotada en `of-api/src/api-docs.ts`: un
   script de una línea servido por el propio módulo (`/api/docs/setup.js`, cargado antes del paquete y
   documentado en `openapi.yaml`) activa el modo sin compilación de esa librería, así que la prueba no
   se ejecuta y la CSP se mantiene igual de estricta. El paquete servido no cambia (mismo SHA-256).
   Pruebas nuevas en `of-api/test/openapi.test.ts`: la página carga el script de preparación antes que
   el paquete y con el mismo nonce, el script responde con su contenido y deja la configuración en modo
   sin compilación, y el paquete fijado solo tiene esa prueba de `Function`, condicionada a ese modo, y
   ningún `eval`. Tras la corrección, el navegador no registra ninguna violación.
2. Ningún defecto de CORS ni de los flujos: todas las llamadas del portal a la API funcionaron y los
   flujos del acta se cumplieron sin cambios en el código.

## Intentos previos a las corridas de evidencia

Antes de las corridas registradas hubo intentos que fallaron y se corrigieron en el propio proyecto
`e2e/`, sin tocar el módulo salvo por la CSP descrita arriba:

- el recorrido intentaba canjear dos veces el mismo código (ver la primera observación de abajo);
- la comprobación en navegador esperaba que Scalar mostrara todas las operaciones a la vez (las carga
  por grupo), daba por hecho que Playwright podía interceptar la redirección al tercero (no intercepta
  redirecciones) y en una corrida navegó al panel antes de que terminara esa redirección;
- una corrida en navegador recibió 429 al enviar la solicitud de habilitación porque las corridas de
  depuración habían agotado el límite de 5 registros por hora: es el comportamiento esperado de la
  limitación de tasa, y la corrida de evidencia se hizo en la ventana siguiente.

## Observaciones de esta corrida

Las tres se resolvieron en el bloque 4c; la sección «Corrida final tras el bloque 4c» lo resume.

- **Reutilizar un código de autorización deja un consentimiento vigente sin grant.** En una corrida
  de prueba, el recorrido intentaba canjear dos veces el mismo código para mostrar que no se puede. El
  servidor lo rechaza y, como recomienda OAuth 2.0, revoca todos los tokens emitidos con ese código
  (borra el grant). El consentimiento del módulo, en cambio, sigue «Vigente» aunque ya no tiene grant:
  el tercero no puede usarlo y tendrá que pedir otro, y el consumidor lo ve vigente hasta que venza o lo
  revoque. Es seguro (no permite acceso) pero confuso. Se propone, por control de alcance, revocar el
  consentimiento con un motivo propio cuando el servidor destruya su grant por reutilización de código.
  La corrida de evidencia ya no hace ese intento.
- **Botones de servicios externos en Scalar.** La interfaz de Scalar muestra opciones de su nube
  (generación de SDK, despliegue, compartir y un asistente) que no funcionan con la CSP del módulo,
  que no admite orígenes externos. Conviene ocultarlas con la configuración de Scalar.
- **El registro de terceros no está en la cadena de accesos.** La solicitud, la habilitación, la
  suspensión y la revocación de un tercero quedan en su propio historial de solo anexado
  (`third_party_status_changes`, verificado en el paso 8.3), no en `access_log`, así que la
  verificación de integridad de la cadena no las cubre.

## Lo que no queda cubierto

- **Entorno.** La pila corre en local con `NODE_ENV=development` y http. No se probaron TLS, el
  proxy delante de la API ni `NODE_ENV=production` (donde además los destinos privados de
  notificación están prohibidos y el receptor tendría que ser https público).
- **Rechazo del consumidor en pantalla.** El botón «No autorizar» se comprobó que existe, pero el
  recorrido no lo pulsa; el rechazo está cubierto por la suite de `of-api`.
- **Vencimiento.** El paso de vigente a vencido (§8) no se demostró en vivo porque exige esperar a
  la fecha de fin; está cubierto por la suite de `of-api`.
- **Revocación por el propio tercero** (`DELETE /open-finance/consents/:id`) y **rotación de claves**
  del tercero: cubiertas por la suite de `of-api`, no por este recorrido.
- **Reintentos de notificación.** El receptor respondió siempre 202; los reintentos con espera
  creciente, el estado fallido y el reencolado por el administrador no se ejercitaron aquí (sí en la
  suite de `of-api`).
- **Navegadores.** Solo Chromium; no se probaron Firefox ni Safari, ni tamaños de pantalla móviles.
- **Accesibilidad.** No se hizo una auditoría de accesibilidad.
- **Identificación del consumidor.** Se usó el ingreso simulado; la integración con el canal real de
  la entidad no existe todavía.
- **Rendimiento y carga.** Los tiempos del log (por ejemplo, 16 ms entre la revocación y el primer
  rechazo) son de una sola corrida local, no una medición de rendimiento.
- **Datos previos de la base de la pila.** La base de la pila conserva los registros de corridas de
  prueba anteriores del mismo día (terceros de prueba ya revocados y sus consentimientos); la
  verificación de la cadena los incluye.

## Cambios en el árbol respecto de `9465a9c`

- `e2e/` (nuevo): recorrido, comprobación en navegador, receptor de webhooks y su `docker-compose.yml`.
- `of-api/src/api-docs.ts`, `of-api/openapi.yaml`, `of-api/test/openapi.test.ts`: corrección de la
  violación de CSP en `/api/docs`.
- `README.md` y `of-api/README.md`: el proyecto `e2e/` y el script de preparación de la referencia.

## Corrida final tras el bloque 4c

Fecha: 17 de noviembre de 2026 (los logs están en UTC, 18/11 hacia las 01:17). Commit base `b49fbd2`
más el árbol descrito abajo. La pila se reconstruyó con `docker compose up -d --build` en la raíz
([`2026-11-17_stack_bloque-4c_docker.log`](2026-11-17_stack_bloque-4c_docker.log)), con la base de
desarrollo de `of-api` detenida. El volumen de PostgreSQL de la pila conserva los registros de las
corridas anteriores, y la verificación de la cadena los incluye. Las referencias `F:n` son líneas de
`2026-11-17_e2e_recorrido_final.log` y las `G:n`, de `2026-11-17_e2e_navegador_final.log`.

| Log | Contenido |
|---|---|
| [`2026-11-17_e2e_recorrido_final.log`](2026-11-17_e2e_recorrido_final.log) | Corrida completa desde cero (`--fresh`): 24 pasos, 208 comprobaciones, todas en verde (F:370) |
| [`2026-11-17_e2e_navegador_final.log`](2026-11-17_e2e_navegador_final.log) | Comprobación en Chromium: 8 áreas, 34 comprobaciones, sin incidencias, 19 capturas (G:106 a G:110); las capturas sustituyen a las anteriores en [`capturas/`](capturas/), con los mismos nombres |

**Qué se añadió.**

- Paso 8.2: cinco comprobaciones nuevas. El registro del tercero del recorrido contiene
  `third_party.registered`, `third_party.enabled`, `third_party.suspended`, `third_party.reenabled` y
  `third_party.revoked` (F:331 a F:335), cada uno con el motivo del funcionario y antes de las
  entradas de consentimiento que provoca (F:294 a F:328). Los conteos anteriores son mínimos, así que
  los tipos de evento nuevos no cambian ninguno.
- Área B5: una comprobación nueva. La referencia de la API no muestra ningún control que dependa de los
  servicios alojados de Scalar (asistente, herramientas de desarrollo, compartir, desplegar, SDK, MCP,
  cliente alojado) ni enlaces a ellos (G:54). La captura 09 de la corrida anterior mostraba «Ask AI»,
  «Developer Tools», «Configure», «Share», «Deploy», «Generate SDK» y «Generate SDKs & MCP»; la nueva
  ya no muestra ninguno.

**Cifras que cambian respecto de la corrida anterior.**

| Dato | Corrida anterior | Corrida final |
|---|---|---|
| Comprobaciones del recorrido | 203 | 208 (F:370) |
| Entradas verificadas en la cadena (paso 8.1) | 122 | 201 (F:290) |
| Primer rechazo tras la revocación del consumidor (paso 6.2) | 16 ms | 19 ms (F:204) |
| Llegada de la notificación de revocación (paso 6.3) | unos 4,5 s | unos 4,0 s (F:213) |
| Comprobaciones en navegador | 33 | 34 (G:110) |
| Registros verificados desde el portal (área B8) | 164 | 208 (G:86) |

Por la línea nueva, los pasos 8.3 y 9 empiezan en F:350 y F:360, y las áreas B6, B7 y B8 en G:60, G:71
y G:80. El resto de resultados y referencias de las tablas anteriores no cambia.

**Lo que esta corrida no ejercita.** La reutilización de un código de autorización y la revocación
de un refresh token por el tercero (los dos terminan el consentimiento desde el bloque 4c) no se
provocan en el recorrido; las cubre la suite de `of-api`.

**Cambios en el árbol respecto de `b49fbd2`.**

- `of-api/src/oauth/provider.ts`: la revocación de un refresh token por el tercero termina el
  consentimiento con el motivo `refresh_token_revoked_by_third_party`, y la política de revocación
  (solo los tokens propios) queda explícita; su prueba en `of-api/test/consent-revocation.test.ts`, y
  su documentación en `of-api/openapi.yaml` y `of-api/README.md`.
- `e2e/src/walkthrough.ts` y `e2e/src/browser-check.ts`: las comprobaciones nuevas descritas arriba.
- `docs/evidencias/`: los logs de esta corrida, las capturas renovadas, este documento e `INDICE.md`.

## Corrida tras la fase 3

Fecha: 30 de noviembre de 2026 (los logs están en UTC, 01/12 hacia las 03:23). **Código definitivo:
commit `402c047`**, sin cambios en el árbol, que incluye todos los ajustes de la fase 3: revocación
comprobada bajo el bloqueo de la cadena, avisos en paralelo y validación de la fuente (bloques 5a y 5b),
respuestas `503` ante una base o una fuente caídas y dirección del cliente fuera del registro técnico
(5f), formato de montos y motivo catalogado en los avisos (5g), y la corrección H6 del informe de
seguridad y estrés. Las referencias `P:n` son líneas de `2026-11-30_e2e_recorrido_final2.log` y las
`Q:n`, de `2026-11-30_e2e_navegador_final2.log`.

**Base limpia.** Se borró `.local/stack/demo-third-party.json` y la pila se levantó con
`SEED_DEMO_DATA=true` sobre el volumen `open-finance-final-postgres-data`, recreado vacío con un archivo
de sobrescritura local que solo cambia el volumen. El volumen de demostración original, con los datos de
las corridas del 17/11, no se tocó. Las cinco migraciones se aplicaron desde cero y la semilla creó un
tercero de demostración nuevo y su llave
([`2026-11-30_stack_final2_docker.log`](2026-11-30_stack_final2_docker.log)). La base de desarrollo de
`of-api` estaba detenida.

| Log | Contenido |
|---|---|
| [`2026-11-30_e2e_recorrido_final2.log`](2026-11-30_e2e_recorrido_final2.log) | Corrida completa desde cero (`--fresh`): 24 pasos, 208 comprobaciones, todas en verde (P:370) |
| [`2026-11-30_e2e_navegador_final2.log`](2026-11-30_e2e_navegador_final2.log) | Comprobación en Chromium: 8 áreas, 34 comprobaciones, sin incidencias, 19 capturas (Q:107 a Q:110) |
| [`2026-11-30_stack_final2_registro-ip.log`](2026-11-30_stack_final2_registro-ip.log) | Barrido del registro técnico de la API tras las dos corridas: ninguna dirección del cliente |

**Cifras respecto de la corrida final del bloque 4c.**

| Dato | Bloque 4c | Código definitivo |
|---|---|---|
| Pasos y comprobaciones del recorrido | 24 y 208 | 24 y 208 (P:370) |
| Entradas verificadas en la cadena (paso 8.1) | 201 (volumen con corridas anteriores) | 39 (base nueva; P:290) |
| Primer rechazo tras la revocación del consumidor (paso 6.2) | 19 ms | 20 ms (P:204) |
| Llegada del aviso de revocación (paso 6.3) | unos 4,0 s | unos 1,5 s (P:213) |
| Comprobaciones en navegador | 34 | 34 (Q:110) |
| Llamadas del portal a la API, todas con el origen del portal permitido | 21 | 21 (Q:108) |
| Registros verificados desde el portal (área B8) | 208 | 46 (Q:86) |

La llegada de los avisos depende de en qué punto del sondeo del trabajador de avisos cae la revocación;
en esta corrida, los cuatro avisos del consentimiento (revocado, suspendido, de nuevo vigente y revocado)
llegaron firmados y verificados entre 1,5 y 5,1 s después (P:213, P:238, P:254 y P:276). La revocación
con la comprobación bajo el bloqueo y la entrega en paralelo no cambiaron ningún resultado del
recorrido: el token deja de servir de inmediato (paso 6.2).

**Capturas.** Las 19 capturas de esta corrida están en [`capturas/`](capturas/) con el prefijo
`2026-11-30_` y los mismos números y nombres; las del 17/11 se conservan. Muestran los datos de esta base
nueva (otro tercero de prueba, 46 registros en la cadena), en la 02 la guía con los motivos de los avisos
y en la 09 la introducción actual de la referencia.

**Dirección del cliente en el registro técnico.** Tras el recorrido y el navegador, las 167 líneas de
petición del registro de la API llevan `req.client` (un resumen HMAC de 16 caracteres, 3 clientes
distintos) y ninguna `remoteAddress`, `remotePort` ni cabecera de reenvío sin ocultar; ninguna línea
contiene una dirección IPv4 fuera de las cabeceras `Host`, `Origin` y `Referer`, que nombran al servidor
y no al cliente.

**Lo que esta corrida no ejercita.** Las caídas de PostgreSQL y de la fuente durante el recorrido no se
provocan aquí: las cubren `of-api/test/dependency-outage.test.ts` y el escenario E6 del informe de
seguridad y estrés, repetido sobre este mismo código.

**Corridas anteriores de esta fase.** Se conservan como historia, con su fila en `INDICE.md`:

- Bloque 5f (`70382d1`): `2026-11-30_e2e_recorrido_final-5f.log` y `2026-11-30_e2e_navegador_final-5f.log`,
  con el mismo resultado (24 y 208, 8 y 34). Su primer intento en navegador
  (`2026-11-30_e2e_navegador_final-5f_primer-intento.log`) se detuvo en B5: la referencia (Scalar) dibuja
  las operaciones solo cuando se acercan a la vista y el párrafo nuevo de `openapi.yaml` sobre las
  dependencias no disponibles empujó la primera operación fuera de la pantalla inicial. Desde entonces
  `e2e/src/browser-check.ts` lleva la vista al grupo «Consents» antes de esperar la operación. En aquella
  corrida, el registro del receptor de avisos del paso 9 incluía avisos de las pruebas de estrés, porque
  el contenedor del receptor era el mismo; en esta, el receptor es nuevo y solo muestra los del recorrido
  (P:363 a P:367).
- `abf83a0`: `2026-11-30_e2e_recorrido_final.log` y `2026-11-30_e2e_navegador_final.log`, también 24 y 208,
  8 y 34. En la repetición del escenario E6 sobre ese código apareció el defecto H6, corregido en `402c047`,
  por lo que el recorrido y el navegador se repitieron sobre el código definitivo.
