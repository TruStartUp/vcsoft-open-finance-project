# Informe técnico de pruebas de seguridad y estrés

Módulo de finanzas abiertas. Corrida del 30 de noviembre de 2026 sobre el código base `b231cb5` con los cambios de este bloque. Actualizado el mismo día con el bloque 5f (código base `70382d1`), que resuelve tres observaciones de la sección 8 y corrige un defecto que apareció al hacerlo (sección 7.1), y con la **corrida final sobre el código definitivo (`402c047`)**: recorrido, navegador y los escenarios E1, E6 y E7, repetidos después de corregir el defecto H6 que encontró la primera repetición de E6 (sección 7.1).

## 1. Resumen y alcance

Este informe reúne la verificación de seguridad del módulo y las primeras pruebas de estrés sobre la pila desplegada con Docker. Cubre:

* el modelo de amenazas del módulo y, para cada amenaza, el control que la mitiga, la prueba o el registro que lo demuestra y su estado;
* las 49 mutaciones en 13 corridas (sabotajes deliberados del código) que comprueban que las pruebas vigilan esos controles;
* siete escenarios de estrés (E1 a E7) con criterios de aceptación fijados antes de medir, cifras reales y su cumplimiento;
* los defectos que las pruebas descubrieron en este bloque y cómo se corrigieron;
* los riesgos que quedan y lo que conviene hacer antes de producción.

**Resultado en una línea.** Los siete escenarios cumplen sus criterios; E1, E6 y E7 se repitieron sobre el código definitivo y también cumplen. Las pruebas de estrés descubrieron tres defectos reales (una carrera entre la lectura de datos y la revocación, una espera sin límite cuando la base de datos no responde y una entrega de avisos en serie que podía superar la reserva de cada aviso) y la ampliación aprobada añadió la validación de lo que entrega la fuente de datos. Después, el bloque 5f encontró un quinto defecto (H5) y la repetición final de E6, un sexto (H6: una respuesta `500` en el instante en que la base corta las conexiones). Todos están corregidos, con su prueba en la suite y su mutación en rojo. La suite de la API pasa de 293 a 336 pruebas, todas en verde; con el bloque 5f, a 345, y en el código definitivo, a 356.

**Cifras principales** (una sola instancia de la API, en un portátil; ver sección 2). E1, E6 y E7 corresponden a la corrida sobre el código definitivo; E2 a E5, a la corrida del bloque 5b:

| Escenario | Resultado |
|---|---|
| E1. Lectura de datos | Hasta 565 consultas por segundo; con 50 consultas simultáneas, p95 de 106 ms; 37 579 consultas sin un error, cada una en la cadena |
| E2. Emisión de tokens | `client_credentials` con `private_key_jwt` y DPoP: 440 tokens por segundo, p95 de 26 ms con 10 simultáneos; flujo completo de consentimiento con 5 simultáneos: p95 de 102 ms |
| E3. Concurrencia en consentimientos | 480 revocaciones simultáneas sobre 60 consentimientos: exactamente una revocación efectiva por consentimiento; ninguna sesión de autorización produjo dos consentimientos |
| E4. Cadena bajo carga | 494 entradas por segundo sostenidas; verificación de 241 618 entradas en 2,25 s con 1,9 MiB de memoria adicional |
| E5. Límite de peticiones | Pasan exactamente 5 de 50 registros y 10 de 100 ingresos; 3 000 intentos posteriores, todos 429 con `Retry-After` |
| E6. Fallos | Avisos sin pérdidas con el receptor caído, con error 503 y lento; durante una parada de 10 s de PostgreSQL, los 4 386 fallos fueron `503 database_unavailable` con `Retry-After` y la API se recuperó sola; la fuente lenta responde `503` dentro del tiempo límite |
| E7. Revocación bajo carga | 20 rondas con 8 lectores: ninguna respuesta con datos a una petición posterior a la confirmación; la primera negativa llega a los 21 ms (mediana) |

**Lo que no es.** Es una corrida local, con el generador de carga en la misma máquina que la pila. Las cifras sirven para comparar, para detectar cuellos de botella y para fijar una línea base; no son una medición de la capacidad de producción, que depende del entorno, la red, el cifrado de la conexión y la fuente de datos real.

## 2. Entorno y método

**Máquina.** Apple M2 Max, 12 núcleos, 32 GiB de memoria, macOS 27.2.1. Docker 29.8.0 (Docker Desktop) con una máquina virtual de 12 CPU y 7,7 GiB. Node v22.13.1 en el generador de carga. En la misma máquina corría otro contenedor ajeno al módulo, sin carga relevante.

**Pila.** La de `docker-compose.yml` en la raíz (PostgreSQL 16, migración, API y portal), con la base de desarrollo de `of-api` detenida porque comparte el puerto 5462, y con el archivo `e2e/stress/docker-compose.stress.yml` encima. Ese archivo:

* usa un volumen de base de datos propio (`open-finance-stress-postgres-data`), para no mezclar estos datos con los de la demostración;
* sube los límites del registro público y del ingreso del consumidor, porque la preparación inicia sesión cientos de veces desde una sola dirección; el escenario E5 vuelve a los límites por defecto;
* acorta los reintentos de los avisos (base de 2 s, tope de 8 s, espera máxima de 3 s, sondeo cada segundo) para que los escenarios de fallo duren minutos y no horas;
* permite simular una fuente de datos lenta (`SIMULATED_SOURCE_LATENCY_MS` y `SIMULATED_SOURCE_TIMEOUT_MS`, ambas en 0 salvo en E6).

La API corre como en la pila de demostración: una instancia, `NODE_ENV=development`, http sin cifrar, registro a nivel `info`, tokens de acceso de 5 minutos y un pool de 10 conexiones a PostgreSQL.

**Generador de carga.** Scripts en `e2e/stress/` (TypeScript, Node puro, sin dependencias nuevas), con el comando `npm run -s stress -- <escenario>`. Cada tercero tiene sus propias llaves y cada petición lleva una prueba DPoP nueva, firmada en el momento, y un identificador de petición propio (`X-Request-Id`) que después se busca en la cadena. Las peticiones de datos se envían en lazo cerrado: cada trabajador manda la siguiente cuando recibe la respuesta anterior. Los percentiles se calculan sobre todas las muestras, sin aproximaciones. El uso de CPU y memoria de los contenedores sale de `docker stats`, y la contención del bloqueo de la cadena, de `pg_stat_activity`.

**Población.** La preparación registra y habilita 5 terceros y obtiene 100 consentimientos por el flujo real (PAR, autorización, ingreso del consumidor en la pantalla, aprobación y canje del código) sobre los 40 clientes simulados. E2, E3 y E7 crean más consentimientos con el mismo flujo; E3 registra un tercero propio.

**Criterios.** Cada escenario escribe sus criterios en la primera línea de su log, antes de medir. Se propusieron así:

| Escenario | Criterio | Justificación |
|---|---|---|
| E1 | Cero errores en todos los niveles; p95 de 500 ms o menos hasta 50 consultas simultáneas; 200 consultas por segundo o más con 50 simultáneas; toda respuesta 200 con exactamente una entrada `ALLOWED` en la cadena, ninguna para lo rechazado; cadena íntegra | Una aplicación de un tercero muestra datos a una persona que espera: medio segundo en el percentil 95 deja margen para la red y el cifrado de producción. 200 consultas por segundo son más de 17 millones al día en una sola instancia, holgado para una entidad en su fase inicial de finanzas abiertas. La trazabilidad no admite excepciones |
| E2 | Cero errores; p95 del endpoint de tokens de 300 ms o menos con 10 simultáneos; flujo completo de consentimiento con p95 de 2 s o menos con 5 simultáneos; cadena íntegra | El token se pide antes de cada sesión de consultas y no debe dominar la latencia. El flujo completo incluye cinco intercambios y lo vive el consumidor: dos segundos es el límite de una espera que no se percibe como falla |
| E3 | Ningún consentimiento duplicado por sesión de autorización; exactamente una revocación efectiva por consentimiento; historial siempre solicitado, activo y revocado; un aviso solo cuando revoca el consumidor o la entidad; ningún 5xx; el grant y sus tokens eliminados; cadena íntegra y sin huecos | Son invariantes de corrección: no admiten tolerancia |
| E4 | 200 entradas por segundo o más sostenidas y sin errores; la cadena llega a 100 000 entradas o más; verificarla toma 60 s o menos con un crecimiento de memoria de 150 MiB o menos; íntegra y contigua | La cadena se escribe en serie, así que su tasa es el techo de la API: debe estar por encima del objetivo de E1. La verificación la lanza un funcionario desde el portal y debe terminar en una sola petición, sin cargar la cadena en memoria |
| E5 | Dentro de una ventana no pasa ni una petición más de las configuradas; toda negativa es 429 con `Retry-After` entre 1 y la ventana; ningún 5xx | Es la definición del control |
| E6 | Avisos reintentados hasta entregarse, sin perder ninguno y con un único registro de entrega cada uno; recuperación de la API sin reiniciarla tras la caída de PostgreSQL, errores solo durante la caída y todos `503 database_unavailable` con `Retry-After` (desde la corrida final), ninguna respuesta 200 sin su entrada y cadena íntegra; fuente lenta sin errores; fuente que agota su tiempo con `503 data_source_unavailable` dentro del límite, registrada como denegada | Un fallo de una dependencia no debe corromper nada ni dejar estados a medias, y el tercero debe recibir una respuesta clara |
| E7 | Ninguna petición enviada después de confirmada la revocación devuelve datos; ninguna entrada `ALLOWED` del consentimiento después de su entrada `consent.revoked`; ningún 5xx; cadena íntegra | La revocación es inmediata por diseño (Acta 2, sección 6) |

Los criterios no se ajustaron después de medir. La única modificación fue de método, no de umbral, y se hizo antes de la corrida de evidencia: en E6, la prueba de PostgreSQL pasó de un reinicio de menos de un segundo a una parada de 10 s, porque el reinicio breve no permitía observar el comportamiento durante la caída; con la parada larga se añadió un criterio, que la API responda en lugar de quedarse esperando, y fue ese criterio el que destapó el defecto H2 (sección 7). En la corrida final, también antes de medir, se añadió a E6 que todo fallo durante la caída sea `503 database_unavailable` con `Retry-After`, para verificar la corrección O1 del bloque 5f; ese criterio destapó el defecto H6 (sección 7.1).

## 3. Modelo de amenazas

**Activos.**

| Activo | Por qué importa |
|---|---|
| Datos de los clientes (perfil, cuentas, créditos) | Datos personales y financieros protegidos por las Leyes 1266 de 2008 y 1581 de 2012 |
| Consentimientos, su evidencia y su historial | Son la base jurídica de cada acceso |
| Tokens de acceso y de actualización, códigos de autorización | Dan acceso a los datos mientras el consentimiento esté vigente |
| Llaves: de firma del servidor de autorización, de avisos, de marcas de control, clave HMAC de la cadena y token de administración | Su compromiso permite suplantar al módulo o reescribir la auditoría |
| Registro de accesos (cadena) | Prueba ante el supervisor y el consumidor de quién accedió a qué |
| Disponibilidad del servicio | Los terceros dependen de él para operar |

**Actores.**

| Actor | Capacidades que se asumen |
|---|---|
| Tercero malicioso | Está registrado y habilitado, tiene sus propias llaves y tokens legítimos, y busca leer más de lo consentido, datos de otros clientes o datos después de una revocación |
| Atacante en la red | Puede observar o capturar tráfico y repetir peticiones, pero no tiene las llaves privadas de los terceros |
| Operador interno | Tiene acceso a la base de datos o a la operación del módulo y podría querer alterar o borrar entradas de la auditoría |
| Consumidor engañado | Es llevado por un tercero o por un sitio malicioso a autorizar algo que no entiende, o a hacerlo desde un sitio que no es el del módulo |
| Atacante anónimo | Usa las rutas públicas (registro, ingreso del consumidor) para abusar de ellas o para intentar que el módulo haga peticiones hacia redes internas |

## 4. Matriz de amenazas, controles y evidencia

Las rutas de las pruebas son relativas a `of-api/`; las de los logs, a `docs/evidencias/`.

| Amenaza | Control | Evidencia | Estado |
|---|---|---|---|
| **Suplantación de tercero** | Autenticación solo con `private_key_jwt` (PS256 o ES256), audiencia igual al emisor, un solo uso de cada aserción; solo terceros habilitados obtienen tokens; sin secretos compartidos | `test/oauth-client-credentials.test.ts`: aserción con otra audiencia, repetida, firmada con una llave no registrada, secreto de cliente rechazado, tercero pendiente, suspendido y revocado. Recorrido, paso 1.2 (`2026-11-17_e2e_recorrido_final.log`) | Mitigada |
| **Robo o repetición de tokens** | Tokens ligados a la llave del tercero con DPoP; prueba por petición con método, URL, `ath`, 60 s de vigencia y un solo uso guardado en PostgreSQL; tokens opacos de 5 minutos | `test/product-data.test.ts` y `test/consent-revocation.test.ts`: esquema `Bearer`, sin prueba, prueba de otra llave, de otra URL y repetida. Recorrido, paso 3.2. En estrés, 37 579 lecturas de E1 sobre el código definitivo con prueba nueva cada una, sin un rechazo (`2026-11-30_stress_e1_final2.log`) | Mitigada |
| **Reutilización de código y de refresh** | Un código canjeado dos veces anula el grant y revoca el consentimiento (`authorization_code_replay`); un refresh rotado usado otra vez hace lo mismo (`refresh_token_replay`) y avisa al tercero | `test/consent-revocation.test.ts` (código canjeado dos veces; refresh rotado reutilizado). Mutaciones M1 y M2 de `2026-11-17_of-api_bloque-4c_mutacion.log` y M4 de `2026-11-30_of-api_bloque-5a-refresh_mutacion.log` | Mitigada |
| **Acceso fuera de lo consentido** | `DataAccessGuard`: consentimiento vigente, propósito y categorías; ninguna ruta recibe un identificador de cliente; el consentimiento se vuelve a comprobar bajo el bloqueo de la cadena antes de registrar y entregar (nuevo en este bloque); la fuente solo puede devolver registros del cliente consultado (nuevo) | `test/product-data.test.ts` (categoría no consentida, crédito ajeno, consentimiento revocado o suspendido durante la lectura), `test/portability.test.ts`, `test/data-source-validation.test.ts` (registro de otro cliente). E7 (`2026-11-30_stress_e7_final2.log` sobre el código definitivo, `2026-11-30_stress_e7.log` y, antes de corregir, `2026-11-30_stress_e7_antes-de-corregir.log`) | Mitigada; un defecto encontrado y corregido (H1) |
| **CSRF y clickjacking en las pantallas del consumidor** | Código antifalsificación HMAC ligado a la sesión de autorización o del panel en cada formulario; cookie de sesión `HttpOnly`, `SameSite=Strict` y limitada a `/consumer`; `X-Frame-Options: DENY` y `frame-ancestors 'none'` en la política de contenido | `test/consent-revocation.test.ts` (decisión sin el código de su sesión), `test/consumer-screens.test.ts` (cabeceras, cookie manipulada, código solo dentro de las propias páginas). Mutación M4 de `2026-11-17_of-api_bloque-2_mutacion.log`. Navegador real sin violaciones de la política (`2026-11-17_e2e_navegador_final.log`) | Mitigada |
| **Abuso de rutas públicas** | Límite por dirección y por ruta en PostgreSQL, compartido entre instancias, sin guardar la dirección; 429 con `Retry-After` | `test/rate-limit.test.ts`, `test/consumer-screens.test.ts`. E5 (`2026-11-30_stress_e5.log`): ráfagas de 50 y 100 peticiones y 3 000 intentos sostenidos | Mitigada a nivel de aplicación; el volumen masivo corresponde a la red (sección 8) |
| **SSRF del webhook** | Solo `https` y destinos públicos; resolución y comprobación de cada dirección al entregar, con conexión solo a la dirección comprobada; sin redirecciones; lista de dominios permitidos; en producción no se pueden habilitar destinos privados | `test/webhook-ssrf.test.ts` (direcciones privadas, de loopback, reservadas, IPv4 mapeadas, cambio de DNS al entregar). Mutaciones M1 y M2 de `2026-11-17_of-api_bloque-4a_mutacion.log` | Mitigada |
| **Manipulación o truncado de la auditoría** | Cadena con HMAC y secuencia contigua; tablas de solo anexado por trigger; marcas de control firmadas que detectan el borrado del final; escritura en serie con bloqueo consultivo | `test/access-log-chain.test.ts`, `test/audit-tables.test.ts`, `test/access-log-checkpoint.test.ts`. En estrés: cadenas de hasta 492 978 entradas íntegras y contiguas tras cargas de 100 escritores simultáneos, tras 480 revocaciones simultáneas y tras la caída de PostgreSQL (E1, E3, E4, E6) | Mitigada, con la condición de guardar marcas de control fuera del módulo (sección 8) |
| **Rotación de claves** | Clave HMAC con identificador por entrada y claves retiradas solo para verificar; llaves de firma de avisos y de marcas de control como conjuntos con varias llaves; rotación de llaves del tercero por autogestión | `test/access-log-key-rotation.test.ts`, `test/third-party-self-service.test.ts`. `2026-11-30_of-api_bloque-5a_migracion.log`. Mutación M2 de `2026-11-30_of-api_bloque-5a_mutacion.log` | Mitigada; la custodia de las claves depende del entorno (sección 8) |
| **Fuga de datos personales en respuestas** | Pantallas sin datos personales del consumidor; respuestas limitadas a las categorías consentidas; listados de administración con el identificador del sujeto y no sus datos; números de cuenta y crédito enmascarados, ahora exigidos en la frontera de la fuente (nuevo); errores de la fuente sin el dato recibido (nuevo) | `test/consumer-screens.test.ts`, `test/consent-revocation.test.ts` (listados sin datos personales), `test/data-source-validation.test.ts` (número completo rechazado, error sin valores) | Mitigada |
| **Fuga de datos personales en registros** | El registro técnico oculta `authorization`, `cookie`, `dpop` y los tokens; la cadena guarda identificadores, no datos; los contadores del límite guardan un HMAC de la dirección; la validación de la fuente registra campo y regla, nunca el valor | `2026-11-30_stress_registros.log`: barrido del registro de la API tras tráfico real buscando tokens, pruebas DPoP, cookies, documentos, nombres y correos. E5 comprueba que ningún contador guarda una dirección. `test/data-source-validation.test.ts` | Mitigada. **Resuelto en el bloque 5f:** el registro técnico ya no guarda la dirección del cliente sino un resumen HMAC con clave, y oculta las cabeceras de reenvío (`test/request-log.test.ts`, `2026-11-30_stack_bloque-5f_registro-ip.log`) |
| **Dependencia de la fuente de datos** | Interfaz única; `503 data_source_unavailable` con `Retry-After` registrado como denegado; validación de todo lo que entrega la fuente con `502 data_source_invalid_response` (nuevo); la salud no depende de las consultas lentas; un refresh con la fuente caída responde `503 temporarily_unavailable` y el canje del código no la consulta (bloque 5f) | `test/product-data.test.ts`, `test/data-source-validation.test.ts` (36 casos), `test/simulated-source.test.ts`, `test/dependency-outage.test.ts`. E6.3 (`2026-11-30_stress_e6_final2.log`) | Mitigada en el módulo; los tiempos máximos de la fuente real quedan por acordar (sección 8). Un defecto encontrado y corregido en el bloque 5f (H5) |
| **Dependencia de la base de datos** (añadida por este bloque) | Pool con tiempo máximo de conexión de 5 s (nuevo); la API se recupera sin reiniciarse; con la base caída, `503 database_unavailable` con `Retry-After`, y `503 temporarily_unavailable` en el servidor de autorización, sin detalles internos (bloque 5f) | `test/health.test.ts` (base que acepta la conexión y no responde), `test/dependency-outage.test.ts` (base cortada y restablecida, también a mitad de una transacción). E6.2 sobre el código definitivo (`2026-11-30_stress_e6_final2.log`) | Mitigada; dos defectos encontrados y corregidos (H2 y H6) |
| **Pérdida o duplicación de avisos** (añadida por este bloque) | Bandeja transaccional, reserva con `SKIP LOCKED`, `jti` estable; entrega concurrente del lote, en orden por consentimiento (nuevo) | `test/consent-notifications.test.ts`. E3 y E6.1 | Mitigada; un defecto encontrado y corregido (H3) |

## 5. Corridas de mutación

Una suite en verde demuestra que el código pasa sus pruebas, no que las pruebas sirvan. Una mutación cambia a propósito una línea que sostiene un control, corre la suite y restaura el archivo, comprobando con SHA-256 que queda idéntico. Si la suite sigue en verde, la prueba no vigila ese control.

`docs/evidencias/INDICE.md` registra **49 mutaciones en 13 corridas**, todas en rojo y todas restauradas:

| Corrida | Mutaciones |
|---|---|
| Bloque 2 | 4 |
| Bloque 3 | 8 |
| Bloque 4, primera parte | 8 |
| Bloque 4, segunda parte | 2 |
| Bloque 4c | 4 |
| Bloque 4c, refresh token | 1 |
| Bloque 5a | 3 |
| Bloque 5a, refresh token reutilizado | 1 |
| Bloque 5b (este bloque) | 5 |
| Bloque 5f | 5 |
| Bloque 5g, API | 6 |
| Bloque 5g, portal | 1 |
| H6, corrida final | 1 |

Agrupadas por lo que protegen:

| Grupo | Mutaciones | Ejemplos | Pruebas en rojo por mutación |
|---|---|---|---|
| Acceso a datos | 5 | La vista de productos devuelve todas las categorías; el acceso no exige consentimiento vigente; el registro del acceso deja de comprobar el consentimiento bajo el bloqueo (5b M1); la API usa la fuente sin el envoltorio de validación (5b M5) | 3 a 6 |
| Revocación | 7 | La revocación no invalida los tokens; la introspección ignora el consentimiento; el servidor responde antes de terminar la revocación; revocar un access token conserva el grant; un refresh reutilizado no termina el consentimiento | 1 a 3 |
| Trazabilidad | 6 | Un acceso servido no se registra; el registro no toma el bloqueo; un cambio de estado del tercero no entra en la cadena; la verificación usa la clave activa para todas las entradas; la verificación ignora la marca de control | 1 a 6 |
| Protección web y de alcance | 5 | El código antifalsificación acepta cualquier valor; el límite de peticiones nunca bloquea; CORS acepta cualquier origen | 1 a 26 |
| Avisos al tercero | 6 | Se entregan avisos a direcciones privadas; cualquier respuesta cuenta como entregado; el lote vuelve a entregarse en serie (5b M2) | 1 a 26 |
| Especificación sincronizada con el código | 5 | Una ruta sin documentar; un alcance distinto del documentado; el visor sin su preparación de seguridad | 1 a 27 |
| Resiliencia ante dependencias (nuevo) | 7 | El pool de la base de datos sin tiempo máximo de conexión (5b M3); la fuente simulada ignora su tiempo límite (5b M4); el clasificador nunca reconoce una base inalcanzable (5f M1); el servidor de autorización deja de responder `temporarily_unavailable` (5f M2); el canje del código vuelve a consultar la fuente (5f M3); una caída al cargar la sesión de autorización vuelve a leerse como sesión inexistente (5f M5); el clasificador deja de reconocer un cliente de la base con la conexión rota (H6 M1) | 1 a 4 |
| Datos personales en registros y avisos (5f y 5g) | 3 | El registro vuelve a guardar la dirección y el puerto del cliente (5f M4); el aviso envía el motivo interno en lugar del código (5g M5); la revocación de un funcionario deja de fijar `revoked_by_entity` (5g M6) | 1 a 2 |
| Formato de montos y tasas (5g) | 4 | Montos o tasas sin normalizar a dos decimales (5g M1 y M2); la frontera vuelve a admitir tasas con cuatro decimales (5g M3) o rechaza un saldo negativo de cuenta (5g M4) | 1 a 2 |
| Guía del portal (5g) | 1 | La guía deja de mencionar los avisos por reutilización del código y del token de refresco | 1 |

**Qué demuestran.** Que cada control de la sección 4 que tiene una mutación está vigilado por una prueba que falla por la razón correcta. Las cinco de este bloque se escribieron para los cambios del bloque y fallan exactamente las pruebas nuevas: M1 pone en rojo las tres pruebas de revocación y suspensión durante la lectura, M5 las cuatro que recorren la API con una fuente que entrega datos inválidos (`2026-11-30_of-api_bloque-5b_mutacion.log`). Lo que no demuestran: que no existan otros defectos. La mutación solo cubre los controles que se eligió sabotear.

Durante la primera corrida de mutación de este bloque, la suite encontró un defecto en una versión intermedia de la corrección H3: con el lote entregado en paralelo sin orden, el aviso de reactivación de un consentimiento podía llegar antes que el de su suspensión. La prueba existente de reactivación falló en dos mutaciones que no tenían relación con los avisos; se corrigió la entrega para respetar el orden de cada consentimiento y se repitieron la suite y las cinco mutaciones.

## 6. Resultados de estrés

Todas las cifras salen de los logs de `docs/evidencias/` con prefijo `2026-11-30_stress_`. La validación de la frontera de la fuente de datos (sección 7, H4) está incluida en todas las mediciones.

**Corrida final sobre el código definitivo.** E1, E6 y E7 se repitieron sobre el commit `402c047`, que incluye todos los ajustes de la fase, con una preparación nueva de 5 terceros y 100 consentimientos por el flujo real (100 de 100; p50 de 196 ms y p95 de 357 ms) sobre el mismo volumen de estrés. Sus cifras son las de esa corrida (logs con sufijo `_final2`); las de la primera corrida se citan como comparación. Una repetición anterior sobre `abf83a0` (logs con sufijo `_final`) encontró el defecto H6 en E6 y se conserva como evidencia. E2 a E5 y el barrido de los registros no se repitieron: sus cifras son las de la corrida del bloque 5b.

### E1. Lectura de datos de productos

100 consentimientos de 5 terceros, cuatro rutas de datos alternadas, tokens renovados antes de cada nivel, 20 s por nivel.

| Concurrencia | Consultas | Consultas/s | p50 (ms) | p95 (ms) | p99 (ms) | Máx. (ms) | Errores |
|---|---|---|---|---|---|---|---|
| 1 | 5 350 | 267,5 | 3,4 | 4,4 | 5,5 | 15,4 | 0 |
| 10 | 11 300 | 564,7 | 17,3 | 19,9 | 25,8 | 64,4 | 0 |
| 50 | 10 474 | 522,0 | 94,3 | 105,7 | 119,6 | 144,3 | 0 |
| 100 | 10 455 | 519,3 | 190,3 | 205,8 | 231,6 | 270,6 | 0 |

Corrida final sobre el código definitivo (`2026-11-30_stress_e1_final2.log`).

* Las 37 579 respuestas tienen exactamente una entrada `ALLOWED` con su identificador de petición; ninguna duplicada. Las entradas nombran a los 5 terceros y a los 100 consentimientos.
* La cadena pasó de 405 675 a 443 654 entradas; la verificación la encontró íntegra en 4,1 s y con secuencias contiguas.
* La API usó en promedio el 95 % de un núcleo (máximo 113 %) y la base de datos el 36 %.
* Comparación: en la corrida del bloque 5b, 269, 565, 534 y 509 consultas por segundo con p95 de 4,4, 19,7, 105,1 y 212,3 ms (37 648 consultas, `2026-11-30_stress_e1.log`); en la repetición sobre `abf83a0`, 267, 557, 524 y 490 con p95 de 4,5, 21,0, 103,6 y 232,2 ms (`2026-11-30_stress_e1_final.log`). Las diferencias están dentro de la variación entre corridas en la misma máquina.

**Cumple.** El rendimiento se estabiliza a partir de 10 consultas simultáneas (unas 520 a 565 por segundo): más concurrencia solo alarga la cola. La razón está en E4.

### E2. Emisión de tokens

| Prueba | Concurrencia | Tokens/s | p50 (ms) | p95 (ms) | Errores |
|---|---|---|---|---|---|
| `client_credentials` | 1 | 154,4 | 4,6 | 5,7 | 0 |
| | 10 | 440,0 | 21,4 | 25,5 | 0 |
| | 50 | 426,2 | 114,7 | 127,9 | 0 |
| `refresh_token` | 1 | 132,7 | 5,6 | 7,0 | 0 |
| | 10 | 321,4 | 28,2 | 38,2 | 0 |
| | 50 | 316,3 | 154,2 | 180,7 | 0 |

Flujo completo de consentimiento (PAR, autorización, ingreso, pantalla, aprobación y canje):

| Concurrencia | Flujos | Consentimientos/s | p50 (ms) | p95 (ms) | Fallos |
|---|---|---|---|---|---|
| 1 | 20 | 22,5 | 42,5 | 56,3 | 0 |
| 5 | 50 | 58,1 | 83,1 | 101,9 | 0 |
| 20 | 100 | 60,6 | 325,3 | 370,4 | 0 |

**Costo criptográfico.** Medido dentro del contenedor de la API: verificar una aserción PS256 cuesta 20,5 µs, verificar una prueba DPoP ES256 56,6 µs, firmar PS256 547 µs, firmar ES256 24 µs y un HMAC de la cadena 2,8 µs. Del lado del tercero, firmar la aserción PS256 cuesta 0,55 ms y la prueba DPoP 0,03 ms. Una petición de token completa tarda 4,6 ms sin concurrencia, frente a 2,2 ms de una consulta de salud que solo toca la base de datos: la criptografía del perfil de seguridad pesa menos de una décima de milisegundo por petición en el módulo. El costo está en las escrituras de PostgreSQL y en la entrada de la cadena de cada token emitido.

**Cumple.**

### E3. Concurrencia en consentimientos

* **Aprobaciones simultáneas.** 60 flujos con 30 simultáneos: 60 consentimientos, todos distintos.
* **La misma pantalla aprobada cinco veces a la vez**, en 20 sesiones: 20 redirecciones con código y 80 respuestas `409`; cada sesión produjo exactamente un consentimiento y los 20 códigos se canjearon.
* **Revocaciones simultáneas por todos los actores.** Para cada uno de los 60 consentimientos se enviaron a la vez 8 peticiones: dos del consumidor desde su panel, dos del tercero (`DELETE`), dos del administrador, la revocación del access token y la del refresh token. En total 480 peticiones, en oleadas de 10 consentimientos, mientras corrían otros 30 flujos de aprobación.
  * Exactamente una transición a revocado por consentimiento (37 ganó el consumidor, 23 el administrador); el resto recibió `409 invalid_status_transition` o el aviso de «no revocable» en el panel.
  * Todos los historiales son solicitado, activo, revocado; ningún grant, token ni código quedó vivo; una entrada `consent.revoked` por consentimiento.
  * Un aviso por consentimiento, todos entregados, cada uno con su entrada `notification.delivered`.
  * Ningún 5xx; los 30 flujos paralelos terminaron bien; la cadena quedó íntegra y sin huecos.

**Cumple.** En esta corrida el tercero no ganó ninguna carrera porque sus peticiones verifican DPoP antes de llegar al consentimiento; las pruebas de la suite cubren la revocación por el tercero cuando es la única.

### E4. Escritura de la cadena bajo carga

* 100 escritores simultáneos durante 61 s: 29 942 lecturas sin errores, **494 entradas por segundo** sostenidas.
* **Contención del bloqueo.** En promedio 7,7 sesiones de base de datos esperaban el bloqueo de la cadena, de 9,2 activas (máximo 9 de 12). Es decir, casi todo el pool de conexiones está esperando su turno para escribir en la cadena. A la vez, la API usó el 110 % de CPU: un proceso de Node aprovecha prácticamente un núcleo. Ambos límites aparecen juntos alrededor de 500 a 560 escrituras por segundo.
* **Verificación de un volumen grande.** La cadena llegó a 241 618 entradas (contando las corridas anteriores sobre el mismo volumen). Verificarla completa tomó 2,22 a 2,25 s en tres corridas (unas 107 000 entradas por segundo), y la verificación contra una marca de control, 2,21 s. La memoria de la API apenas cambió (1,9 MiB como máximo), porque la verificación lee por páginas de 500.

**Cumple.** Con la tasa medida, la verificación crece de forma lineal: unos 10 s por millón de entradas en esta máquina.

### E5. Límite de peticiones en las rutas públicas

Con la configuración por defecto (5 registros por hora y 10 ingresos del consumidor cada 5 minutos) y los contadores vaciados para empezar una ventana nueva:

* 50 registros simultáneos: pasan exactamente 5 (llegan a la validación y no registran nada); 45 reciben 429 con `Retry-After` dentro de la ventana y el error `rate_limited` del catálogo.
* 100 ingresos simultáneos en el panel: pasan exactamente 10 (los detiene después el código antifalsificación); 90 reciben 429, en una página HTML en español. Los 20 intentos siguientes en la pantalla de consentimiento reciben 429: ambas pantallas comparten el cupo.
* 3 000 registros más con 50 simultáneos: los 3 000 reciben 429, a 3 027 por segundo, con un p95 de 24 ms.
* Ningún contador guarda la dirección del cliente; ningún 5xx.

**Cumple.**

### E6. Fallos

**E6.1 Receptor de avisos caído, con error, lento y más lento que el tiempo de espera.** Dos terceros con su dirección de avisos en el receptor de pruebas.

| Situación | Resultado |
|---|---|
| Receptor detenido 12 s, 10 revocaciones | Las 10 filas quedan pendientes y reintentadas (3 intentos con `network_error`); se entregan 1,3 s después de que vuelve; 10 avisos distintos y ningún duplicado |
| Receptor respondiendo 503 durante 8 s, 5 revocaciones | 4 intentos por aviso; todos entregados 6,7 s después de que se recupera, una vez cada uno |
| Receptor que tarda 2 s (por debajo de los 3 s de espera), 5 revocaciones a la vez | Todos entregados al primer intento en 3,1 s. Antes de la corrección H3, el mismo caso tomaba 11 s porque se entregaban uno detrás de otro |
| Receptor que tarda 5 s (por encima de la espera) durante 15 s, 3 revocaciones | El módulo corta a los 3 s y reintenta; los 3 avisos terminan entregados 9,5 s después de que el receptor se acelera, con una única fila y una única entrada de entrega cada uno. El receptor recibió 12 copias de 3 avisos: las repeticiones llevan el mismo `jti` y el receptor puede descartarlas |

Corrida final sobre el código definitivo (`2026-11-30_stress_e6_final2.log`); en la del bloque 5b, los mismos resultados con 1,2 s y 7,2 s en las dos primeras filas.

Ningún aviso de esos terceros quedó pendiente ni fallido.

**E6.2 PostgreSQL detenido 10 s con la API arriba**, con 10 lectores simultáneos durante 60 s:

* Mientras la base estuvo caída, la API respondió de inmediato a las 4 139 peticiones (p99 de 22 ms), todas con `503 database_unavailable` y `Retry-After: 5`. Contando las que empezaron justo antes de la parada, los 4 386 fallos de la corrida fueron `503 database_unavailable` con `Retry-After`; ninguno fue `500`. La petición más lenta tardó 5,03 s: la que esperó el tiempo máximo de conexión de 5 s (corrección H2).
* La API se recuperó sola, sin reiniciarse: la primera respuesta correcta llegó en cuanto la base volvió a aceptar conexiones (10,6 s después de empezar la parada) y no hubo errores después.
* Las 27 184 respuestas 200 tienen su entrada; ninguna petición fallida quedó registrada como servida; la cadena, con 492 978 entradas, quedó íntegra y contigua.
* Comparación: en la corrida del bloque 5b, las 4 199 respuestas durante la caída fueron `500 internal_error` (observación O1, resuelta en el bloque 5f). En la repetición sobre `abf83a0`, 4 278 de 4 279 fallos fueron `503` y 1 fue `500`: el defecto H6 (sección 7.1, `2026-11-30_stress_e6_final.log`).

**E6.3 Fuente de datos lenta.**

| Configuración | Resultado |
|---|---|
| La fuente tarda 800 ms, sin tiempo límite | 360 consultas, todas 200, p50 de 870 ms y p95 de 932 ms; `/health` sigue en 200 |
| La fuente tardaría 3 000 ms, con un límite de 1 000 ms | 300 consultas, todas `503 data_source_unavailable`, p50 de 1 057 ms y p99 de 1 152 ms; las 300 quedaron en la cadena como acceso denegado con ese motivo; `/health` sigue en 200. Una renovación de token en ese momento responde `503 temporarily_unavailable` nombrando la fuente |

**Cumple con el código definitivo.** La primera corrida dejó dos observaciones: durante la caída de PostgreSQL la respuesta era `500 internal_error` y no un `503` con espera indicada, y una renovación de token mientras la fuente no respondía devolvía el error estándar de OAuth `server_error`, sin más detalle. Ambas se resolvieron en el bloque 5f (sección 7.1), y la corrida final lo confirma sobre la pila desplegada: todo fallo durante la caída de la base es `503` con `Retry-After` y la renovación con la fuente caída responde `503 temporarily_unavailable`.

### E7. Revocación bajo carga

20 rondas: en cada una, un consentimiento nuevo, 8 lectores consultando sin pausa y, a los 2 s, la revocación por el consumidor desde su panel.

| Medida | Antes de corregir (10 rondas) | Tras corregir H1 (20 rondas) | Código definitivo (20 rondas) |
|---|---|---|---|
| Confirmación de la revocación al consumidor | p50 15 ms, máx. 18 ms | p50 17 ms, máx. 103 ms | p50 17 ms, máx. 25 ms |
| Primera negativa al tercero desde que se envía la revocación | p50 18 ms, máx. 20 ms | p50 20 ms, máx. 114 ms | p50 21 ms, máx. 29 ms |
| Última respuesta con datos respecto de la confirmación | p50 +10 ms, máx. +12 ms (después) | p50 −2 ms, máx. −2 ms (antes) | p50 −3 ms, máx. −2 ms (antes) |
| Peticiones enviadas después de la confirmación que recibieron datos | 0 | 0 | 0 |
| Entradas `ALLOWED` posteriores a la entrada `consent.revoked` | **64** | **0** | **0** |
| 5xx | 0 | 0 | 0 |

Logs: `2026-11-30_stress_e7_antes-de-corregir.log`, `2026-11-30_stress_e7.log` y `2026-11-30_stress_e7_final2.log`. Tras la revocación, el tercero recibe `401 invalid_token` (el token ya no existe) o, si su petición estaba en curso, `403 consent_not_active`. Las peticiones que estaban en curso en el instante de la revocación y recibieron datos (155 en 20 rondas con el código definitivo) quedaron registradas antes de la revocación en la cadena y recibieron su respuesta antes de que el consumidor viera la confirmación. La cadena quedó íntegra (465 667 entradas).

**Cumple con el código definitivo.** Con el código de partida, el criterio fallaba: E7 descubrió el defecto H1.

### Barrido de los registros

Tras 500 lecturas, la renovación de 77 tokens, un ingreso del consumidor en su panel y una petición con una prueba DPoP inválida, se revisaron las 631 líneas que la API escribió en su registro: ninguna contiene un JWT (prueba DPoP, aserción o token firmado), un token de acceso o de actualización, la cookie de sesión del consumidor, el número de documento, los apellidos o un correo de los clientes simulados; 604 líneas muestran las cabeceras sensibles como `[redacted]` (`2026-11-30_stress_registros.log`). El registro conservaba por petición el método, la ruta, el estado, el tiempo, el identificador de petición y la dirección del cliente. **Desde el bloque 5f** guarda, en lugar de la dirección, un resumen HMAC con clave (sección 7.1); el barrido de la pila desplegada tras el recorrido y el navegador no encontró ninguna dirección del cliente en 210 líneas de petición (`2026-11-30_stack_bloque-5f_registro-ip.log`) ni, con el código definitivo, en 167 (`2026-11-30_stack_final2_registro-ip.log`).

## 7. Hallazgos y correcciones de este bloque

| # | Hallazgo | Cómo apareció | Corrección | Prueba y mutación |
|---|---|---|---|---|
| H1 | **Datos entregados después de una revocación ya confirmada.** El consentimiento se comprobaba al principio de la petición y el acceso se registraba al final. Si el consumidor revocaba mientras la fuente respondía, la petición entregaba los datos y su entrada `ALLOWED` quedaba en la cadena después de la entrada `consent.revoked`. Con la fuente simulada la ventana es de milisegundos; con una fuente real que tarde segundos, sería de segundos | E7: 64 entradas `ALLOWED` posteriores a la revocación en 10 rondas, y respuestas con datos hasta 12 ms después de la confirmación al consumidor | Al registrar un acceso, el consentimiento se vuelve a leer dentro de la misma transacción y después de tomar el bloqueo de la cadena. Si ya no está vigente, no se entrega nada y el acceso queda como denegado con el motivo (`consent_revoked`, `consent_suspended`, `consent_expired`). La portabilidad guarda su solicitud en esa misma transacción. No toma bloqueos nuevos, así que no introduce interbloqueos | `test/product-data.test.ts` (revocación y suspensión durante la lectura), `test/portability.test.ts`; mutación 5b M1 (3 pruebas en rojo) |
| H2 | **Peticiones colgadas sin límite cuando PostgreSQL no responde.** El pool de conexiones no tenía tiempo máximo: si la base dejaba de responder a mitad de una conexión, las peticiones esperaban hasta que volviera | E6.2 en su primera versión: peticiones de hasta 11 s durante una caída de 10 s | Tiempo máximo de conexión de 5 s en el pool (`src/db.ts`) | `test/health.test.ts` (una base que acepta la conexión y nunca responde); mutación 5b M3 |
| H3 | **Avisos entregados en serie.** El trabajador entregaba uno por uno los avisos que reservaba. Un receptor lento retrasaba los avisos de todos los demás terceros y, con 20 avisos y receptores que agotan la espera de 10 s, la reserva de 40 s de los últimos vencía antes de intentarlos: otra instancia podía tomarlos y enviarlos dos veces | E6.1: 5 avisos a un receptor de 2 s tardaban 11 s | El lote reservado se entrega en paralelo, en orden dentro de cada consentimiento | `test/consent-notifications.test.ts` (lote con receptor que no responde, y orden suspensión y reactivación); mutación 5b M2 |
| H4 | **Validación en la frontera de la fuente de datos** (ampliación aprobada). Lo que devolvía la implementación de `CustomerDataSource` se entregaba sin comprobar | Decisión pendiente del bloque 5c, aprobada durante este bloque | Envoltorio único `ValidatedCustomerDataSource` alrededor de la implementación configurada: campos obligatorios, campos no definidos, tipos, fechas ISO, montos en `COP`, tasas, valores fijos, formatos de documento, correo, teléfono y enmascarado, y pertenencia al cliente consultado. Si algo no cumple: `502 data_source_invalid_response` (nuevo en el catálogo y en `openapi.yaml`), acceso denegado en la cadena con la operación, y en el registro técnico el campo y la regla, nunca el valor. El contrato (sección 4.7) y el README lo documentan | `test/data-source-validation.test.ts`: 36 pruebas, entre ellas 29 campos inválidos uno por uno, la población simulada de 2 000 clientes sin cambios y el recorrido por la API; mutación 5b M5 (4 pruebas en rojo) |

**Ajustes de soporte.** La fuente simulada admite `SIMULATED_SOURCE_LATENCY_MS` y `SIMULATED_SOURCE_TIMEOUT_MS` para simular una fuente lenta, con su prueba y la mutación 5b M4. El receptor de avisos del recorrido admite un modo de fallo y uno lento, y cuenta duplicados.

**Pruebas.** La API pasa de 293 a 336 pruebas en 23 archivos, todas en verde (`2026-11-30_of-api_bloque-5b.log`). El portal no cambió (30 de 30 en su última corrida, bloque 5a).

### 7.1 Observaciones cerradas en el bloque 5f y en la corrida final

| # | Observación o hallazgo | Corrección | Prueba y mutación | Estado |
|---|---|---|---|---|
| O1 | Con PostgreSQL caído, la API respondía `500 internal_error` (E6.2) | `isDatabaseUnavailable` (`of-api/src/db.ts`) distingue una base inalcanzable (conexión rechazada, cerrada, sin respuesta en el tiempo máximo, servidor apagándose o sin conexiones libres) de una consulta fallida. Esas peticiones responden `503 database_unavailable` (nuevo en el catálogo y en `openapi.yaml`, documentado en cada operación que usa la base) con `Retry-After: 5`; las pantallas del consumidor, una página en español con el mismo estado. Cargar una sesión de autorización con la base caída ya no se lee como «la solicitud no existe o venció» | `test/dependency-outage.test.ts`: un relé TCP delante de la base de pruebas se corta y se restablece; API de terceros, administración, registro y pantallas del consumidor responden `503` sin detalles internos y se recuperan solos; el clasificador frente a consultas fallidas. Mutaciones 5f M1 (4 pruebas en rojo) y M5 (1) | Resuelta |
| O2 | Un refresh con la fuente caída respondía `server_error` sin detalle (E6) | El servidor de autorización responde las caídas de la base o de la fuente con el código estándar `503 temporarily_unavailable`, `Retry-After` y una descripción que nombra la dependencia, sin datos internos; la causa queda en el registro técnico. Vale para el endpoint de tokens, PAR, introspección, revocación y la autorización (página HTML) | `test/dependency-outage.test.ts`: refresh y canje con la base caída, PAR, y refresh con la fuente caída; el mismo refresh token y el mismo código sirven al volver la dependencia, con el consentimiento vigente. Mutación 5f M2 (2) | Resuelta |
| H5 | **Un canje de código con la fuente caída gastaba el código.** Al investigar O2: la librería marca el código como usado antes de resolver al cliente en la fuente. Si la fuente fallaba en ese punto, el canje fallaba con el código ya gastado, y el reintento del tercero se trataba como reutilización (`authorization_code_replay`): se revocaba el consentimiento recién otorgado y se avisaba al tercero | El canje del código no consulta la fuente: el cliente acaba de identificarse en la pantalla y el código solo vive unos segundos. El refresh sí la consulta, antes de rotar el token, así que su fallo no gasta nada. El contrato de la interfaz de datos lo recoge | `test/dependency-outage.test.ts` (canje con la fuente caída: 200 y sin llamada a la fuente). Mutación 5f M3 (1) | Corregido |
| O3 | El registro técnico conservaba la dirección IP y el puerto del cliente | Por minimización, el registro guarda `req.client`: los 16 primeros caracteres de un HMAC-SHA256 de la dirección con la clave que ya usa el límite de peticiones (primera de `OIDC_COOKIE_KEYS`), con otra etiqueta. Se eligió el resumen y no omitirla porque investigar un incidente necesita saber si muchas peticiones vienen de un mismo cliente, y quien tenga la clave puede comprobar una dirección concreta; sin la clave no se puede recuperar. Se ocultan además `X-Forwarded-For`, `Forwarded` y `X-Real-IP`. La evidencia del consentimiento sigue guardando la dirección a propósito, como parte de la prueba del consentimiento | `test/request-log.test.ts` (con proxy de confianza y sin él). Barrido de la pila desplegada: `2026-11-30_stack_bloque-5f_registro-ip.log`. Mutación 5f M4 (1) | Resuelta |
| H6 | **Un `500` durante la caída de PostgreSQL.** Apareció en la corrida final de E6 sobre el código definitivo (`abf83a0`): de 4 279 respuestas fallidas durante la parada de 10 s, 4 278 fueron `503 database_unavailable` con `Retry-After` y 1 fue `500 internal_error` sin `Retry-After` (`2026-11-30_stress_e6_final.log`). Repetida solo esa parte, 2 de 4 048, en las rutas de datos y en el mismo instante: cuando la base corta las conexiones con una transacción abierta, node-postgres rechaza la siguiente consulta de esa transacción con un error genérico, sin código ni causa (`Client has encountered a connection error and is not queryable`), que el clasificador no reconocía (`2026-11-30_stress_e6_final_diagnostico.log`) | `isDatabaseUnavailable` reconoce además los dos mensajes con que node-postgres rechaza una consulta en un cliente cuya conexión falló o se cerró (`... is not queryable`), comparados con el mensaje completo. Ese error no trae otra señal: ni código, ni causa, ni el estado del cliente. Un error de consulta normal sigue respondiendo `500` | `test/dependency-outage.test.ts`: una transacción real cortada a mitad con el relé se clasifica como base no disponible; un mensaje que solo empieza igual no. Mutación H6 M1 (1 prueba en rojo, `2026-11-30_of-api_h6_mutacion.log`) | Corregido |

La API pasa de 336 a 345 pruebas, todas en verde (`2026-11-30_of-api_bloque-5f.log`); las cinco mutaciones en `2026-11-30_of-api_bloque-5f_mutacion.log`. Con la corrección H6, la suite tiene 356 pruebas, todas en verde (`2026-11-30_of-api_h6.log`; 355 tras los ajustes posteriores de formato de montos y motivo de los avisos, más la de H6). Tras corregir H6, el recorrido completo y la comprobación en navegador se repitieron sobre el código definitivo (`402c047`), desde una base limpia: 24 pasos y 208 comprobaciones, 8 áreas y 34 comprobaciones, todo en verde (`2026-11-30_e2e_recorrido_final2.log`, `2026-11-30_e2e_navegador_final2.log` y `2026-11-17_recorrido-completo.md`, sección «Corrida tras la fase 3»), y E1, E6 y E7 también (sección 6). Las suites finales sobre ese código: API 356 de 356 (`2026-11-30_of-api_final.log`) y portal 30 de 30 con su compilación de producción (`2026-11-30_of-portal_final.log`). La observación del techo de unas 500 escrituras por segundo sigue abierta: es de diseño y solo se reporta (sección 8).

**Rendimiento después de las correcciones.** H1 y H4 añaden una lectura dentro de la sección serializada y una validación por consulta. Las cifras de E1 y E4 ya las incluyen; una corrida de prueba previa a ambas, sobre el mismo equipo, dio unas 580 consultas por segundo con 100 simultáneas, frente a 509 en la corrida del bloque 5b y 519 en la del código definitivo.

## 8. Riesgos residuales y recomendaciones antes de producción

Ninguna de estas recomendaciones es un compromiso de las partes; cada una indica cuándo debe atenderse.

| Riesgo o recomendación | Condición de disparo |
|---|---|
| **Auditoría externa.** Este informe es una verificación propia del equipo que construyó el módulo. Una revisión de seguridad independiente (código y pruebas de intrusión sobre el entorno real) daría una visión no sesgada; el módulo usa la configuración FAPI 2.0 de una librería certificada, pero no tiene una certificación de conformidad propia | Antes de exponer el módulo a terceros reales, o cuando lo exija la entidad o el supervisor |
| **TLS y `NODE_ENV=production`.** Todas las pruebas se hicieron sobre http y en modo de desarrollo. En producción hacen falta la terminación TLS delante de la API, `PUBLIC_BASE_URL` en `https`, `TRUST_PROXY=true` detrás del proxy y `NODE_ENV=production`, que además prohíbe destinos privados para los avisos. Con `TRUST_PROXY` mal puesto, el límite de peticiones contaría la dirección del proxy y no la del cliente | Al desplegar en cualquier entorno distinto del local |
| **Autenticación real del consumidor.** La identificación del consumidor es simulada y solo funciona con la fuente simulada | Antes de que un consumidor real autorice un acceso: la entidad aporta la implementación de `ConsumerAuthenticator` para su canal |
| **Implementación real de la fuente.** Su latencia se suma a cada consulta (E6.3) y el módulo no fija un tiempo máximo propio: la implementación debe lanzar `DataSourceUnavailableError` al agotar el suyo. Con una fuente que no responde, una renovación de token devuelve `503 temporarily_unavailable` y puede reintentarse (bloque 5f). Si la entidad entrega formatos distintos a los del contrato, la validación de la frontera los rechazará con `502` hasta ajustar el modelo | Cuando se conecte la fuente de la entidad: acordar tiempos máximos y formatos (contrato, secciones 4.4, 4.7 y 8) y repetir E1, E6.3 y E7 contra ella |
| **Custodia de claves en el gestor de secretos.** Las llaves de firma, la clave HMAC de la cadena, las llaves de avisos y de marcas de control y el resumen del token de administración viven hoy en un `.env`. Quien tenga la clave HMAC y acceso de escritura a la base puede reescribir el final de la cadena; las marcas de control lo detectan solo si se guardaron fuera | Antes de producción: mover los secretos al gestor del entorno, con acceso mínimo y rotación según el procedimiento del README |
| **Guardado periódico de las marcas de control.** Sin marcas guardadas fuera de la base, el borrado de las últimas entradas no se detecta. El intervalo entre marcas es la ventana en la que un borrado pasaría inadvertido | Desde el primer día de operación: la entidad guarda una marca cada hora y al cierre del día en un almacenamiento que los operadores del módulo no puedan modificar |
| **Escalado horizontal.** Una instancia sostiene unas 500 a 560 escrituras por segundo, limitada a la vez por un núcleo de CPU de Node y por la escritura en serie de la cadena (E4). Más instancias reparten la CPU, pero la cadena seguirá siendo una sola cola en PostgreSQL: el techo del conjunto lo pone la duración de cada escritura bajo el bloqueo. La salida, si hace falta, es un rediseño (por ejemplo, varias cadenas por partición con un ancla común), no un ajuste | Cuando el volumen previsto supere, con margen, unas 400 consultas por segundo sostenidas, o cuando la latencia de la base de producción sea mayor que la local: medir de nuevo sobre el entorno real antes de decidir |
| **Respuesta durante una caída de PostgreSQL.** ~~El módulo responde `500 internal_error`~~. **Resuelto en el bloque 5f y en H6:** `503 database_unavailable` y `503 temporarily_unavailable` con `Retry-After` (sección 7.1), confirmado por E6.2 sobre el código definitivo. El valor de `Retry-After` (5 s) es fijo | Al acordar con la entidad la política de disponibilidad, revisar ese valor |
| **Caída de la base a mitad de un canje o una renovación.** Si PostgreSQL deja de responder después de que la librería marcó el código o el refresh token como usado y antes de entregar los tokens nuevos, el tercero no recibe nada y su reintento se trata como reutilización, que termina el consentimiento y lo avisa. Es una ventana de milisegundos dentro de una misma petición; el consumidor tendría que volver a autorizar | Si se observa en operación: tratar la reutilización inmediata (segundos) de un código o refresh como reintento y no como ataque, con el riesgo que eso supone, o esperar a que la librería lo resuelva en una transacción |
| **Dirección IP en el registro técnico.** ~~El registro de cada petición conserva la dirección y el puerto del cliente~~. **Resuelto en el bloque 5f:** guarda un resumen HMAC con clave (sección 7.1). El resumen cambia cuando rota la clave y quien tenga la clave puede comprobar una dirección concreta | Al definir la retención y el acceso a los registros en el entorno de la entidad |
| **Volumen masivo en las rutas públicas.** El límite por dirección no detiene un ataque distribuido desde muchas direcciones | Antes de publicar las rutas en internet: protección volumétrica en la pasarela o el WAF de la entidad |
| **Avisos con entrega al menos una vez.** Si un receptor procesa un aviso pero tarda más que la espera, lo recibirá de nuevo (E6.1). El `jti` es estable para que lo descarte | En la guía de integración de los terceros: pedir que descarten avisos repetidos por `jti` |

## 9. Anexos

### 9.1 Comandos para reproducir

Desde la raíz del repositorio, con `.env`, `of-api/.env` y `e2e/.env` preparados como indican los README:

```bash
# Pruebas de la API (con la pila detenida y la base de desarrollo arriba)
cd of-api && docker compose up -d postgres && npm run prisma:migrate && npm run typecheck && npm test
docker compose stop && cd ..

# Pila con los ajustes de estrés y receptor de avisos
docker compose -f docker-compose.yml -f e2e/stress/docker-compose.stress.yml up -d --build
cd e2e && npm ci && npm run -s receiver:up

# Escenarios, en el orden de la corrida (la corrida final sobre el código definitivo repite setup, e1, e7 y e6)
npm run -s stress -- setup
npm run -s stress -- e1
npm run -s stress -- e2
npm run -s stress -- e3
npm run -s stress -- e4
npm run -s stress -- e7
npm run -s stress -- e6
npm run -s stress -- e5
npm run -s stress -- logs

# Al terminar
npm run -s receiver:down
cd .. && docker compose -f docker-compose.yml -f e2e/stress/docker-compose.stress.yml stop
```

Variables opcionales: `STRESS_THIRD_PARTIES` y `STRESS_CONSENTS_PER_THIRD_PARTY` (preparación), `STRESS_E1_LEVELS` y `STRESS_E1_SECONDS`, `STRESS_E2_SECONDS`, `STRESS_E3_APPROVALS`, `STRESS_E4_CONCURRENCY` y `STRESS_E4_TARGET`, `STRESS_E6_PARTS` (`receiver`, `postgres`, `source`), `STRESS_E7_ROUNDS` y `STRESS_E7_WORKERS`. E5 y E6 recrean el contenedor de la API con la configuración que necesitan y lo devuelven a la de estrés al terminar. El estado de la corrida (terceros, llaves y tokens) se guarda en `e2e/.local/stress-state.json`, fuera de git y legible solo por su dueño; los logs muestran los tokens como máximo con un prefijo.

### 9.2 Dónde está cada log

Todos en `docs/evidencias/`, con su fila en `INDICE.md`:

| Log | Contenido |
|---|---|
| `2026-11-30_of-api_bloque-5b.log` | Suite completa de la API: 336 de 336 |
| `2026-11-30_of-api_bloque-5b_mutacion.log` | Mutaciones M1 a M5 del bloque |
| `2026-11-30_stress_pila.log` | Construcción y arranque de la pila con los ajustes de estrés |
| `2026-11-30_stress_preparacion.log` | 5 terceros y 100 consentimientos por el flujo real |
| `2026-11-30_stress_e1.log` a `2026-11-30_stress_e7.log` | Un log por escenario |
| `2026-11-30_stress_e7_antes-de-corregir.log` | E7 con el código de partida, que mostró el defecto H1 |
| `2026-11-30_stress_registros.log` | Barrido del registro técnico de la API |
| `2026-11-30_of-api_bloque-5f.log` | Suite completa de la API tras el bloque 5f: 345 de 345 |
| `2026-11-30_of-api_bloque-5f_mutacion.log` | Mutaciones M1 a M5 del bloque 5f |
| `2026-11-30_stack_bloque-5f_docker.log` | Pila de demostración desde un volumen nuevo, con la semilla |
| `2026-11-30_e2e_recorrido_final-5f.log`, `2026-11-30_e2e_navegador_final-5f.log` | Recorrido y navegador sobre el código final |
| `2026-11-30_stack_bloque-5f_registro-ip.log` | Barrido de la dirección del cliente en el registro técnico de la pila |
| `2026-11-30_stack_final_docker.log`, `2026-11-30_e2e_recorrido_final.log`, `2026-11-30_e2e_navegador_final.log`, `2026-11-30_stack_final_registro-ip.log` | Pila desde un volumen limpio, recorrido, navegador y barrido sobre `abf83a0` |
| `2026-11-30_stress_pila_final.log`, `2026-11-30_stress_preparacion_final.log`, `2026-11-30_stress_e1_final.log`, `2026-11-30_stress_e7_final.log` | Repetición de la preparación, E1 y E7 sobre `abf83a0` |
| `2026-11-30_stress_e6_final.log` | E6 sobre `abf83a0`: la corrida que encontró H6 |
| `2026-11-30_stress_e6_final_diagnostico.log` | Repetición de E6.2 con el registro de la API, que identifica el error de H6 |
| `2026-11-30_of-api_h6.log`, `2026-11-30_of-api_h6_mutacion.log` | Suite de la API con la corrección H6 (356 de 356) y su mutación |
| `2026-11-30_stack_final2_docker.log`, `2026-11-30_e2e_recorrido_final2.log`, `2026-11-30_e2e_navegador_final2.log`, `2026-11-30_stack_final2_registro-ip.log` | **Código definitivo (`402c047`):** pila desde un volumen limpio, recorrido, navegador y barrido |
| `2026-11-30_stress_pila_final2.log`, `2026-11-30_stress_preparacion_final2.log`, `2026-11-30_stress_e1_final2.log`, `2026-11-30_stress_e6_final2.log`, `2026-11-30_stress_e7_final2.log` | **Código definitivo:** pila de estrés, preparación, E1, E6 y E7 |
| `2026-11-30_of-api_final.log`, `2026-11-30_of-portal_final.log` | **Código definitivo:** suites de la API (356 de 356) y del portal (30 de 30 y compilación) |
