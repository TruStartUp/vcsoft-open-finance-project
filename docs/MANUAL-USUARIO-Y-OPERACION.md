# Manual de usuario y de operación

Módulo de finanzas abiertas. Versión del 30 de noviembre de 2026, contrastada con el código del repositorio (API `of-api`, portal `of-portal` y despliegue `docker-compose.yml`).

El manual está organizado por públicos. Cada persona puede leer solo su parte: el funcionario de la entidad (sección 2), el tercero que se integra (sección 3), el consumidor (sección 4) y el equipo que despliega y opera el módulo (secciones 5 a 7). La sección 1 es común y la sección 8 reúne las tablas de consulta.

Documentos relacionados, todos en este repositorio:

| Documento | Para qué consultarlo |
|---|---|
| Especificación navegable de la API (`/api/docs` en el propio módulo; fuente en `of-api/openapi.yaml`) | Cada operación, sus parámetros, sus respuestas, sus alcances y el catálogo de errores |
| `docs/CONTRATO-INTERFAZ-DE-DATOS.md` | Cómo conectar la fuente de datos de la entidad |
| `docs/INFORME-SEGURIDAD-Y-ESTRES.md` | Modelo de amenazas, controles, pruebas de estrés y cifras operativas |
| `README.md`, `of-api/README.md`, `of-portal/README.md`, `e2e/README.md` | Documentación técnica de cada componente |

## Contenido

1. [Introducción](#1-introducción)
   1. [Qué es el módulo](#11-qué-es-el-módulo)
   2. [Qué garantiza](#12-qué-garantiza)
   3. [Componentes](#13-componentes)
   4. [Glosario](#14-glosario)
   5. [Requisitos](#15-requisitos)
2. [Operador de la entidad: consola de administración](#2-operador-de-la-entidad-consola-de-administración)
   1. [Ingresar con el token de administración](#21-ingresar-con-el-token-de-administración)
   2. [Revisar y habilitar un tercero](#22-revisar-y-habilitar-un-tercero)
   3. [Suspender, rehabilitar y revocar un tercero](#23-suspender-rehabilitar-y-revocar-un-tercero)
   4. [Revisar consentimientos, su evidencia y su historial](#24-revisar-consentimientos-su-evidencia-y-su-historial)
   5. [Revocar un consentimiento](#25-revocar-un-consentimiento)
   6. [Consultar el registro de accesos y verificar su integridad](#26-consultar-el-registro-de-accesos-y-verificar-su-integridad)
   7. [Marcas de control: pedirlas, guardarlas fuera y verificarlas](#27-marcas-de-control-pedirlas-guardarlas-fuera-y-verificarlas)
   8. [Solicitudes de portabilidad](#28-solicitudes-de-portabilidad)
   9. [Avisos al tercero y su reencolado](#29-avisos-al-tercero-y-su-reencolado)
3. [Tercero que se integra](#3-tercero-que-se-integra)
   1. [Recorrido de una integración](#31-recorrido-de-una-integración)
   2. [Solicitud de habilitación](#32-solicitud-de-habilitación)
   3. [Llaves](#33-llaves)
   4. [Autenticación y tokens: PAR, PKCE, private_key_jwt y DPoP](#34-autenticación-y-tokens-par-pkce-private_key_jwt-y-dpop)
   5. [Solicitud de consentimiento con authorization_details](#35-solicitud-de-consentimiento-con-authorization_details)
   6. [Consulta de datos](#36-consulta-de-datos)
   7. [Portabilidad de crédito de consumo](#37-portabilidad-de-crédito-de-consumo)
   8. [Consentimientos, renovación y terminación](#38-consentimientos-renovación-y-terminación)
   9. [Avisos firmados y cómo verificarlos](#39-avisos-firmados-y-cómo-verificarlos)
   10. [Autogestión de la aplicación](#310-autogestión-de-la-aplicación)
   11. [Errores frecuentes y qué hacer](#311-errores-frecuentes-y-qué-hacer)
   12. [Entorno de pruebas con consumidores simulados](#312-entorno-de-pruebas-con-consumidores-simulados)
4. [Consumidor](#4-consumidor)
   1. [Autorizar el acceso a sus datos](#41-autorizar-el-acceso-a-sus-datos)
   2. [Revisar y revocar en «Mis autorizaciones»](#42-revisar-y-revocar-en-mis-autorizaciones)
   3. [Mensajes que puede ver](#43-mensajes-que-puede-ver)
5. [Operación técnica](#5-operación-técnica)
   1. [Despliegue con Docker y puertos](#51-despliegue-con-docker-y-puertos)
   2. [Variables de entorno](#52-variables-de-entorno)
   3. [Generación de secretos](#53-generación-de-secretos)
   4. [Migraciones y semilla](#54-migraciones-y-semilla)
   5. [Salud](#55-salud)
   6. [Registros técnicos](#56-registros-técnicos)
   7. [Respaldos](#57-respaldos)
   8. [Rotación de claves](#58-rotación-de-claves)
   9. [Conexión de una fuente de datos real](#59-conexión-de-una-fuente-de-datos-real)
   10. [Límites de peticiones](#510-límites-de-peticiones)
   11. [Destinos permitidos para los avisos](#511-destinos-permitidos-para-los-avisos)
   12. [Escalado y su techo medido](#512-escalado-y-su-techo-medido)
6. [Procedimientos ante incidentes](#6-procedimientos-ante-incidentes)
7. [Paso a producción](#7-paso-a-producción)
8. [Anexos](#8-anexos)
   1. [Catálogo de errores](#81-catálogo-de-errores)
   2. [Errores del servidor de autorización](#82-errores-del-servidor-de-autorización)
   3. [Estados del consentimiento](#83-estados-del-consentimiento)
   4. [Estados del tercero](#84-estados-del-tercero)
   5. [Eventos de la cadena de accesos](#85-eventos-de-la-cadena-de-accesos)
   6. [Motivos que aparecen en historiales y avisos](#86-motivos-que-aparecen-en-historiales-y-avisos)

---

## 1. Introducción

### 1.1 Qué es el módulo

El módulo de finanzas abiertas permite a la entidad (Bancolombia) compartir los datos de sus clientes con terceros autorizados, siempre con el consentimiento previo, expreso e informado del consumidor financiero. Está construido sobre las reglas de seguridad y tecnología de la Circular Externa 004 de 2024 y preparado para adoptar los estándares de intercambio de la Superintendencia Financiera, cuando se publiquen, por medio de una capa de adaptación.

Hoy entrega cuatro categorías de datos: identificación y contacto del cliente, cuentas y depósitos, créditos de consumo con sus condiciones y el paquete de información para la portabilidad de un crédito de consumo. Mientras la entidad no conecte su interfaz de datos, el módulo trabaja sobre una fuente de datos simulada con clientes ficticios.

### 1.2 Qué garantiza

* **Ningún dato sale sin un consentimiento vigente** que cubra a ese tercero, ese propósito y esas categorías de datos. Ninguna ruta de la API recibe un identificador de cliente: el cliente es siempre el titular del consentimiento que respalda el token.
* **Revocación con efecto inmediato.** El consumidor, el tercero o un funcionario pueden revocar un consentimiento; los tokens emitidos con él dejan de servir en la petición siguiente.
* **Solo terceros habilitados** obtienen y usan tokens. Suspender o revocar a un tercero surte efecto de inmediato y arrastra a sus consentimientos.
* **Tokens ligados a quien los pidió.** Un token robado no sirve sin la llave privada del tercero (DPoP).
* **Trazabilidad verificable.** Cada acceso, rechazo, consentimiento, revocación y cambio de estado queda en una cadena de registros sellada; alterar, borrar o insertar un registro rompe la cadena, y las marcas de control detectan el borrado del final.
* **Evidencia del consentimiento.** Se guarda cuándo y por qué canal decidió el consumidor, la versión de los términos y exactamente lo que la pantalla le mostró.
* **Independencia del formato de intercambio y de la fuente de datos.** El formato que recibe el tercero y la fuente de los datos se cambian sin rediseñar el módulo.

### 1.3 Componentes

| Componente | Dónde vive | Quién lo usa |
|---|---|---|
| Servidor de autorización OAuth 2.0 (perfil FAPI 2.0) | API, rutas `/oauth/*` | Terceros |
| API para terceros: consentimientos, datos, portabilidad, autogestión | API, rutas `/open-finance/*` | Terceros |
| Pantalla de consentimiento y panel «Mis autorizaciones» | API, rutas `/interaction/*` y `/consumer/*` | Consumidores |
| Registro de terceros y gestor de consentimientos | API | Todos, a través de las demás piezas |
| Registro de accesos encadenado y marcas de control | API, base de datos | Funcionarios y auditoría |
| Avisos firmados al tercero | API (trabajador interno) | Terceros |
| Capa de adaptación (perfil de intercambio) | API | Transparente para todos |
| Interfaz de datos y fuente simulada | API | Transparente; la entidad aporta su implementación |
| Portal: guía, solicitud de habilitación, entorno de pruebas y administración | `of-portal` | Terceros y funcionarios |
| Especificación navegable | API, `/api/docs` | Terceros y equipo técnico |
| Base de datos PostgreSQL | Contenedor `postgres` | Solo el módulo |

Todo el estado del módulo vive en una sola base de datos PostgreSQL: no hay caché ni colas externas que operar.

### 1.4 Glosario

| Término | Significado |
|---|---|
| **Consentimiento** | Autorización del consumidor a un tercero para consultar unas categorías de datos, con un propósito y hasta una fecha. Es un registro propio del módulo, con evidencia, historial y ciclo de vida (anexo 8.3). En las pantallas del consumidor se llama «autorización». |
| **Tercero** | Entidad o empresa registrada en el módulo que, con el consentimiento del consumidor, consulta sus datos. Tiene una o varias aplicaciones (clientes OAuth), cada una con su `client_id` y sus llaves públicas. |
| **RAR** | *Rich Authorization Request* (RFC 9396). Formato con el que el tercero pide el consentimiento: un objeto `authorization_details` de tipo `customer_data_access` que dice qué datos, para qué y hasta cuándo. |
| **DPoP** | *Demonstrating Proof of Possession* (RFC 9449). Cada token queda ligado a una llave del tercero y cada petición lleva una prueba firmada con esa llave, válida para ese método y esa URL, por 60 segundos y una sola vez. |
| **PAR** | *Pushed Authorization Request* (RFC 9126). El tercero envía la solicitud de autorización directamente al módulo, no por el navegador, y recibe un `request_uri` con el que redirige al consumidor. Es obligatorio. |
| **PKCE** | *Proof Key for Code Exchange* (RFC 7636). Garantiza que solo quien inició la solicitud puede canjear el código. Obligatorio, con `S256`. |
| **`private_key_jwt`** | Única forma en que un tercero se autentica ante el servidor de autorización: una aserción firmada con su llave privada (ES256 o PS256). No hay contraseñas compartidas. |
| **Perfil de intercambio** | Formato de las respuestas que recibe el tercero. Se elige por configuración (`EXCHANGE_PROFILE`) y se declara en la cabecera `Exchange-Profile` de cada respuesta. Hoy opera `base-0.1`, propio y provisional. |
| **Cadena de accesos** (registro de accesos) | Registro de solo anexado donde cada entrada lleva un número de secuencia contiguo y un sello HMAC que incluye el sello de la anterior. |
| **Marca de control** | Firma digital, emitida por el módulo, del número y el sello de la última entrada de la cadena en un momento dado. Guardada fuera del módulo, permite detectar que se borraron entradas del final. |
| **Aviso** | Evento de seguridad firmado (RFC 8417, entregado según RFC 8935) que el módulo envía al tercero cuando un consentimiento suyo deja de estar vigente o vuelve a estarlo. |
| **Funcionario** | Persona de la entidad que usa la consola de administración. |

### 1.5 Requisitos

| Quién | Qué necesita |
|---|---|
| Funcionario | Un navegador actual, la dirección del portal y el token de administración que le entregue el equipo técnico |
| Tercero | Capacidad de generar llaves EC P-256 (ES256) o RSA de 2 048 bits o más (PS256), firmar JWT, y una URI de redirección `https`; para recibir avisos, un punto de recepción `https` público |
| Consumidor | Un navegador; en producción, la identificación que disponga el canal de la entidad |
| Equipo técnico | Docker con Compose v2; Node 22.12 o posterior para generar los secretos y ejecutar las pruebas; `curl` para los procedimientos de este manual |

---

## 2. Operador de la entidad: consola de administración

La consola de administración está en el portal, en la opción **Administración** del menú superior (ruta `/admin`). Tiene cinco secciones: **Terceros**, **Consentimientos**, **Registro de accesos**, **Portabilidad** y **Notificaciones**. Todas las acciones de esta sección pueden hacerse también por la API de administración (`/admin/*`, descrita en la especificación navegable), que es la vía para las marcas de control (2.7).

### 2.1 Ingresar con el token de administración

1. Abra el portal y pulse **Administración**. Aparece el formulario «Administración» con dos campos.
2. En **Token de administración** escriba el token que le entregó el equipo técnico.
3. En **Funcionario (opcional)** escriba su identificador (hasta 64 caracteres: letras sin tildes, dígitos, punto, guion, guion bajo o `@`). Ese nombre queda en el historial de cada cambio de estado que haga, con la forma `admin:<identificador>`; si lo deja vacío, el actor queda como `admin:service`.
4. Pulse **Ingresar**. El portal comprueba el token contra la API; si es válido, ve la barra «Administración de la entidad · Funcionario: …» y la sección **Terceros**.

Lo que conviene saber:

* El token se guarda **solo en la memoria de la pestaña**: nunca en el almacenamiento del navegador, en cookies ni en la dirección. Al recargar o cerrar la pestaña, al pulsar **Cerrar sesión** o si la API rechaza el token, tendrá que escribirlo de nuevo. Si el token deja de valer durante la sesión, verá el aviso «La API rechazó el token: la sesión de administración terminó. Ingresa de nuevo.»
* «El token de administración no es válido.» indica un token equivocado o ya rotado (5.8).
* Hoy hay un único token de servicio. Cuando la entidad conecte su proveedor de identidad corporativo, el ingreso cambiará sin afectar el resto de la consola.

### 2.2 Revisar y habilitar un tercero

Un tercero que envía su solicitud queda **Pendiente** y no puede obtener tokens hasta que un funcionario lo habilite.

1. En **Terceros**, el filtro **Estado** muestra por defecto los **Pendientes**. La tabla lista razón social, NIT, estado, número de aplicaciones y fecha de registro.
2. Pulse la razón social. La ficha muestra estado, NIT, correo de contacto, identificador y fecha de registro; debajo, **Ciclo de vida** con los botones permitidos, **Aplicaciones** (con `client_id`, estado, concesiones, alcances, URI de redirección, número de llaves registradas o la URI de su JWKS, y URI de notificaciones) y **Historial de estados**.
3. Valide la solicitud con los procedimientos de la entidad (identidad del tercero, NIT, URI de redirección declaradas).
4. Pulse **Habilitar**. Se abre un formulario con **Motivo (opcional)**; el texto bajo el formulario explica la consecuencia: «Podrá obtener tokens…».
5. Pulse **Confirmar: habilitar**. Verá «El tercero quedó habilitado.», el estado **Habilitado** y una fila nueva en el historial con su nombre de funcionario.

Si la solicitud no procede, use **Revocar** desde el estado pendiente (2.3). Un tercero revocado no puede volver a habilitarse, y el mismo NIT no puede registrarse otra vez.

### 2.3 Suspender, rehabilitar y revocar un tercero

| Acción | Desde | Efecto inmediato | Motivo |
|---|---|---|---|
| **Suspender** | Habilitado | El tercero deja de obtener tokens; se borran sus tokens de acceso, códigos y solicitudes pendientes; sus consentimientos vigentes pasan a suspendidos y se le avisa | Obligatorio |
| **Habilitar** (rehabilitar) | Suspendido | Vuelve a obtener tokens; sus consentimientos suspendidos que sigan dentro de su vigencia vuelven a vigentes (se le avisa), y los que vencieron quedan como vencidos | Opcional |
| **Revocar** | Pendiente, habilitado o suspendido | Definitivo: se borran además sus tokens de renovación y sus autorizaciones; sus consentimientos vigentes y suspendidos quedan revocados y se le avisa | Obligatorio |

Procedimiento:

1. Abra la ficha del tercero (**Terceros**, filtro del estado correspondiente, razón social).
2. Pulse **Suspender**, **Habilitar** o **Revocar**. Se abre el formulario con el título de la acción y el campo **Motivo**, marcado como «(obligatorio)» para suspender y revocar.
3. Escriba el motivo (entre 3 y 500 caracteres). Quedará en el historial del tercero y en la cadena de accesos, junto con su nombre de funcionario. Es interno: los avisos que recibe el tercero por sus consentimientos llevan solo el código `third_party_suspended`, `third_party_reenabled` o `third_party_revoked` (anexo 8.6).
4. Pulse **Confirmar: suspender** o **Confirmar: revocar**. Verá el resultado, por ejemplo «El tercero quedó suspendido. Sus consentimientos vigentes se suspendieron.» o «El tercero quedó revocado. Sus consentimientos se revocaron.».
5. Si quiere comprobar el arrastre, vaya a **Consentimientos** y filtre por ese tercero.

Si dos funcionarios cambian el mismo tercero a la vez, uno de los dos recibe un error de conflicto (`status_change_conflict` o `invalid_status_transition`): recargue la ficha y vea el estado real. Un tercero revocado muestra «Un tercero revocado no admite más cambios de estado.».

### 2.4 Revisar consentimientos, su evidencia y su historial

1. En **Consentimientos**, use los filtros **Estado**, **Tercero**, **Consumidor (identificador)** y **Propósito**, y pulse **Filtrar** (o **Limpiar**).
2. La tabla «Consentimientos, del más reciente al más antiguo» muestra el identificador, el estado (Solicitada, Vigente, Rechazada, Revocada, Vencida, Suspendida), el tercero, el propósito, las categorías de datos y la fecha de vencimiento. Si hay más resultados, aparece un botón para cargar más.
3. Pulse un identificador para ver el detalle:
   * **Resumen:** estado, tercero y aplicación, identificador del consumidor (nunca sus datos personales), propósito y su descripción, categorías y vigencia.
   * **Evidencia:** fecha de la decisión, canal («Pantalla del módulo»), versión de los términos, navegador y dirección IP del consumidor, y el recuadro **Lo que vio el consumidor**, con quién solicitaba (razón social, NIT y aplicación), para qué, qué datos en lenguaje claro y hasta cuándo, tal como se le mostró.
   * **Historial:** cada cambio de estado con fecha, estado anterior y nuevo, motivo y actor. Un consentimiento otorgado empieza siempre con «Solicitada» (atribuida al tercero) seguida de «Vigente» o «Rechazada» (atribuida al consumidor).

El estado «Vencida» se calcula al leer: un consentimiento cuya vigencia terminó aparece vencido aunque su cambio de estado se registre minutos después (el módulo lo anota cada diez minutos).

### 2.5 Revocar un consentimiento

1. Abra el detalle del consentimiento (2.4). La sección **Revocación** solo aparece si está vigente o suspendido.
2. Pulse **Revocar**, escriba el **Motivo** (obligatorio, 3 a 500 caracteres) y pulse **Confirmar revocación**.
3. Verá «El consentimiento quedó revocado. Los tokens emitidos con él dejaron de servir.». El historial muestra la revocación con su nombre y el motivo, y la sección **Notificaciones** muestra el aviso al tercero si este registró una URI de notificaciones.

La revocación es inmediata y solo afecta a ese consentimiento: los que el consumidor dio a otros terceros o para otros propósitos siguen vigentes.

**El motivo que escriba es interno**: queda en el historial del consentimiento y en la cadena de accesos, con su nombre, pero no llega al tercero. El aviso de revocación lleva en su campo `reason` solo el código `revoked_by_entity` (anexo 8.6). Aun así, no escriba datos del consumidor que no hagan falta: el motivo lo leen los demás funcionarios y los auditores.

### 2.6 Consultar el registro de accesos y verificar su integridad

**Consultar.**

1. En **Registro de accesos**, filtre por **Evento** (por ejemplo `data.access` o `consent.revoked`; la lista completa está en el anexo 8.5), **Tercero**, **Consentimiento** o **Consumidor (identificador)** y pulse **Filtrar**.
2. La tabla «Registros en orden de secuencia» muestra secuencia, fecha, evento, resultado (**Permitido** o **Rechazado**), tercero, consentimiento, recurso o motivo, y el inicio del sello (*hash*). Pase el cursor sobre un identificador o un sello para verlo completo.

**Verificar la integridad.**

1. En el recuadro **Integridad**, pulse **Verificar integridad**. La verificación recorre la cadena completa; según el informe de estrés, 241 618 entradas se verifican en unos 2,25 segundos en el equipo de pruebas (Informe de seguridad y estrés, sección 6, E4).
2. Lea el resultado:

| Lo que ve | Qué significa | Qué hacer |
|---|---|---|
| «La cadena está íntegra. Se verificaron N registros.» con la secuencia y el sello del último | Ninguna entrada se alteró, borró o insertó en medio de la cadena | Nada. Para detectar un borrado del final, verifique también contra la última marca de control (2.7) |
| «No se puede verificar el registro S: se selló con la clave K, que ya no está configurada…» (`unknown_key`) | Una entrada se selló con una clave que el módulo ya no tiene | Avise al equipo técnico: si la clave K existió, debe volver a configurarse entre las anteriores (6.3) |
| «La cadena está rota en la secuencia S: …» | Falta una entrada, una entrada no apunta a la anterior o su contenido no corresponde a su sello | Trátelo como incidente de seguridad (6.3) |

### 2.7 Marcas de control: pedirlas, guardarlas fuera y verificarlas

La cadena demuestra que nada se alteró en medio, pero si alguien borra las últimas entradas queda una cadena más corta que sigue siendo válida. La marca de control lo detecta: es la firma del módulo sobre la secuencia y el sello de la última entrada en un momento dado. **Solo protege si se guarda fuera de la base de datos del módulo**, en un sitio que los operadores del módulo no puedan modificar (archivo, gestión documental o sistema de auditoría de la entidad, o almacenamiento de una sola escritura). El intervalo entre marcas es la ventana en la que un borrado del final pasaría inadvertido; la recomendación es una marca cada hora y otra al cierre de cada día (Informe de seguridad y estrés, sección 8).

La consola no tiene un botón para esto: se hace con la API de administración, de forma manual o programada. En los comandos, `API` es la URL pública de la API (por ejemplo `http://localhost:3070` en la pila local) y el token se lee sin que quede en el historial de la terminal.

**Pedir y guardar una marca.**

1. Cargue el token y la dirección:

   ```bash
   read -rs ADMIN_TOKEN && export ADMIN_TOKEN
   API=http://localhost:3070
   ```

2. Pida la marca y guárdela con la fecha en el nombre:

   ```bash
   curl -sf -H "Authorization: Bearer $ADMIN_TOKEN" -H "X-Admin-Actor: auditoria" \
     "$API/admin/access-log/checkpoint" > "marca-$(date -u +%Y%m%dT%H%M%SZ).json"
   ```

3. El archivo contiene `checkpoint` (la marca firmada, un JWT de tipo `access-log-checkpoint+jwt`), `sequence`, `hash`, `issued_at` y `kid` (la llave que firmó). Cópielo al almacenamiento externo de la entidad.
4. Si la respuesta es `409 access_log_checkpoint_unavailable`, el módulo no emite marcas porque la cadena no está íntegra o está vacía; el campo `details.problem` dice por qué. Vaya al procedimiento 6.3.

Para programarla, la misma orden del paso 2 puede ejecutarse cada hora desde el planificador de tareas de la entidad, con el token tomado de su gestor de secretos.

**Verificar la cadena contra una marca guardada.**

1. Tome la marca más reciente del almacenamiento externo y envíela:

   ```bash
   MARCA=$(node -p "require('./marca-20261130T120000Z.json').checkpoint")
   curl -s -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
     -d "{\"checkpoint\":\"$MARCA\"}" "$API/admin/access-log/verify"
   ```

2. Lea el resultado:

| Respuesta | Qué significa |
|---|---|
| `"intact": true` con un objeto `checkpoint` (secuencia, sello y fecha de la marca) | La cadena está íntegra y llega a la marca con el mismo sello: no se borró ni se reescribió nada hasta ese punto |
| `"intact": false`, `"problem": "truncated_before_checkpoint"` | La cadena termina antes de la secuencia de la marca: se borraron entradas del final (o se restauró un respaldo anterior a la marca) |
| `"intact": false`, `"problem": "checkpoint_hash_mismatch"` | En esa secuencia hay una entrada distinta de la que fijó la marca: se reescribió el final de la cadena con la clave |
| `"intact": false` con otro `problem` | La cadena está rota antes de llegar a la marca (2.6) |
| `400 access_log_checkpoint_invalid` | La marca está mal formada, no la firmó una llave configurada o la emitió otro módulo |

Ante cualquier resultado distinto de `"intact": true`, siga el procedimiento 6.4.

**Verificar la firma por cuenta propia.** El sistema de auditoría de la entidad puede comprobar una marca sin confiar en el módulo: las llaves públicas están en `GET /admin/access-log/checkpoint/jwks` (también con el token). La marca es un JWT firmado con ES256 o PS256; su cabecera trae `typ: access-log-checkpoint+jwt` y el `kid` de la llave, y su contenido trae `iss` (la URL pública de la API), `iat`, `sequence` y `hash`. Conviene guardar una copia de esas llaves públicas junto a las marcas.

### 2.8 Solicitudes de portabilidad

1. En **Portabilidad**, filtre por **Resultado** («Información entregada» o «Rechazada»), tercero, **Consentimiento** o **Consumidor (identificador)**.
2. La tabla muestra la fecha, el tercero, el consentimiento, el crédito, el resultado, el motivo de un rechazo (`consumer_loan_not_found` si el crédito no es del consumidor, `consumer_loan_not_eligible` si ya está pagado) y el perfil de intercambio con el que se entregó.

Cada solicitud queda también en la cadena como `portability.read`.

### 2.9 Avisos al tercero y su reencolado

El módulo avisa al tercero cuando un consentimiento suyo se revoca (por el consumidor, por un funcionario o por el propio módulo ante una reutilización), vence, se suspende o se reactiva, siempre que el tercero haya registrado una URI de notificaciones. No le avisa de lo que él mismo terminó.

1. En **Notificaciones**, filtre por **Entrega** (Pendiente, Entregada, Fallida) o **Consentimiento**.
2. La tabla muestra la fecha del cambio, el consentimiento, el nuevo estado, la aplicación, el estado de la entrega, los intentos y el último error con el último código HTTP recibido.
3. Interprete el último error:

| Último error | Qué pasó |
|---|---|
| `http_<código>` | El receptor respondió con ese código distinto de 2xx; se reintenta |
| `timeout` | El receptor no respondió dentro del tiempo de espera; se reintenta |
| `network_error` | No hubo conexión; se reintenta |
| `notification_address_not_allowed`, `notification_host_not_allowed`, `notification_scheme_not_allowed`, `notification_uri_invalid` | La dirección del tercero no está permitida (5.11); falla sin reintentos |
| `notification_uri_missing` | El tercero retiró su URI de notificaciones después del cambio; falla sin reintentos |

4. Una notificación **Fallida** (agotó sus intentos o su dirección no está permitida) muestra el botón **Reencolar**. Antes de pulsarlo, confirme con el tercero que corrigió su receptor o su dirección (él puede cambiarla por autogestión, 3.10).
5. Pulse **Reencolar**. Verá «La notificación quedó en cola para un nuevo envío.»; el estado pasa a Pendiente con los intentos a cero, y la cadena registra `notification.requeued` con su nombre, los intentos previos y el último error.

El aviso conserva su identificador (`jti`) en todos los reintentos, para que el tercero descarte duplicados.

---

## 3. Tercero que se integra

Esta sección resume la integración. El detalle de cada operación, con sus esquemas y ejemplos, está en la **especificación navegable** (`/api/docs`), y la **guía de integración** del portal (`/guia`) recorre los once pasos con ejemplos de código que ya usan la URL configurada.

Direcciones que necesita (con `API` la URL pública del módulo):

| Qué | Dónde |
|---|---|
| Emisor (*issuer*) OAuth | `API/oauth` |
| Metadatos del servidor de autorización | `API/oauth/.well-known/openid-configuration` |
| Solicitud de autorización (PAR) | `API/oauth/request` |
| Autorización (navegador del consumidor) | `API/oauth/auth` |
| Tokens | `API/oauth/token` |
| Introspección y revocación de tokens | `API/oauth/token/introspection`, `API/oauth/token/revocation` |
| API de datos (audiencia de los tokens) | `API/open-finance` |
| Llaves públicas de los avisos | `API/open-finance/notifications/jwks` |

### 3.1 Recorrido de una integración

```mermaid
sequenceDiagram
    autonumber
    participant T as Tercero
    participant P as Portal
    participant F as Funcionario de la entidad
    participant AS as Servidor de autorización
    participant C as Consumidor (navegador)
    participant API as API de datos

    T->>P: Solicitud de habilitación con llaves públicas
    P-->>T: Tercero pendiente y client_id
    F->>P: Habilita al tercero
    T->>AS: PAR con authorization_details, PKCE, private_key_jwt y prueba DPoP
    AS-->>T: request_uri
    T->>C: Redirige a /oauth/auth con client_id y request_uri
    C->>AS: Se identifica y autoriza en la pantalla del módulo
    AS-->>C: Redirige a la URI del tercero con code, state e iss
    C->>T: Entrega el código
    T->>AS: Canje del código con code_verifier, aserción y prueba DPoP
    AS-->>T: Token de acceso DPoP, token de renovación y consent_id
    T->>API: Consulta con Authorization DPoP y prueba nueva
    API-->>T: Solo los datos consentidos, con Exchange-Profile
    AS--)T: Avisos firmados si el consentimiento cambia
```

### 3.2 Solicitud de habilitación

1. Desde el portal, **Solicitar habilitación** (`/solicitud`), o por API con `POST /registry/third-parties`.
2. Datos: razón social, NIT con dígito de verificación (por ejemplo `900123456-7`; el portal y la API comprueban el dígito), correo de contacto y la primera aplicación: nombre, URI de redirección `https`, tipos de concesión (por defecto `authorization_code`, `refresh_token` y `client_credentials`), alcances (por defecto `openid offline_access customer_data consents applications`), **la llave pública** (un JWKS) **o la URI donde publica su JWKS**, y opcionalmente la URI de notificaciones.
3. La respuesta (pantalla «Solicitud recibida») le da el identificador del tercero y el `client_id` de la aplicación, con el estado «Pendiente de habilitación». El `client_id` es el emisor y el sujeto de sus aserciones.
4. Mientras esté pendiente, cualquier petición de token responde `invalid_client`. Espere a que la entidad lo habilite.

Nunca envíe la llave privada: el registro rechaza un JWKS con miembros privados. La ruta pública admite 5 solicitudes por hora desde una misma dirección (5.10); un NIT ya registrado responde `409 third_party_already_registered`.

### 3.3 Llaves

* **Llave de la aplicación**, para firmar las aserciones `private_key_jwt`: EC P-256 con ES256 o RSA de 2 048 bits o más con PS256. Se registra su parte pública (JWKS o `jwks_uri`). Puede registrar hasta 10 llaves; incluya un `kid` en cada una.
* **Llave DPoP**, para firmar las pruebas DPoP: ES256 o PS256. No se registra: va dentro de cada prueba, y el token queda ligado a ella. Puede ser la misma de la aplicación o una distinta; lo recomendable es una distinta.
* Guarde las llaves privadas en su propio gestor de secretos. Para rotarlas sin cortes, use la autogestión (3.10).

### 3.4 Autenticación y tokens: PAR, PKCE, private_key_jwt y DPoP

Reglas que aplica el servidor de autorización (perfil FAPI 2.0):

* Solo el flujo de código de autorización para datos del consumidor, siempre con **PAR**: el navegador nunca lleva los parámetros de la solicitud.
* **PKCE** con `code_challenge_method=S256` en cada solicitud.
* Autenticación del cliente solo con **`private_key_jwt`**: aserción con `iss` y `sub` iguales al `client_id`, audiencia igual al emisor (`API/oauth`), un `jti` único (cada aserción se acepta una sola vez) y firma ES256 o PS256.
* Cada petición al endpoint de tokens lleva una **prueba DPoP** (cabecera `DPoP`) con `htm` y `htu` de esa petición; sin ella el módulo no emite tokens. Envíe también una prueba en PAR, con la misma llave, para ligar el código a ella. Los tokens emitidos son de tipo `DPoP`.
* La respuesta de autorización trae `iss`: compruebe que es el emisor del módulo y que `state` es el suyo.
* El código de autorización vale como máximo 60 segundos y **se canjea una sola vez**. Presentarlo dos veces anula sus tokens y revoca el consentimiento (`authorization_code_replay`).
* Los tokens de acceso son opacos, duran 5 minutos por defecto y se comprueban contra la base de datos en cada uso.
* Con `client_credentials` se obtienen solo los alcances `consents` y `applications`, nunca datos del consumidor.

### 3.5 Solicitud de consentimiento con authorization_details

Cada solicitud lleva **exactamente un** detalle de tipo `customer_data_access`. Un propósito distinto necesita otro consentimiento.

```json
[{
  "type": "customer_data_access",
  "actions": ["read"],
  "datatypes": ["customer_profile", "consumer_loans", "consumer_loan_portability"],
  "purpose": "credit_portability_assessment",
  "purpose_description": "Estudiar el traslado de tu crédito de consumo",
  "expires_at": "2027-05-17T00:00:00Z"
}]
```

| Campo | Regla |
|---|---|
| `actions` | Solo `["read"]` |
| `datatypes` | Una o más de `customer_profile`, `deposit_accounts`, `consumer_loans`, `consumer_loan_portability`, sin repetir |
| `purpose` | Código de 3 a 64 letras minúsculas, dígitos o guion bajo. Los propósitos con texto propio en las pantallas son `credit_portability_assessment`, `credit_application_assessment`, `personal_finance_management` y `account_aggregation` |
| `purpose_description` | Entre 10 y 500 caracteres: el consumidor la lee en la pantalla, escríbala para él |
| `expires_at` | Fecha y hora RFC 3339 en el futuro y como máximo a 365 días (`CONSENT_MAX_VALIDITY_DAYS`) |
| Portabilidad | `consumer_loan_portability` solo con el propósito `credit_portability_assessment` y junto con `consumer_loans` |

Pida en `scope` `openid offline_access customer_data` (y `consents` si quiere consultar el consentimiento con ese mismo token). Un detalle inválido responde con el error OAuth `invalid_authorization_details` y una descripción que nombra el campo.

Al canjear el código, la respuesta trae `authorization_details` con lo aprobado y el **`consent_id`**. Guárdelo: identifica el consentimiento en la API, en los avisos y ante la entidad.

### 3.6 Consulta de datos

Cada llamada a `/open-finance/*` lleva `Authorization: DPoP <token>` y una prueba DPoP **nueva**, firmada con la llave a la que está ligado el token, con `htm` (método), `htu` (URL sin consulta), `ath` (SHA-256 del token en base64url), un `jti` único y un `iat` de menos de 60 segundos.

| Operación | Categoría que exige |
|---|---|
| `GET /open-finance/customer` | `customer_profile` |
| `GET /open-finance/products/deposit-accounts` | `deposit_accounts` |
| `GET /open-finance/products/consumer-loans` y `/products/consumer-loans/{loanId}` | `consumer_loans` |
| `GET /open-finance/products` | Devuelve lo consentido de `deposit_accounts` y `consumer_loans`; con `?categories=` todas las pedidas deben estar consentidas |

Los números de cuenta y de crédito llegan enmascarados. Los montos (`amount`, en `COP`) y las tasas efectivas anuales (en porcentaje) llegan como texto con punto decimal y exactamente dos decimales, por ejemplo `"1250000.00"` y `"18.50"`; no los convierta a números de coma flotante si necesita exactitud. Solo los saldos de una cuenta (`available_balance` y `ledger_balance`) pueden ser negativos, cuando la cuenta está en sobregiro (`"-35000.00"`). Cada respuesta trae la cabecera `Exchange-Profile` (hoy `base-0.1`). Cada acceso, permitido o rechazado, queda en la cadena de la entidad.

### 3.7 Portabilidad de crédito de consumo

Con un consentimiento que incluya `consumer_loans` y `consumer_loan_portability`, para el propósito `credit_portability_assessment`:

1. `POST /open-finance/portability-requests` con `{"consumer_loan_id": "<id del crédito>"}` devuelve el paquete: saldo a la fecha, tasa efectiva anual, tipo de tasa, plazo restante en meses, cuota, próxima fecha de pago y estado, con la identificación del crédito y un identificador de solicitud.
2. `GET /open-finance/portability-requests/{id}` consulta una solicitud anterior.
3. Un crédito que no es del consumidor responde `404 consumer_loan_not_found`; un crédito pagado, `409 consumer_loan_not_eligible`. Ambos quedan registrados como solicitud rechazada.

### 3.8 Consentimientos, renovación y terminación

* `GET /open-finance/consents/{id}` (alcance `consents`) devuelve el estado de uno de sus consentimientos.
* `DELETE /open-finance/consents/{id}` lo termina. También lo terminan la revocación de su token de renovación o de su token de acceso en `API/oauth/token/revocation`. En esos casos no recibe aviso, porque la terminación es suya.
* **Renovación.** Con `grant_type=refresh_token`, aserción y prueba DPoP obtiene un token de acceso nuevo mientras el consentimiento esté vigente. El servidor rota el token de renovación pasado el 70 % de su vida: use siempre el último que recibió. **Presentar uno ya rotado revoca el consentimiento** (`refresh_token_replay`) y recibirá el aviso: tómelo como señal de que una copia de su token pudo filtrarse.
* La introspección (`API/oauth/token/introspection`) responde `{"active": false}` para un token cuyo consentimiento no está vigente.

### 3.9 Avisos firmados y cómo verificarlos

Si su aplicación tiene URI de notificaciones, el módulo le envía un `POST` con `content-type: application/secevent+jwt` cuando un consentimiento suyo se revoca (por el consumidor, por la entidad o por una reutilización), vence, se suspende o se reactiva.

Para aceptar un aviso:

1. Compruebe que la cabecera del JWT trae `typ: secevent+jwt` y un `alg` ES256 o PS256.
2. Verifique la firma con la llave del `kid`, tomada de `API/open-finance/notifications/jwks` (puede guardarla en caché hasta 5 minutos; si llega un `kid` que no conoce, vuelva a descargarla).
3. Compruebe `iss` (la URL pública de la API), `aud` (su `client_id`) e `iat`.
4. Lea el evento `API/open-finance/events/consent-status-changed` dentro de `events`: trae `consent_id`, `status` (`revoked`, `expired`, `suspended` o `active`), `reason` (siempre un código del anexo 8.6; si lo revocó un funcionario de la entidad, `revoked_by_entity`) y `occurred_at`.
5. **Descarte duplicados por `jti`**: la entrega es «al menos una vez» y el `jti` es el mismo en todos los reintentos.
6. Responda con un código 2xx en menos de 10 segundos (`NOTIFICATION_TIMEOUT_SECONDS`). Cualquier otra respuesta, un error de red o un tiempo agotado se reintentan con esperas crecientes (30 s duplicándose hasta 1 hora, hasta 8 intentos por defecto). El módulo no sigue redirecciones.

La URI debe ser `https`, sin credenciales ni fragmento, y no puede apuntar a direcciones privadas, locales ni reservadas (5.11).

### 3.10 Autogestión de la aplicación

Con un token de `client_credentials` con alcance `applications` (y su prueba DPoP):

* `GET /open-finance/application` muestra su aplicación y el estado del tercero.
* `PATCH /open-finance/application` cambia uno o más de:
  * `notification_uri`: una URI nueva, o `null` para retirarla;
  * `jwks` o `jwks_uri` (uno solo de los dos): sus llaves públicas nuevas.

**Rotación de llaves sin cortes:**

1. Genere la llave nueva.
2. Publique la antigua y la nueva juntas (`PATCH` con un JWKS de las dos, o actualice el documento de su `jwks_uri`).
3. Cambie sus aserciones para firmar con la llave nueva.
4. Publique solo la llave nueva.

El módulo valida las llaves antes de guardarlas, las usa desde la aserción siguiente y registra cada cambio en la cadena (`application.updated`). La autogestión solo funciona mientras el tercero está habilitado.

### 3.11 Errores frecuentes y qué hacer

Los errores de `/open-finance/*` y del registro tienen la forma `{"error": "<código>", "error_description": "...", "details": {...}}`; el servidor de autorización usa los códigos OAuth estándar. El catálogo completo está en el anexo 8.1.

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| `invalid_client` en PAR o en tokens | Tercero aún pendiente, suspendido o revocado; aserción con otra audiencia, `jti` repetido o firmada con una llave no registrada | Compruebe con la entidad su estado; use como audiencia el emisor `API/oauth`, un `jti` nuevo por aserción y la llave registrada |
| `invalid_dpop_proof` | Prueba ausente, repetida, de más de 60 s, con otro método o URL, o sin `ath` correcto | Firme una prueba nueva por petición; `htu` debe ser exactamente la URL pública que llama, sin la consulta |
| `401 invalid_token` | Token vencido, revocado, de otra llave DPoP, de otra audiencia, o tercero no habilitado | Renueve el token; si el consentimiento terminó, pida uno nuevo |
| `403 consent_not_active` | El consentimiento se revocó, venció o se suspendió; `details.reason` lo dice | No reintente; si fue suspendido, espere el aviso de reactivación |
| `403 data_category_not_consented` | La operación necesita una categoría que el consentimiento no tiene; `details` lista lo pedido, lo consentido y lo que falta | Pida solo lo consentido o solicite un consentimiento nuevo |
| `403 purpose_not_consented` | La portabilidad exige el propósito `credit_portability_assessment` | Pida un consentimiento con ese propósito |
| `403 insufficient_scope` | El token no tiene el alcance de la operación | `customer_data` para datos y portabilidad, `consents` para consentimientos, `applications` para autogestión |
| `invalid_grant` al canjear o renovar | Código vencido o ya usado; token de renovación ya rotado o revocado | Un código reutilizado o un refresh rotado **revocan el consentimiento**: no reintente con el mismo valor y revise si hubo una filtración |
| `invalid_authorization_details` | Detalle RAR inválido o más de uno | Corrija el campo que nombra la descripción (3.5) |
| `429 rate_limited` | Demasiadas solicitudes de habilitación desde su dirección | Espere los segundos de `Retry-After` |
| `503 data_source_unavailable` o `database_unavailable` | La fuente de datos o la base del módulo no responden | Reintente después de `Retry-After` |
| `503 temporarily_unavailable` en `/oauth/*` | Igual que el anterior, en el servidor de autorización | Reintente la misma petición después de `Retry-After`: el código o el refresh no se gastan |
| `502 data_source_invalid_response` | La fuente de la entidad respondió fuera del contrato; no se entregó nada | Reintente más tarde y avise a la entidad si persiste |

### 3.12 Entorno de pruebas con consumidores simulados

Mientras la entidad no conecte su fuente real, el módulo usa una fuente simulada con clientes colombianos ficticios.

1. Abra **Entorno de pruebas** en el portal (`/entorno-de-pruebas`), o pida `GET /sandbox/consumers`. Verá cada consumidor de prueba con tipo y número de documento, nombre, ciudad y cuántos créditos y cuentas tiene.
2. Inicie un flujo de autorización (3.4) y, en la pantalla de identificación del módulo, escriba el tipo y el número de documento de un consumidor de prueba.
3. Autorice o rechace. Con el código obtiene el token y consulta los datos.
4. Pruebe la revocación desde «Mis autorizaciones» (4.2) y compruebe que su token deja de servir.

Los datos son deterministas: la misma configuración produce siempre los mismos clientes e identificadores. Los créditos pagados sirven para probar el rechazo de portabilidad. Con una fuente real, el catálogo responde `404 sandbox_not_available`.

---

## 4. Consumidor

El consumidor llega a las pantallas del módulo desde la aplicación del tercero (para autorizar) o desde el enlace «Mis autorizaciones» (para revisar y revocar). Las pantallas no muestran ningún dato personal suyo.

> **Sobre la identificación.** En este entorno la identificación es simulada: se escribe un tipo y número de documento de un cliente de prueba. En producción, la autenticación del consumidor la pondrá el canal de la entidad (por ejemplo, su inicio de sesión habitual), y las pantallas de autorización y de «Mis autorizaciones» se mantienen como se describen aquí.

### 4.1 Autorizar el acceso a sus datos

1. Desde la aplicación del tercero, el consumidor es llevado al módulo.
2. **Identifícate.** Pantalla con el aviso «Entorno de pruebas con clientes simulados. En producción, este paso lo realiza el canal de la entidad.», los campos **Tipo de documento** y **Número de documento** y el botón **Continuar**.
3. **¿Autorizas a <tercero> a consultar tus datos?** La pantalla muestra, con el texto «Revisa la solicitud. Solo se compartirá lo que aparece aquí y solo si la autorizas.»:
   * **Quién solicita:** razón social, NIT y aplicación del tercero;
   * **Para qué:** el propósito y la descripción que escribió el tercero;
   * **Qué datos:** cada categoría en lenguaje claro (por ejemplo, «Datos de identificación y contacto. Nombre, documento de identidad, fecha de nacimiento, correo, celular y ciudad.»);
   * **Hasta cuándo:** la fecha de vencimiento;
   * el recordatorio «Puedes revocar esta autorización en cualquier momento desde «Mis autorizaciones». Si no la autorizas, el tercero no recibirá ningún dato.» y la versión de los términos.
4. El consumidor pulsa **Autorizar** o **No autorizar**. En ambos casos vuelve a la aplicación del tercero. Si no autoriza, el tercero no recibe ningún dato.

La decisión queda guardada como evidencia, con exactamente lo que la pantalla mostró.

### 4.2 Revisar y revocar en «Mis autorizaciones»

1. Abra «Mis autorizaciones» (desde **Consumidores** en el portal o en la ruta `/consumer/authorizations` del módulo) e identifíquese.
2. Cada autorización aparece en una tarjeta con el tercero, su estado (Vigente, Suspendida, Revocada, Vencida, Rechazada), el NIT, **Para qué**, **Qué datos** y la **Vigencia**. Si no ha dado ninguna, verá «No has dado ninguna autorización.».
3. Para revocar una autorización vigente o suspendida, pulse **Revocar esta autorización**. Verá «La autorización quedó revocada. El tercero ya no puede consultar tus datos con ella.» y la tarjeta pasa a **Revocada**. El efecto es inmediato y no afecta a las demás autorizaciones.
4. Pulse **Cerrar sesión** al terminar. La sesión termina sola a los 15 minutos (`CONSUMER_SESSION_TTL_SECONDS`).

### 4.3 Mensajes que puede ver

| Mensaje | Qué significa |
|---|---|
| «No encontramos un cliente con ese documento.» | El documento no corresponde a un cliente |
| «Demasiados intentos» | Más de 10 intentos de identificación en 5 minutos desde la misma conexión; espere unos minutos |
| «La solicitud de autorización no existe o venció» | Pasaron más de 10 minutos o el enlace no es válido; vuelva a empezar desde la aplicación del tercero |
| «Ya respondiste esta solicitud» | La decisión ya quedó registrada; puede verla en «Mis autorizaciones» |
| «El formulario ya no es válido» | Por seguridad, vuelva a cargar la página |
| «Tu sesión terminó» | Identifíquese de nuevo |
| «El tercero no está habilitado» | El tercero no puede recibir autorizaciones en este momento |
| «El servicio no está disponible en este momento» | Inténtelo de nuevo en unos minutos |

Cada página de error indica al final un código para soporte (anexo 8.1).

---

## 5. Operación técnica

### 5.1 Despliegue con Docker y puertos

La pila completa se define en `docker-compose.yml` (proyecto `open-finance`) con cuatro servicios:

| Servicio | Qué hace | Arranca cuando |
|---|---|---|
| `postgres` | PostgreSQL 16, publicado solo en `127.0.0.1`, volumen `open-finance-postgres-data` | Primero; informa salud con `pg_isready` |
| `migrate` | Aplica las migraciones pendientes y, con `SEED_DEMO_DATA=true`, crea el tercero de demostración; termina | La base está sana |
| `api` | La API (`node dist/server.js`) | `migrate` terminó bien |
| `portal` | El portal servido por nginx | La API está sana (`/health`) |

**Puesta en marcha** (desde la raíz del repositorio):

```bash
cp .env.example .env                       # puertos, base de datos y URL públicas de la pila
cp of-api/.env.example of-api/.env         # configuración de la API
npm --prefix of-api ci
npm --prefix of-api run -s secrets:generate
# copie los valores impresos en of-api/.env; el token de administración sale por la salida de error:
# entréguelo al administrador y no lo guarde en ningún archivo
docker compose up -d --build
docker compose ps
```

**Puertos.** Ningún servicio usa un puerto por defecto; todos salen de `.env`:

| Servicio | Variable | Valor de ejemplo |
|---|---|---|
| PostgreSQL (solo `127.0.0.1`) | `POSTGRES_PORT` | 5462 |
| API | `API_PORT` | 3070 |
| Portal | `PORTAL_PORT` | 3071 |

**Detener:** `docker compose stop` (o `docker compose down`; con `-v` se borra también la base de datos, con todo su registro: no lo haga fuera de un entorno de prueba).

**Actualizar a una versión nueva:** `docker compose up -d --build`. El servicio `migrate` aplica las migraciones nuevas antes de que arranque la API.

`of-api/docker-compose.yml` solo levanta la base de desarrollo y pruebas, en el mismo puerto que la de la pila: detenga una antes de levantar la otra.

### 5.2 Variables de entorno

La API lee y valida su configuración al arrancar; si algo falta o no es válido, se detiene con una línea por problema (`config_invalid: Invalid configuration: …`). Los valores de ejemplo están en `of-api/.env.example` y `.env.example`; **los valores secretos no se escriben nunca en este manual ni en el repositorio**.

En la pila, `docker-compose.yml` fija para la API `NODE_ENV=development`, `HOST=0.0.0.0` y deriva `API_PORT`, `PUBLIC_BASE_URL` (de `API_PUBLIC_URL`), `CORS_ALLOWED_ORIGINS` (de `PORTAL_PUBLIC_URL`) y `DATABASE_URL` (de las variables `POSTGRES_*`) del `.env` de la raíz. Esos valores prevalecen sobre los de `of-api/.env`.

**Pila (`.env` de la raíz).**

| Variable | Propósito | Por defecto |
|---|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Credenciales y base de PostgreSQL de la pila | Obligatorias |
| `POSTGRES_PORT` | Puerto de PostgreSQL (en `127.0.0.1`) | Obligatoria |
| `API_PORT`, `PORTAL_PORT` | Puertos publicados de la API y del portal | Obligatorias |
| `API_PUBLIC_URL` | URL de la API tal como la ve el navegador; el emisor OAuth es `<API_PUBLIC_URL>/oauth` | Obligatoria |
| `PORTAL_PUBLIC_URL` | Origen del portal, el único que la API acepta entre orígenes | Obligatoria |
| `SEED_DEMO_DATA` | `true` crea el tercero de demostración al arrancar | `false` |

**API (`of-api/.env`).**

| Variable | Propósito | Por defecto |
|---|---|---|
| `NODE_ENV` | `development`, `test` o `production` | `development` |
| `LOG_LEVEL` | Nivel del registro técnico: `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` | `info` |
| `API_PORT` | Puerto de escucha | Obligatoria |
| `HOST` | Dirección de escucha | `127.0.0.1` |
| `PUBLIC_BASE_URL` | URL pública de la API; el emisor OAuth es `<PUBLIC_BASE_URL>/oauth` y la audiencia de los tokens `<PUBLIC_BASE_URL>/open-finance`. Debe ser `https` en producción | Obligatoria |
| `TRUST_PROXY` | `true` solo detrás de un proxy que termina TLS y fija `X-Forwarded-*` | `false` |
| `DATABASE_URL` | Conexión `postgresql://` a la base del módulo | Obligatoria |
| `TEST_DATABASE_URL` | Base de la suite de pruebas (su nombre termina en `_test`); no la usa el servidor | Solo para pruebas |
| `OIDC_JWKS` | **Secreto.** Llaves privadas de firma del servidor de autorización (JWKS; la primera firma) | Obligatoria |
| `OIDC_COOKIE_KEYS` | **Secreto.** Claves de firma de cookies y formularios, la más nueva primero, de 32 caracteres o más. La primera también sirve para los contadores del límite de peticiones y el resumen de la dirección en el registro técnico | Obligatoria |
| `ADMIN_TOKEN_SHA256` | SHA-256 en hexadecimal del token de administración (el token no se guarda) | Obligatoria |
| `ACCESS_LOG_HMAC_KEY` | **Secreto.** Clave HMAC activa de la cadena (32 bytes o más en base64url) | Obligatoria |
| `ACCESS_LOG_HMAC_KEY_ID` | Identificador de la clave activa, guardado en cada entrada | `k1` |
| `ACCESS_LOG_HMAC_PREVIOUS_KEYS` | **Secreto.** Claves retiradas, como `<id>:<clave>` separadas por comas; solo verifican | Vacía |
| `ACCESS_LOG_CHECKPOINT_JWKS` | **Secreto.** Llaves privadas que firman las marcas de control (la primera firma, todas verifican); no puede repetir llaves de `OIDC_JWKS` ni de `NOTIFICATION_JWKS` | Obligatoria |
| `NOTIFICATION_JWKS` | **Secreto.** Llaves privadas que firman los avisos (la primera firma, todas se publican); no puede repetir llaves de `OIDC_JWKS` | Obligatoria |
| `NOTIFICATION_MAX_ATTEMPTS` | Intentos de entrega antes de dar el aviso por fallido (1 a 50) | 8 |
| `NOTIFICATION_RETRY_BASE_SECONDS` | Primera espera entre intentos; se duplica en cada intento | 30 |
| `NOTIFICATION_RETRY_MAX_SECONDS` | Tope de la espera entre intentos | 3600 |
| `NOTIFICATION_TIMEOUT_SECONDS` | Tiempo máximo de cada intento (1 a 60) | 10 |
| `NOTIFICATION_POLL_INTERVAL_SECONDS` | Cada cuánto revisa la bandeja el trabajador | 5 |
| `NOTIFICATION_ALLOWED_HOSTS` | Dominios admitidos para las URI de notificaciones (`hooks.tpp.example` o `*.tpp.example`); vacía admite cualquier dominio público | Vacía |
| `NOTIFICATION_ALLOW_PRIVATE_TARGETS` | Admite destinos privados y `http` hacia ellos; prohibido en producción | `true` fuera de producción, `false` en producción |
| `RATE_LIMIT_REGISTRATION_MAX` / `RATE_LIMIT_REGISTRATION_WINDOW_SECONDS` | Solicitudes de habilitación por dirección y ventana | 5 / 3600 |
| `RATE_LIMIT_CONSUMER_LOGIN_MAX` / `RATE_LIMIT_CONSUMER_LOGIN_WINDOW_SECONDS` | Intentos de identificación del consumidor por dirección y ventana (ambas pantallas comparten el cupo) | 10 / 300 |
| `CORS_ALLOWED_ORIGINS` | Orígenes del portal que pueden llamar a `/registry`, `/admin` y `/sandbox` desde el navegador; vacía lo desactiva | Vacía |
| `EXCHANGE_PROFILE` | Perfil de intercambio activo | `base-0.1` |
| `CONSENT_TERMS_VERSION` | Versión de los términos que se muestra y se guarda en la evidencia | `2026-11` |
| `ACCESS_TOKEN_TTL_SECONDS` | Vida del token de acceso (máximo 600) | 300 |
| `AUTHORIZATION_CODE_TTL_SECONDS` | Vida del código de autorización (máximo 60) | 60 |
| `REFRESH_TOKEN_TTL_SECONDS` | Vida del token de renovación | 86400 |
| `INTERACTION_TTL_SECONDS` | Tiempo del consumidor para identificarse y decidir (máximo 3600) | 600 |
| `CONSUMER_SESSION_TTL_SECONDS` | Sesión de «Mis autorizaciones» (máximo 3600) | 900 |
| `CONSENT_MAX_VALIDITY_DAYS` | Vigencia máxima que puede pedir un tercero (1 a 3650) | 365 |
| `CUSTOMER_DATA_SOURCE` | Implementación de la fuente de datos; hoy solo `simulated` | Obligatoria |
| `SIMULATED_SOURCE_SEED` | Semilla de la fuente simulada | `open-finance-demo` |
| `SIMULATED_SOURCE_CUSTOMERS` | Número de clientes simulados (1 a 10 000) | 40 |
| `SIMULATED_SOURCE_REFERENCE_DATE` | Fecha de referencia de los saldos simulados | `2026-11-01` |
| `SIMULATED_SOURCE_LATENCY_MS` | Demora artificial de cada consulta simulada, para pruebas de fallo | 0 |
| `SIMULATED_SOURCE_TIMEOUT_MS` | Tiempo límite de la fuente simulada; una consulta que lo alcance falla como no disponible | 0 (sin límite) |

**Portal.** El contenedor recibe `PORTAL_PORT` y `API_BASE_URL` (la URL de la API vista por el navegador; en la pila sale de `API_PUBLIC_URL`) y escribe con ellas `config.json` al arrancar. En desarrollo local, sin contenedor, se usa `VITE_API_BASE_URL`.

### 5.3 Generación de secretos

```bash
npm --prefix of-api run -s secrets:generate
```

Imprime en la salida estándar, listas para `of-api/.env`, las líneas `OIDC_JWKS`, `OIDC_COOKIE_KEYS`, `ADMIN_TOKEN_SHA256`, `ACCESS_LOG_HMAC_KEY`, `NOTIFICATION_JWKS` y `ACCESS_LOG_CHECKPOINT_JWKS` (llaves ES256 independientes y claves aleatorias de 32 bytes). El **token de administración** sale por la salida de error: entréguelo al funcionario responsable por un canal seguro y no lo guarde en ningún archivo; en la configuración solo va su SHA-256.

Para generar una sola clave HMAC nueva:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Reglas:

* Los secretos viven solo en `.env` (ignorados por git) o en el gestor de secretos del entorno; nunca en el código, en los registros ni en tickets.
* No reutilice una llave entre `OIDC_JWKS`, `NOTIFICATION_JWKS` y `ACCESS_LOG_CHECKPOINT_JWKS`: la API se niega a arrancar si lo detecta.
* Guarde una copia de seguridad de `ACCESS_LOG_HMAC_KEY` (y de las retiradas) y de `ACCESS_LOG_CHECKPOINT_JWKS` en el gestor de secretos: sin ellas la cadena y las marcas antiguas no pueden verificarse (5.7).

### 5.4 Migraciones y semilla

* En la pila, el servicio `migrate` ejecuta `npx prisma migrate deploy` en cada arranque: aplica solo las migraciones pendientes, es idempotente y usa el bloqueo de migraciones de Prisma, así que es seguro con varias instancias. Para repetirlo a mano: `docker compose run --rm migrate`.
* Fuera de la pila (con `DATABASE_URL` apuntando a la base): `npm --prefix of-api run prisma:migrate` aplica y `npm --prefix of-api run prisma:status` informa las pendientes.
* Las migraciones crean, además de las tablas, los disparadores que impiden actualizar, borrar o vaciar el registro de accesos, la evidencia y los historiales (`append_only_violation`).
* **Semilla de demostración.** Con `SEED_DEMO_DATA=true` en la pila (o `npm --prefix of-api run seed` fuera de ella) se crea, una sola vez, el tercero «Fintech Demostración S.A.S.» habilitado; su llave privada queda en `.local/stack/demo-third-party.json` (pila) o `of-api/.local/demo-third-party.json`. No use la semilla en un entorno con datos reales.

### 5.5 Salud

```bash
curl -s http://localhost:3070/health
```

| Respuesta | Significado |
|---|---|
| `200` `{"status":"ok","checks":{"database":"ok","customer_data_source":"ok"},"data_source":"simulated"}` | Base de datos y fuente de datos responden |
| `503` con `"status":"unavailable"` y `"database":"unavailable"` | La base de datos no responde (6.1) |
| `503` con `"customer_data_source":"unavailable"` | La fuente de datos no responde (6.2) |

El contenedor de la API usa esta misma consulta como chequeo de salud, y el portal ofrece `GET /healthz` (responde `ok`). Para comprobar el servidor de autorización: `curl -s http://localhost:3070/oauth/.well-known/openid-configuration`.

### 5.6 Registros técnicos

La API escribe su registro técnico en JSON, una línea por evento, en la salida estándar del contenedor:

```bash
docker compose logs api --since 30m
docker compose logs api --since 30m | grep '"level":50'      # solo errores
```

Cada petición trae método, ruta, estado, tiempo y su identificador (`X-Request-Id`, que también recibe el llamante y aparece en la cadena de accesos como `request_id`). Mensajes útiles:

| Mensaje | Cuándo aparece |
|---|---|
| `of-api listening` | Arranque, con la URL, el emisor, la fuente de datos y el perfil de intercambio |
| `authorization server rejected a request` | El servidor de autorización rechazó una petición; `detail` dice por qué (por ejemplo `third_party_suspended`, `application_disabled`) |
| `authorization server dependency unavailable` | El servidor de autorización respondió `503 temporarily_unavailable` |
| `unhandled error` | Una petición terminó con estado 5xx; el objeto `err` trae el código (`database_unavailable`, `data_source_unavailable`, `data_source_invalid_response`…) |
| `could not dispatch consent notifications` | El trabajador de avisos no pudo leer la bandeja |

**Datos personales y secretos.** El registro oculta como `[redacted]` las cabeceras `authorization`, `cookie`, `dpop` y las de reenvío (`x-forwarded-for`, `forwarded`, `x-real-ip`), y los tokens, aserciones y verificadores. **La dirección IP del cliente no se guarda**: en su lugar va `req.client`, los 16 primeros caracteres de un HMAC-SHA256 de la dirección con la primera clave de `OIDC_COOKIE_KEYS`. Sirve para saber si muchas peticiones vienen de un mismo cliente; quien tenga la clave puede comprobar si una dirección concreta aparece (con la función `clientDigest` de `of-api/src/logger.ts`), pero sin ella no puede recuperarse la dirección. El resumen cambia cuando rota esa clave. La evidencia del consentimiento, en cambio, conserva la dirección a propósito, como parte de la prueba del consentimiento.

### 5.7 Respaldos

Todo el estado está en la base PostgreSQL. Un respaldo lógico de la pila:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > respaldo-$(date -u +%Y%m%dT%H%M%SZ).dump
```

Guárdelo cifrado y fuera del servidor, según la política de la entidad.

| Qué | Se reconstruye si se pierde |
|---|---|
| Registro de accesos (`access_log`) | **No.** Es la prueba de cada acceso ante el supervisor y el consumidor |
| Consentimientos, su evidencia y sus historiales | **No.** Son la base jurídica de cada acceso |
| Registro de terceros, aplicaciones e historial de estados | **No** (habría que repetir solicitudes y habilitaciones) |
| Solicitudes de portabilidad y bandeja de avisos | **No** |
| Sesiones, autorizaciones (*grants*) y tokens del servidor de autorización (`oidc_payloads`) | No, y su pérdida obliga a los terceros a pedir consentimientos nuevos a sus consumidores |
| Contadores del límite de peticiones | Sí: se pierden sin consecuencia (empieza una ventana nueva) |
| Datos de la fuente simulada | Sí: se regeneran de la semilla |
| Claves `ACCESS_LOG_HMAC_KEY`, las retiradas, `ACCESS_LOG_CHECKPOINT_JWKS` | **No**, y no están en la base: se respaldan en el gestor de secretos. Sin ellas la cadena y las marcas no pueden verificarse |
| Marcas de control | Viven fuera del módulo, en el almacenamiento de la entidad |

**Al restaurar un respaldo:**

1. Restaure con `pg_restore` sobre una base vacía y arranque la pila; `migrate` aplicará las migraciones posteriores al respaldo.
2. Verifique la cadena y verifíquela contra la última marca externa. Si la marca es posterior al respaldo, el resultado será `truncated_before_checkpoint`: es esperable y debe documentarse como consecuencia de la restauración, con la secuencia perdida.
3. Revise lo ocurrido entre el respaldo y la restauración: consentimientos revocados en ese intervalo volverían a aparecer vigentes en la base restaurada. Contraste con los avisos enviados a los terceros y con las marcas, y revoque de nuevo lo que corresponda (2.5) con un motivo que lo explique.

### 5.8 Rotación de claves

Toda rotación es un cambio de configuración seguido de un nuevo despliegue de cada instancia (`docker compose up -d api` en la pila). Rote según la política de la entidad y de inmediato si una clave pudo quedar expuesta (6.9).

**Clave de la cadena de accesos (`ACCESS_LOG_HMAC_KEY`).**

1. Genere una clave nueva (5.3).
2. Añada la actual a `ACCESS_LOG_HMAC_PREVIOUS_KEYS` con su identificador actual: `<id actual>:<clave actual>`, separada por comas de las anteriores.
3. Ponga la nueva en `ACCESS_LOG_HMAC_KEY` y un identificador nunca usado en `ACCESS_LOG_HMAC_KEY_ID` (por ejemplo `k2` o `2026-12`).
4. Despliegue en todas las instancias. Durante un despliegue gradual, las instancias que aún no se actualizaron sellan con la clave anterior y verán como `unknown_key` las entradas nuevas hasta actualizarse; la cadena sigue siendo válida.
5. Verifique la integridad (2.6): debe decir íntegra, y las entradas nuevas llevan el identificador nuevo. Pida una marca de control nueva (2.7).
6. Conserve cada clave retirada mientras existan las entradas que selló, es decir, de forma permanente. Quitarla convierte sus entradas en `unknown_key`.

**Llaves del servidor de autorización (`OIDC_JWKS`).** Firman lo que emite el servidor de autorización y se publican en `/oauth/jwks`. Ponga la llave nueva en primer lugar y conserve la anterior detrás durante al menos la vida de lo que firmó (por defecto, 5 minutos); después retírela. Los tokens de acceso son opacos y no dependen de estas llaves.

**Llaves de los avisos (`NOTIFICATION_JWKS`).** Los terceros las descargan de `/open-finance/notifications/jwks`, que admite caché de 5 minutos.

1. Añada la llave nueva **al final** del conjunto y despliegue: se publica, pero aún no firma.
2. Pasados al menos 5 minutos, muévala al primer lugar y despliegue: empieza a firmar.
3. Pasados otros 5 minutos, retire la anterior. Los reintentos pendientes se firman de nuevo en cada intento, con la llave vigente.

**Llaves de las marcas de control (`ACCESS_LOG_CHECKPOINT_JWKS`).** Ponga la llave nueva en primer lugar y **conserve las anteriores mientras se conserven marcas firmadas con ellas**; quitarlas hace que esas marcas se rechacen con `access_log_checkpoint_invalid`. Entregue al sistema de auditoría las llaves públicas nuevas (`/admin/access-log/checkpoint/jwks`).

**Claves de cookies (`OIDC_COOKIE_KEYS`).** Ponga la clave nueva en primer lugar y conserve la anterior detrás al menos 1 hora (la mayor de `INTERACTION_TTL_SECONDS` y `CONSUMER_SESSION_TTL_SECONDS`), para no cortar las sesiones en curso; después retírela. Efectos de cambiar la primera clave: los contadores del límite de peticiones empiezan una ventana nueva y el resumen `req.client` del registro técnico cambia.

**Token de administración.** Genere un token nuevo y su resumen, ponga el resumen en `ADMIN_TOKEN_SHA256` y despliegue; el token anterior deja de valer en ese momento. Por ejemplo:

```bash
node -e "const c=require('crypto');const t=c.randomBytes(32).toString('base64url');process.stderr.write('Admin token: '+t+'\n');console.log('ADMIN_TOKEN_SHA256='+c.createHash('sha256').update(t).digest('hex'))"
```

**Llaves de los terceros.** Las rota cada tercero por autogestión (3.10).

**Cambio de la URL pública.** El emisor de los avisos y de las marcas de control es `PUBLIC_BASE_URL`. Cambiarla invalida la verificación de las marcas emitidas antes (el módulo las rechaza con `access_log_checkpoint_invalid`) y obliga a los terceros a actualizar el emisor esperado. Si debe cambiarse, pida una marca justo antes y otra justo después, y documente el cambio.

### 5.9 Conexión de una fuente de datos real

El módulo lee clientes y productos solo por la interfaz `CustomerDataSource`. Conectar la fuente de la entidad consiste en una implementación de esa interfaz, un valor nuevo de `CUSTOMER_DATA_SOURCE` validado en la configuración y un caso nuevo en `createCustomerDataSource`. El procedimiento, el modelo de datos, las reglas que debe cumplir la implementación (identidad estable, errores con `DataSourceUnavailableError`, tiempos máximos, minimización, seguridad del canal) y los puntos a acordar están en `docs/CONTRATO-INTERFAZ-DE-DATOS.md`.

Lo que cambia en la operación al conectarla:

* Todo lo que devuelva la implementación se valida en la frontera; lo que no cumpla el contrato se rechaza con `502 data_source_invalid_response` y el registro técnico nombra la operación, el campo y la regla, nunca el valor (6.2).
* La identificación simulada del consumidor deja de funcionar: hasta que la entidad aporte la autenticación de su canal, las pantallas del consumidor responden `consumer_authentication_not_configured`.
* El catálogo del entorno de pruebas responde `sandbox_not_available`.
* La latencia de la fuente se suma a cada consulta: el informe recomienda repetir E1, E6.3 y E7 contra ella (Informe de seguridad y estrés, sección 8).

### 5.10 Límites de peticiones

| Ruta | Límite por defecto | Variables |
|---|---|---|
| Solicitud de habilitación (`POST /registry/third-parties`) | 5 por hora por dirección | `RATE_LIMIT_REGISTRATION_MAX`, `RATE_LIMIT_REGISTRATION_WINDOW_SECONDS` |
| Identificación del consumidor (pantalla de consentimiento y «Mis autorizaciones», cupo compartido) | 10 cada 5 minutos por dirección | `RATE_LIMIT_CONSUMER_LOGIN_MAX`, `RATE_LIMIT_CONSUMER_LOGIN_WINDOW_SECONDS` |

* Los contadores viven en PostgreSQL y los comparten todas las instancias; guardan un HMAC de la dirección, no la dirección.
* Al superar el límite: `429 rate_limited` con `Retry-After` (una página en español en las pantallas del consumidor).
* Medido: con los valores por defecto pasan exactamente 5 de 50 solicitudes simultáneas y 10 de 100 ingresos, y los 3 000 intentos siguientes reciben 429 (Informe de seguridad y estrés, sección 6, E5).
* Detrás de un proxy, `TRUST_PROXY=true` es indispensable: sin él, todos los clientes compartirían la dirección del proxy y el límite se alcanzaría para todos a la vez.
* El límite por dirección no detiene un ataque distribuido: la protección volumétrica corresponde a la pasarela o el WAF de la entidad.

### 5.11 Destinos permitidos para los avisos

Las URI de notificaciones se comprueban al registrar la aplicación, en cada cambio por autogestión y otra vez en cada entrega:

* deben ser `https`, sin credenciales ni fragmento;
* no pueden nombrar direcciones privadas, de loopback, link-local, reservadas o multicast (IPv4, IPv6 e IPv4 mapeadas), ni `localhost`, nombres de una sola etiqueta o terminados en `.internal` o `.local`;
* al entregar, el módulo resuelve el nombre, comprueba cada dirección resultante y se conecta solo a la dirección comprobada (protege contra cambios de DNS);
* con `NOTIFICATION_ALLOWED_HOSTS` la entidad restringe además los dominios admitidos, por ejemplo `hooks.tercero.example,*.otro-tercero.example`. Añadir un dominio exige un nuevo despliegue;
* fuera de producción, `NOTIFICATION_ALLOW_PRIVATE_TARGETS` (activa por defecto allí) permite receptores locales para pruebas, y `http` solo hacia ellos. En producción no puede activarse.

Un destino rechazado al entregar hace fallar el aviso de inmediato, sin reintentos, con el motivo correspondiente (2.9).

### 5.12 Escalado y su techo medido

Cifras de una sola instancia de la API en un portátil, con la pila completa en la misma máquina (Informe de seguridad y estrés, secciones 6 y 8). Sirven como línea base y para comparar, no como capacidad de producción.

| Medida | Resultado |
|---|---|
| Lectura de datos (E1) | Hasta 565 consultas por segundo; con 50 simultáneas, p95 de 105 ms; 37 648 consultas sin error, cada una en la cadena |
| Emisión de tokens (E2) | `client_credentials`: 440 por segundo, p95 de 26 ms con 10 simultáneos; flujo completo de consentimiento con 5 simultáneos: p95 de 102 ms |
| Escritura de la cadena (E4) | 494 entradas por segundo sostenidas; la verificación de 241 618 entradas tarda 2,25 s, unos 10 s por millón |
| Revocación bajo carga (E7) | Ninguna respuesta con datos a una petición posterior a la confirmación; la primera negativa al tercero llega a los 20 ms (mediana) |

**Varias instancias.** El módulo admite varias instancias de la API detrás de un balanceador, sobre la misma base: la bandeja de avisos se reparte sin entregas dobles, los contadores del límite se comparten y el estado del servidor de autorización está en la base.

**El techo.** Una instancia sostiene unas 500 a 560 escrituras por segundo, limitada a la vez por un núcleo de CPU de Node y por la escritura en serie de la cadena. Más instancias reparten la CPU, pero la cadena sigue siendo una sola cola en PostgreSQL: el techo del conjunto lo pone la duración de cada escritura bajo su bloqueo. Superarlo exige un rediseño (por ejemplo, varias cadenas por partición con un ancla común), no un ajuste. El informe recomienda medir de nuevo en el entorno real cuando el volumen previsto supere, con margen, unas 400 consultas por segundo sostenidas.

---

## 6. Procedimientos ante incidentes

Cada procedimiento indica cómo reconocer el incidente, qué comandos ejecutar y cómo leer el resultado. En los comandos, `API` es la URL pública de la API y `ADMIN_TOKEN` se carga como en 2.7. Use `X-Admin-Actor` con su identificador para que sus acciones queden atribuidas.

### 6.1 Base de datos caída (503)

**Cómo se reconoce.** Las peticiones responden `503 database_unavailable` con `Retry-After: 5`; el servidor de autorización, `503 temporarily_unavailable`; las pantallas del consumidor, «El servicio no está disponible en este momento». Ninguna petición queda colgada más de 5 segundos (tiempo máximo de conexión).

1. Confirme el diagnóstico:

   ```bash
   curl -s "$API/health"
   ```

   `"database":"unavailable"` confirma que la base no responde.

2. Revise el contenedor y su registro:

   ```bash
   docker compose ps postgres
   docker compose logs postgres --since 15m
   ```

3. Resuelva la causa (base detenida, disco lleno, conexiones agotadas) y, si estaba detenida, arránquela: `docker compose start postgres`.
4. **No reinicie la API**: se recupera sola en cuanto la base vuelve a aceptar conexiones (Informe de seguridad y estrés, sección 6, E6.2).
5. Compruebe `curl -s "$API/health"` (200) y verifique la integridad de la cadena (2.6).
6. Revise en **Notificaciones** que los avisos pendientes avanzan. Un token de renovación o un código rechazados con `503` siguen valiendo: los terceros pueden reintentar.

Si la base cayó a mitad de un canje de código o de una renovación, el reintento del tercero puede tratarse como reutilización y revocar ese consentimiento (Informe de seguridad y estrés, sección 8). Busque en el registro de accesos entradas `consent.revoked` con motivo `authorization_code_replay` o `refresh_token_replay` en el minuto de la caída; si coinciden con ella, informe al tercero de que su consumidor debe volver a autorizar.

### 6.2 Fuente de datos caída o con respuestas inválidas

**Fuente caída.** Las consultas de datos responden `503 data_source_unavailable` con `Retry-After`; las renovaciones de token, `503 temporarily_unavailable`; `/health`, `"customer_data_source":"unavailable"`.

1. `curl -s "$API/health"` para confirmarlo.
2. Revise la implementación de la fuente y los sistemas de la entidad de los que depende. El módulo no reintenta por su cuenta: cada consulta del tercero es un intento nuevo.
3. Al volver, `/health` responde 200. Los accesos rechazados quedan en la cadena como `data.access` rechazado con motivo `data_source_unavailable`.

**Respuestas inválidas (`502 data_source_invalid_response`).** La fuente responde, pero fuera del contrato; el módulo no entrega nada.

1. Localice la operación, el campo y la regla:

   ```bash
   docker compose logs api --since 1h | grep data_source_invalid_response
   ```

   Cada línea trae `err.operation` (por ejemplo `listDepositAccounts`) y `err.issues`, una lista de `path` (el campo) y `code` (la regla incumplida; `not_the_requested_customer` si devolvió registros de otro cliente). Nunca trae el valor recibido.

2. En la consola, **Registro de accesos** con evento `data.access`, la columna «Recurso o motivo» muestra los rechazos con ese motivo y la ruta afectada.
3. Corrija la implementación de la fuente según `docs/CONTRATO-INTERFAZ-DE-DATOS.md` (sección 4.7). Un `invalid_format` en un `amount` o en `annualEffectiveRate` indica, por lo general, más de dos decimales, coma decimal, ceros a la izquierda o un signo negativo fuera de los saldos de cuentas y depósitos. Si el formato de la entidad difiere del contrato por decisión acordada, el ajuste se hace en el modelo y su validación, por control de cambios.
4. No hay nada que reprocesar: el tercero repite su consulta cuando la fuente responde bien.

Si la causa es `not_the_requested_customer`, trátelo además como incidente de seguridad de la fuente: devolvió datos de un cliente distinto del consultado.

### 6.3 Cadena de accesos no íntegra

**Cómo se reconoce.** La verificación (2.6) no dice «íntegra», o la marca de control responde `409 access_log_checkpoint_unavailable`.

1. Obtenga el detalle:

   ```bash
   curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$API/admin/access-log/verify"
   ```

   La respuesta trae `broken_at` (la secuencia), `problem`, `checked` (entradas válidas antes del punto), `expected` y `key_id`.

2. Si `problem` es **`unknown_key`**: la entrada `broken_at` se selló con la clave `key_id`, que no está configurada.
   * Si esa clave existió (una rotación en la que se retiró de `ACCESS_LOG_HMAC_PREVIOUS_KEYS`, o una instancia con configuración distinta), vuelva a añadirla como `<key_id>:<clave>` desde el gestor de secretos, despliegue y verifique de nuevo.
   * Si ese identificador nunca existió, la entrada fue alterada: siga el paso 3.
3. Si `problem` es **`sequence_gap`**, **`previous_hash_mismatch`** o **`hash_mismatch`**, trátelo como **incidente de seguridad**:
   1. No modifique la base. Haga de inmediato un respaldo (5.7) para conservar la evidencia.
   2. Verifique contra la última marca de control externa (2.7) para acotar si la alteración es anterior o posterior a ella.
   3. Consulte las entradas alrededor de la secuencia afectada: `curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$API/admin/access-log?after=<broken_at menos 10>&limit=20"`.
   4. Revise quién tuvo acceso de escritura a la base y a `ACCESS_LOG_HMAC_KEY`. Alterar una entrada exige saltarse los disparadores de solo anexado, lo que requiere privilegios de administrador de la base.
   5. Escale al área de seguridad de la entidad. Si la clave HMAC pudo quedar expuesta, rótela (5.8 y 6.9).

La cadena no se repara: la ruptura queda como evidencia. Mientras la verificación la encuentre, el módulo no emite marcas de control nuevas y la verificación informa solo la primera ruptura. Cómo continuar (por ejemplo, restaurar un respaldo verificado y documentar el intervalo afectado) lo decide la entidad con su área de seguridad.

### 6.4 Marca de control que no coincide

**Cómo se reconoce.** La verificación contra una marca guardada (2.7) no responde `"intact": true`, o rechaza la marca.

| Resultado | Lectura | Qué hacer |
|---|---|---|
| `truncated_before_checkpoint` | Faltan entradas del final, desde la secuencia de la marca | Si hubo una restauración de respaldo, documéntela (5.7). Si no, es un borrado: incidente de seguridad, con los pasos 3.1 a 3.5 de 6.3 |
| `checkpoint_hash_mismatch` | La entrada en la secuencia de la marca no es la que se fijó: el final se reescribió con la clave HMAC | Incidente de seguridad: la clave HMAC y el acceso de escritura a la base estuvieron en las mismas manos. Rote la clave (6.9) y siga 6.3 |
| `400 access_log_checkpoint_invalid` | La marca no la firmó una llave configurada, la emitió otra instalación o el archivo se alteró | Compruebe que la llave del `kid` sigue en `ACCESS_LOG_CHECKPOINT_JWKS` y que `PUBLIC_BASE_URL` no cambió (5.8). Verifique la firma con las llaves públicas guardadas. Si la firma es válida con una llave retirada, vuelva a configurarla; si no lo es, el archivo de la marca se alteró |

Verifique siempre contra varias marcas (la más reciente y alguna anterior) para acotar el momento.

### 6.5 Sospecha de robo de token o de reutilización

**Cómo se reconoce.** Entradas `consent.revoked` con motivo `authorization_code_replay` o `refresh_token_replay` (actor `system:authorization_server`). El módulo ya reaccionó: anuló la autorización y todos sus tokens, revocó el consentimiento y avisó al tercero.

1. Localice los casos:

   ```bash
   curl -s -H "Authorization: Bearer $ADMIN_TOKEN" "$API/admin/access-log?event_type=consent.revoked&limit=200"
   ```

   Busque en `reason` los dos motivos y anote `consent_id`, `third_party_id` y `occurred_at`.

2. Revise el historial del consentimiento en la consola (2.4) y las entradas `token.issued` y `token.denied` de ese consentimiento (filtro **Consentimiento**).
3. En el registro técnico, alrededor de esa hora, busque `authorization server rejected a request` con `invalid_grant`, y compare el resumen `req.client` de las peticiones: si la reutilización vino de un cliente distinto del habitual del tercero, es indicio de robo.
4. Descarte la causa benigna: una caída de la base en ese instante (6.1).
5. Informe al tercero con el `consent_id`. Si hay varios casos del mismo tercero o indicios de que sus llaves o sus tokens se filtraron, siga 6.6.

Un token de acceso robado sin la llave DPoP del tercero no sirve: el módulo lo rechaza con `invalid_token` o `invalid_dpop_proof`.

### 6.6 Tercero comprometido

**Cuándo.** El tercero informa que perdió el control de sus llaves privadas o de sus tokens, o los indicios de 6.5 lo señalan.

1. **Suspenda al tercero** (2.3) con un motivo que lo explique. Efecto inmediato: deja de obtener tokens, se borran sus tokens de acceso y códigos, sus consentimientos vigentes pasan a suspendidos y se le avisa. Sus tokens de renovación se conservan para una reactivación.
2. Revise en el registro de accesos sus accesos recientes (filtro **Tercero**) para delimitar qué datos se consultaron y desde cuándo.
3. Decida con el tercero:
   * **Si recupera el control:** acuerde el momento, rehabilítelo (2.3) y que rote de inmediato sus llaves por autogestión (3.10). La llave anterior deja de servir desde la aserción siguiente. Mientras no la rote, la llave comprometida vuelve a servir: hágalo en una ventana corta y acordada. Sus consentimientos vigentes se reactivan.
   * **Si no lo recupera o la entidad lo decide:** **revóquelo** (2.3). Es definitivo: se revocan sus consentimientos y se borran todos sus tokens y autorizaciones, y el mismo NIT no puede registrarse de nuevo.
4. Si la entidad debe informar a los consumidores afectados, la lista sale de **Consentimientos** filtrando por ese tercero (identificador del consumidor, propósito y datos).

La consola no permite deshabilitar una sola aplicación ni reemplazar sus llaves desde la administración: el control disponible es el estado del tercero.

### 6.7 Avisos que no se entregan

**Cómo se reconoce.** En **Notificaciones**, filas Pendientes con muchos intentos o Fallidas; en la cadena, `notification.failed`.

1. Filtre por **Entrega: Fallida** y lea el último error (tabla de 2.9).
2. Según el error:
   * `http_5xx`, `timeout`, `network_error`: el receptor del tercero falla o no responde. Avíselo; la entrega se reintenta sola hasta `NOTIFICATION_MAX_ATTEMPTS`.
   * `http_4xx`: el receptor rechaza el aviso (por ejemplo, no acepta `application/secevent+jwt` o no verifica la firma). Remita al tercero a 3.9.
   * `notification_*_not_allowed` o `notification_uri_invalid`: la dirección no está permitida (5.11). El tercero debe registrar una dirección pública `https` (o la entidad añadir su dominio a `NOTIFICATION_ALLOWED_HOSTS`).
   * `notification_uri_missing`: el tercero retiró su dirección.
3. Cuando el tercero confirme la corrección, **reencole** los fallidos (2.9).
4. Si **ningún** aviso avanza (todos Pendientes y sin intentos nuevos), revise el trabajador: `docker compose logs api --since 30m | grep "could not dispatch consent notifications"` y la salud de la base.

Medido: con el receptor caído, con error o lento, los avisos se entregan sin pérdidas ni duplicados de registro en cuanto el receptor se recupera (Informe de seguridad y estrés, sección 6, E6.1).

### 6.8 Límite de peticiones alcanzado

**Cómo se reconoce.** Respuestas `429 rate_limited` en la solicitud de habilitación o en la identificación del consumidor; las pantallas muestran «Demasiados intentos».

1. Cuantifique en el registro técnico:

   ```bash
   docker compose logs api --since 1h | grep '"statusCode":429' | grep -o '"client":"[^"]*"' | sort | uniq -c | sort -rn | head
   ```

   Muchos 429 de un mismo `client`: un cliente abusivo o un tercero mal configurado. 429 repartidos entre muchos usuarios legítimos: el límite puede ser bajo, o todos comparten una dirección.

2. Si todos los clientes aparecen con el mismo `client`, el módulo está viendo la dirección del proxy: compruebe `TRUST_PROXY=true` detrás del proxy (5.10).
3. Si es abuso desde muchas direcciones, pida protección en la pasarela o el WAF de la entidad.
4. Si el límite es bajo para el uso real, ajuste `RATE_LIMIT_*` y despliegue. El `Retry-After` indica cuándo se libera cada cliente; no hace falta borrar contadores.

### 6.9 Clave comprometida

Actúe según la clave. En todos los casos: rote de inmediato (5.8), revise quién tuvo acceso al gestor de secretos o al `.env`, y documente el incidente.

| Clave | Riesgo | Además de rotar |
|---|---|---|
| Token de administración | Cualquiera con el token puede habilitar, suspender, revocar y consultar la administración | Revise en la cadena los eventos `third_party.*`, `consent.revoked` con actor `admin:*` y `notification.requeued` desde la fecha probable de exposición |
| `ACCESS_LOG_HMAC_KEY` | Con acceso de escritura a la base, permite reescribir el final de la cadena sin romperla | Verifique contra todas las marcas externas posteriores a la exposición (2.7). Mantenga la clave comprometida en las retiradas: sigue siendo necesaria para verificar lo que selló antes |
| `ACCESS_LOG_CHECKPOINT_JWKS` | Permite falsificar marcas de control | Rote, informe al sistema de auditoría de las llaves nuevas y desconfíe de las marcas firmadas con la llave comprometida después de la exposición; verifique la cadena contra marcas anteriores a ella |
| `NOTIFICATION_JWKS` | Permite enviar avisos falsos a los terceros | Rótela retirando la comprometida **sin esperar** (los terceros dejarán de aceptarla al refrescar las llaves) y avise a los terceros para que descarten avisos con su `kid` |
| `OIDC_JWKS` | Permite firmar como el servidor de autorización | Rote retirando la comprometida de inmediato |
| `OIDC_COOKIE_KEYS` | Permite falsificar sesiones del panel del consumidor y formularios | Rote retirando la comprometida de inmediato; las sesiones abiertas se cierran |
| Credenciales de PostgreSQL | Acceso a todos los datos del módulo | Cambie la contraseña en `.env` y en la base, despliegue, y trate la cadena como posiblemente alterada (6.3) |
| Llave de un tercero | Suplantación de ese tercero | 6.6 |

---

## 7. Paso a producción

La pila de este repositorio es una demostración local: corre la API con `NODE_ENV=development`, sobre http y con los secretos en `.env`. Un despliegue de producción contempla lo siguiente.

| Aspecto | Configuración de producción |
|---|---|
| **TLS delante de la API** | Un balanceador, pasarela o proxy de la entidad termina TLS; `PUBLIC_BASE_URL` es la URL `https` pública (la API se niega a arrancar en producción con otra). Esa URL debe coincidir exactamente con la que usan los terceros, porque las pruebas DPoP se comprueban contra ella |
| **`NODE_ENV=production`** | Exige que `PUBLIC_BASE_URL` sea `https` (con ella, las cookies del módulo se marcan como seguras) y prohíbe destinos privados para los avisos. En la pila, `docker-compose.yml` fija `development`: producción usa su propia definición de despliegue o un archivo de sobrescritura |
| **`TRUST_PROXY=true`** | Detrás del proxy, para que el módulo vea la dirección real del cliente (límite de peticiones, evidencia del consentimiento y resumen del registro técnico). Solo si el proxy fija `X-Forwarded-*` y la API no es alcanzable sin pasar por él |
| **Gestor de secretos** | Llaves de firma, claves HMAC, llaves de avisos y marcas, claves de cookies, resumen del token de administración y credenciales de la base, inyectados como variables de entorno desde el gestor del entorno, con acceso mínimo y rotación según 5.8 |
| **Autenticación real del consumidor** | Una implementación de `ConsumerAuthenticator` (`of-api/src/consumer/authenticator.ts`) que valide la identidad emitida por el canal de la entidad; las pantallas no cambian |
| **Fuente de datos real** | Implementación de `CustomerDataSource` según `docs/CONTRATO-INTERFAZ-DE-DATOS.md`, con tiempos máximos acordados; repetir E1, E6.3 y E7 contra ella |
| **Autenticación de los funcionarios** | El token de servicio puede sustituirse por el proveedor de identidad corporativo, o protegerse `/admin` con una pasarela, sin cambiar las rutas |
| **Guardado periódico de marcas** | Desde el primer día, una marca cada hora y al cierre del día en un almacenamiento que los operadores del módulo no puedan modificar (2.7) |
| **Respaldos** | Respaldo periódico de la base y de las claves en el gestor de secretos (5.7), con pruebas de restauración |
| **Protección volumétrica** | Pasarela o WAF delante de las rutas públicas (5.10) |
| **Destinos de avisos** | `NOTIFICATION_ALLOWED_HOSTS` con los dominios de los terceros habilitados, si la entidad decide restringirlos |
| **Registros** | Retención y acceso a los registros técnicos según la política de la entidad (5.6) |
| **Auditoría externa recomendada** | Una revisión de seguridad independiente, de código y con pruebas de intrusión sobre el entorno real, antes de exponer el módulo a terceros reales. El módulo usa la configuración FAPI 2.0 de una librería certificada, pero no tiene una certificación de conformidad propia (Informe de seguridad y estrés, sección 8) |

---

## 8. Anexos

### 8.1 Catálogo de errores

Errores de la API (`/open-finance`, `/registry`, `/admin`, `/sandbox`, `/health` y las pantallas del consumidor). La fuente es `of-api/src/error-codes.ts`; `openapi.yaml` publica el mismo catálogo y una prueba automática falla si difieren. En las pantallas del consumidor el mismo código llega dentro de una página HTML en español con el mismo estado.

| Código | HTTP | Significado | Qué hacer |
|---|---|---|---|
| `validation_failed` | 400 | Parámetros o cuerpo inválidos; `details` lista cada problema con su campo | Corregir los campos indicados |
| `invalid_json` | 400 | El cuerpo no es JSON válido | Enviar JSON válido con `content-type: application/json` |
| `invalid_client_metadata` | 400 | El servidor de autorización rechaza los datos de la aplicación (por ejemplo, las llaves) | Revisar el JWKS o la `jwks_uri` y los tipos de concesión |
| `invalid_redirect_uri` | 400 | El servidor de autorización rechaza una URI de redirección | Usar URI `https` absolutas |
| `reason_required` | 400 | El cambio de estado exige un motivo (suspender o revocar) | Escribir el motivo, entre 3 y 500 caracteres |
| `admin_actor_invalid` | 400 | La cabecera `X-Admin-Actor` está mal formada | Hasta 64 letras sin tildes, dígitos, `.`, `_`, `@` o `-` |
| `consent_request_expired` | 400 | La vigencia pedida ya terminó al decidir | El tercero debe iniciar una solicitud nueva |
| `interaction_not_found` | 400 | La sesión de autorización no existe o venció | El consumidor vuelve a empezar desde la aplicación del tercero |
| `interaction_mismatch` | 400 | La sesión de autorización no corresponde a la página | Volver a empezar |
| `interaction_step_invalid` | 400 | La sesión de autorización no está en ese paso | Volver a empezar |
| `access_log_checkpoint_invalid` | 400 | La marca de control está mal formada, no la firmó una llave configurada o la emitió otro módulo | Procedimiento 6.4 |
| `authorization_details_invalid` | 400 | La solicitud no trae exactamente un detalle `customer_data_access` | El tercero corrige su solicitud (3.5) |
| `admin_token_missing` | 401 | Falta el token de administración | Enviar `Authorization: Bearer <token>` |
| `admin_token_invalid` | 401 | El token de administración no es válido | Usar el token vigente (pudo rotarse) |
| `consumer_session_required` | 401 | La sesión del consumidor falta o venció | Identificarse de nuevo |
| `invalid_token` | 401 | Token DPoP ausente, inactivo, ligado a otra llave, de otra API, o tercero no habilitado | Renovar el token; comprobar el estado del tercero |
| `invalid_dpop_proof` | 401 | Prueba DPoP ausente, inválida, vieja, repetida o que no corresponde a la petición | Firmar una prueba nueva con `htm`, `htu`, `ath`, `jti` e `iat` correctos |
| `insufficient_scope` | 403 | El token no tiene el alcance de la operación | Pedir el alcance correcto (3.11) |
| `consent_not_active` | 403 | Ningún consentimiento vigente cubre el token; `details.reason` dice por qué | No reintentar; pedir un consentimiento nuevo si procede |
| `data_category_not_consented` | 403 | El consentimiento no cubre una categoría que la operación necesita | Pedir solo lo consentido o un consentimiento nuevo |
| `purpose_not_consented` | 403 | El consentimiento es para un propósito que la operación no sirve | Pedir un consentimiento con el propósito adecuado |
| `csrf_token_invalid` | 403 | Un formulario del consumidor no trae un código antifalsificación válido | Recargar la página |
| `route_not_found` | 404 | No existe la ruta con ese método | Revisar la ruta en la especificación |
| `third_party_not_found` | 404 | El tercero no existe | Revisar el identificador |
| `application_not_found` | 404 | La aplicación no está registrada | Revisar el `client_id` |
| `consent_not_found` | 404 | El consentimiento no existe o no es del llamante | Revisar el identificador |
| `customer_not_found` | 404 | La fuente de datos no conoce al consumidor del consentimiento | Revisar la fuente de datos con la entidad |
| `consumer_loan_not_found` | 404 | El consumidor no tiene un crédito de consumo con ese identificador | Usar un identificador de la lista de créditos |
| `portability_request_not_found` | 404 | La solicitud de portabilidad no existe o no es del llamante | Revisar el identificador |
| `notification_not_found` | 404 | El aviso no existe | Revisar el identificador |
| `sandbox_not_available` | 404 | El catálogo de pruebas solo existe con la fuente simulada | Ninguna: es el comportamiento esperado con una fuente real |
| `third_party_already_registered` | 409 | Ya hay un tercero con ese NIT | Contactar a la entidad |
| `third_party_not_enabled` | 409 | El tercero no está habilitado | Esperar la habilitación o consultar a la entidad |
| `third_party_revoked` | 409 | El tercero está revocado | Ninguna: la revocación es definitiva |
| `invalid_status_transition` | 409 | El ciclo de vida no permite ese cambio; `details` lista los permitidos | Recargar y revisar el estado actual |
| `status_change_conflict` | 409 | El estado cambió a la vez por otra vía | Reintentar tras recargar |
| `authorization_already_decided` | 409 | La solicitud de autorización ya se decidió | Ninguna: la decisión quedó registrada |
| `consumer_loan_not_eligible` | 409 | El crédito no puede estudiarse para portabilidad (por ejemplo, está pagado) | Ninguna para ese crédito |
| `access_log_checkpoint_unavailable` | 409 | La cadena está vacía o no está íntegra, así que no se emite marca; `details` dice dónde se rompe | Procedimiento 6.3 |
| `payload_too_large` | 413 | El cuerpo es demasiado grande | Reducir el cuerpo |
| `unsupported_encoding` | 415 | Codificación o juego de caracteres no admitidos | Enviar UTF-8 sin compresión |
| `rate_limited` | 429 | Demasiadas peticiones de este cliente en una ruta pública; `Retry-After` dice cuándo reintentar | Esperar; procedimiento 6.8 si es generalizado |
| `internal_error` | 500 | Error inesperado del servidor | Avisar al equipo técnico con el `X-Request-Id` |
| `consumer_authentication_not_configured` | 501 | La identificación del consumidor no está disponible para la fuente configurada | Implementar la autenticación del canal (sección 7) |
| `data_source_invalid_response` | 502 | La fuente respondió fuera del contrato; no se entregó nada | Procedimiento 6.2 |
| `data_source_unavailable` | 503 | La fuente de datos no puede responder; `Retry-After` dice cuándo reintentar | Reintentar; procedimiento 6.2 |
| `database_unavailable` | 503 | La base de datos del módulo no responde; `Retry-After` dice cuándo reintentar | Reintentar; procedimiento 6.1 |

### 8.2 Errores del servidor de autorización

Las rutas `/oauth/*` responden con los códigos estándar de OAuth 2.0 (`{"error": "...", "error_description": "..."}`), no con el catálogo anterior. Los más frecuentes:

| Código | Cuándo | Qué hacer |
|---|---|---|
| `invalid_client` | Autenticación del cliente fallida o tercero no habilitado (el motivo concreto queda en el registro técnico del módulo) | 3.11 |
| `invalid_request` | Parámetro ausente o inválido (por ejemplo, sin PAR, sin PKCE o revocar un token ajeno) | Corregir la petición |
| `invalid_grant` | Código o token de renovación vencido, usado o revocado | No reintentar con el mismo valor (3.8) |
| `invalid_authorization_details` | Detalle RAR inválido | 3.5 |
| `invalid_dpop_proof` | Prueba DPoP inválida en PAR o tokens | Firmar una prueba nueva |
| `invalid_target` | `resource` distinto de la API del módulo | Omitirlo o usar `API/open-finance` |
| `access_denied` | El consumidor no autorizó (en la redirección) | Ninguna |
| `temporarily_unavailable` (503) | La base de datos o la fuente no responden; `error_description` dice cuál | Reintentar la misma petición después de `Retry-After` |

### 8.3 Estados del consentimiento

```mermaid
stateDiagram-v2
    [*] --> Solicitada
    Solicitada --> Vigente: el consumidor autoriza
    Solicitada --> Rechazada: el consumidor no autoriza
    Vigente --> Revocada: consumidor, tercero, funcionario o reutilización
    Vigente --> Vencida: termina la vigencia
    Vigente --> Suspendida: se suspende el tercero
    Suspendida --> Vigente: se rehabilita el tercero
    Suspendida --> Revocada
    Suspendida --> Vencida
```

| Estado (API) | En pantalla | Significado | Final |
|---|---|---|---|
| `requested` | Solicitada | El tercero pidió el consentimiento; siempre va seguido, en el mismo instante, de la decisión del consumidor | No |
| `active` | Vigente | Autoriza el acceso a las categorías consentidas | No |
| `rejected` | Rechazada | El consumidor no autorizó | Sí |
| `revoked` | Revocada | Revocado por el consumidor, el tercero, un funcionario, la revocación del tercero o una reutilización | Sí |
| `expired` | Vencida | Terminó su vigencia | Sí |
| `suspended` | Suspendida | Su tercero está suspendido; vuelve a vigente si el tercero se rehabilita dentro de la vigencia | No |

### 8.4 Estados del tercero

| Estado | En pantalla | Puede pasar a | Obtiene tokens |
|---|---|---|---|
| `pending` | Pendiente | Habilitado, Revocado | No |
| `enabled` | Habilitado | Suspendido, Revocado | Sí |
| `suspended` | Suspendido | Habilitado, Revocado | No |
| `revoked` | Revocado | Ninguno | No |

### 8.5 Eventos de la cadena de accesos

| Evento | Qué registra |
|---|---|
| `third_party.registered` | Solicitud de habilitación de un tercero |
| `third_party.enabled` | Habilitación |
| `third_party.suspended` | Suspensión, con motivo y funcionario |
| `third_party.reenabled` | Rehabilitación tras una suspensión |
| `third_party.revoked` | Revocación del tercero |
| `application.registered` | Registro de una aplicación |
| `application.updated` | Cambio de la aplicación por autogestión, con los campos que cambiaron |
| `consent.requested` | Solicitud de consentimiento del tercero |
| `consent.granted` | El consumidor autorizó |
| `consent.rejected` | El consumidor no autorizó |
| `consent.revoked` | Revocación, con actor y motivo |
| `consent.expired` | Vencimiento |
| `consent.suspended` | Suspensión por la del tercero |
| `consent.reactivated` | Reactivación por la rehabilitación del tercero |
| `consent.read` | El tercero consultó un consentimiento |
| `token.issued` | Emisión de un token |
| `token.denied` | Token negado porque el consentimiento no está vigente |
| `data.access` | Acceso a datos, permitido (ruta, categorías, propósito) o rechazado (motivo) |
| `portability.read` | Solicitud o consulta de portabilidad |
| `notification.delivered` | Aviso entregado |
| `notification.failed` | Aviso fallido tras sus intentos |
| `notification.requeued` | Aviso reencolado por un funcionario |

Cada entrada lleva además resultado (`allowed` o `denied`), tercero, aplicación, consentimiento, identificador del consumidor (nunca sus datos), identificador de petición, la secuencia, el sello de la anterior, el identificador de la clave que la selló y su propio sello.

### 8.6 Motivos que aparecen en historiales y avisos

| Motivo | Dónde | Significado |
|---|---|---|
| `authorized_by_consumer` | Consentimiento | El consumidor autorizó |
| `rejected_by_consumer` | Consentimiento | El consumidor no autorizó |
| `revoked_by_consumer` | Consentimiento y aviso | Lo revocó el consumidor |
| Texto escrito por el funcionario | Consentimiento y cadena | Lo revocó un funcionario: el motivo que escribió queda tal cual en el historial y en la cadena de accesos, y no sale de la entidad |
| `revoked_by_entity` | Aviso | Lo revocó un funcionario de la entidad; es lo único que el tercero recibe de esa revocación |
| `terminated_by_third_party` | Consentimiento | Lo terminó el tercero (`DELETE`) |
| `refresh_token_revoked_by_third_party`, `access_token_revoked_by_third_party` | Consentimiento | El tercero revocó su token |
| `authorization_code_replay` | Consentimiento y aviso | Un código se presentó dos veces |
| `refresh_token_replay` | Consentimiento y aviso | Se presentó un token de renovación ya rotado |
| `validity_ended` | Consentimiento y aviso | Terminó la vigencia |
| `third_party_suspended`, `third_party_reenabled`, `third_party_revoked` | Consentimiento y aviso | Arrastre por el cambio de estado del tercero |
| `consent_revoked`, `consent_expired`, `consent_suspended`, `consent_mismatch` | `details.reason` de `consent_not_active` y accesos rechazados | Por qué el token ya no tiene un consentimiento vigente |
| `requeued_by_admin` | Cadena (`notification.requeued`) | Un funcionario reencoló un aviso |
