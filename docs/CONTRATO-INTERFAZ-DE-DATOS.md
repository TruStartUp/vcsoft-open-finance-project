# Contrato de la interfaz de datos

Este documento describe la interfaz por la que el módulo de finanzas abiertas obtiene los datos de los clientes y sus productos. Es la interfaz que el módulo ya implementa y usa; no define una nueva. Está escrito para el equipo de arquitectura de la entidad, que es quien decide cómo se alimentará.

## 1. Propósito y alcance

**Qué datos necesita el módulo y para qué.** El módulo entrega a terceros autorizados, con el consentimiento del consumidor, tres tipos de datos:

| Categoría de consentimiento | Datos que lee el módulo | Para qué |
|---|---|---|
| `customer_profile` | Datos básicos del cliente | Responder la consulta del perfil del cliente |
| `deposit_accounts` | Cuentas y depósitos | Responder la consulta de productos de depósito |
| `consumer_loans` | Créditos de consumo | Responder la consulta de créditos y, con la categoría `consumer_loan_portability`, entregar la información de portabilidad de un crédito |

Además, el módulo usa la interfaz para dos fines propios: reconocer que el cliente al que se refiere un consentimiento existe, y comprobar que la fuente de datos responde (verificación de salud).

**Lo que el módulo no hace.** El módulo no se conecta al core bancario ni a ningún sistema de registro de la entidad. Todo dato de clientes y productos entra por esta interfaz y por ninguna otra. El módulo no guarda copia de esos datos: los pide a la fuente en cada consulta autorizada.

**Quién construye la implementación real.** La implementación que conecta la interfaz con los sistemas de la entidad, y quién la construye, se acordará con la entidad. Este contrato fija solo lo que esa implementación debe cumplir; no compromete a ninguna de las partes a construirla.

## 2. Operaciones de la interfaz

La interfaz se llama `CustomerDataSource` y vive en `of-api/src/data-source/customer-data-source.ts`. Todas las operaciones son asíncronas. Las operaciones de consulta no modifican nada: el módulo solo lee.

Convención general: un identificador desconocido no es un error. Las búsquedas puntuales devuelven `null` y los listados devuelven una lista vacía. Solo si el sistema de origen no puede responder, la implementación debe lanzar `DataSourceUnavailableError` (sección 4.3).

| Operación | Recibe | Devuelve | Si el dato no existe |
|---|---|---|---|
| `kind` (propiedad) | nada | Texto que identifica la implementación (la simulada devuelve `"simulated"`) | No aplica |
| `findCustomer` | `customerId`: identificador del cliente | `Customer` o `null` | `null` |
| `findCustomerByDocument` | `documentType` (`CC`, `CE` o `PA`) y `documentNumber` | `Customer` o `null` | `null` |
| `listConsumerLoans` | `customerId` | `ConsumerLoan[]` | `[]` |
| `findConsumerLoan` | `customerId` y `loanId` | `ConsumerLoan` o `null` | `null` |
| `listDepositAccounts` | `customerId` | `DepositAccount[]` | `[]` |
| `checkHealth` | nada | `DataSourceHealth` | No aplica |

**Cuándo llama el módulo a cada operación.**

* `findCustomer`: al consultar el perfil del cliente (categoría `customer_profile`; si devuelve `null`, el módulo responde `customer_not_found` y registra el acceso como denegado) y cuando el servidor de autorización renueva un token de acceso con un refresh token, para resolver al cliente del consentimiento. El canje del código de autorización no la consulta: el cliente acaba de identificarse y el código ya quedó gastado, así que una fuente caída en ese momento haría que el reintento del tercero pareciera una reutilización del código.
* `findCustomerByDocument`: la usa la pantalla de identificación del consumidor que viene con el módulo. El número de documento llega ya en mayúsculas, con entre 5 y 12 caracteres alfanuméricos. Esa pantalla solo funciona con la fuente simulada; en producción la identificación del consumidor la hace el canal de la entidad por otra interfaz (`ConsumerAuthenticator`, en `of-api/src/consumer/authenticator.ts`), que queda fuera de este contrato. Una implementación real debe igualmente cumplir la operación, aunque el módulo no la invoque hoy en producción.
* `listDepositAccounts`: al consultar las cuentas y depósitos, o la vista general de productos, solo si el consentimiento incluye `deposit_accounts`.
* `listConsumerLoans`: al consultar los créditos, o la vista general de productos, solo si el consentimiento incluye `consumer_loans`.
* `findConsumerLoan`: al consultar el detalle de un crédito y al solicitar la portabilidad de un crédito. Si devuelve `null`, el módulo responde `consumer_loan_not_found` y lo registra como acceso denegado. Debe devolver `null` también cuando el crédito existe pero pertenece a otro cliente.
* `checkHealth`: cada vez que se consulta `GET /health`. Devuelve `{ ok: true }` si la fuente puede responder. Si devuelve `ok: false` o lanza cualquier error, el módulo informa `customer_data_source: "unavailable"` y responde `503`.

## 3. Modelo de datos

Los tipos están definidos en `of-api/src/data-source/customer-data-source.ts`. Las tablas siguientes reproducen esos tipos campo por campo, con los mismos nombres y en el mismo orden.

**Convenciones comunes.**

* Moneda: pesos colombianos (`COP`). Los montos se manejan con el tipo `Money` (más abajo), no como números.
* Tasas: tasas efectivas anuales expresadas en porcentaje, como texto, con punto decimal y hasta dos decimales. Por ejemplo, `"18.50"` (o `"18.5"`) significa 18,50 % efectivo anual.
* Fechas: ISO 8601, solo fecha (`AAAA-MM-DD`), sin hora ni zona horaria, y debe ser una fecha del calendario. El tipo del campo es texto; el módulo valida su formato en la frontera (sección 4.7).
* Textos con valores fijos: se escriben exactamente como aparecen en las tablas (en mayúsculas y en inglés).
* Obligatorio: el campo siempre debe estar presente. Cuando la tabla dice "puede ser `null`", el campo debe estar presente con valor `null` si no aplica, no omitido.

### 3.1 Tipos auxiliares

**`DocumentType`**: uno de `"CC"` (cédula de ciudadanía), `"CE"` (cédula de extranjería) o `"PA"` (pasaporte).

**`Money`**

| Campo | Tipo | Obligatorio | Significado |
|---|---|---|---|
| `amount` | texto | Sí | Valor en pesos como número decimal escrito con punto, con hasta dos decimales y sin ceros a la izquierda, por ejemplo `"1250000.00"` o `"1250000"`. No lleva signo, salvo en los saldos de una cuenta o depósito (sección 3.3). La fuente simulada siempre entrega dos decimales |
| `currency` | `"COP"` | Sí | Moneda. El único valor admitido es `COP` |

**`DataSourceHealth`**

| Campo | Tipo | Obligatorio | Significado |
|---|---|---|---|
| `ok` | booleano | Sí | `true` si la fuente puede responder |
| `detail` | texto | No | Descripción opcional del estado. El módulo no la usa en la respuesta de `/health` |

### 3.2 `Customer` (cliente)

| Campo | Tipo | Obligatorio | Significado |
|---|---|---|---|
| `id` | texto | Sí | Identificador estable del cliente en la fuente. Es el que el módulo guarda en los consentimientos y en el registro de accesos |
| `documentType` | `DocumentType` | Sí | Tipo de documento de identidad |
| `documentNumber` | texto | Sí | Número de documento, en mayúsculas |
| `givenNames` | texto | Sí | Nombres |
| `familyNames` | texto | Sí | Apellidos |
| `birthDate` | texto (fecha) | Sí | Fecha de nacimiento |
| `email` | texto | Sí | Correo electrónico |
| `mobilePhone` | texto | Sí | Teléfono móvil, en formato internacional (la fuente simulada usa `+57` seguido de diez dígitos) |
| `city` | texto | Sí | Ciudad de residencia |
| `department` | texto | Sí | Departamento de residencia |
| `customerSince` | texto (fecha) | Sí | Fecha desde la que es cliente de la entidad |

### 3.3 `DepositAccount` (cuenta o depósito)

| Campo | Tipo | Obligatorio | Significado |
|---|---|---|---|
| `id` | texto | Sí | Identificador estable de la cuenta o depósito |
| `customerId` | texto | Sí | `id` del cliente titular |
| `type` | `"SAVINGS"` \| `"CHECKING"` \| `"TERM_DEPOSIT"` | Sí | Cuenta de ahorros, cuenta corriente o depósito a término (CDT) |
| `productName` | texto | Sí | Nombre comercial del producto |
| `maskedNumber` | texto | Sí | Número enmascarado; solo se muestran los últimos cuatro dígitos (la fuente simulada usa `****1234`). El número completo nunca debe entregarse |
| `availableBalance` | `Money` | Sí | Saldo disponible. Puede ser negativo (por ejemplo, `"-35000.00"`) cuando la cuenta está en sobregiro |
| `ledgerBalance` | `Money` | Sí | Saldo contable. Puede ser negativo cuando la cuenta está en sobregiro |
| `balanceAsOf` | texto (fecha) | Sí | Fecha a la que corresponden los saldos |
| `annualEffectiveRate` | texto (porcentaje) o `null` | Sí, puede ser `null` | Tasa efectiva anual. `null` cuando el producto no la tiene |
| `openedAt` | texto (fecha) | Sí | Fecha de apertura |
| `maturityDate` | texto (fecha) o `null` | Sí, puede ser `null` | Fecha de vencimiento. `null` cuando el producto no vence |
| `status` | `"ACTIVE"` \| `"INACTIVE"` | Sí | Estado: activo o inactivo |

### 3.4 `ConsumerLoan` (crédito de consumo)

| Campo | Tipo | Obligatorio | Significado |
|---|---|---|---|
| `id` | texto | Sí | Identificador estable del crédito |
| `customerId` | texto | Sí | `id` del cliente titular |
| `product` | `"FREE_INVESTMENT"` \| `"PAYROLL"` \| `"VEHICLE"` | Sí | Libre inversión, libranza o vehículo |
| `productName` | texto | Sí | Nombre comercial del producto |
| `maskedNumber` | texto | Sí | Número enmascarado del crédito; solo los últimos cuatro dígitos. El número completo nunca debe entregarse |
| `originalPrincipal` | `Money` | Sí | Capital desembolsado originalmente |
| `outstandingBalance` | `Money` | Sí | Saldo pendiente a la fecha `balanceAsOf` |
| `balanceAsOf` | texto (fecha) | Sí | Fecha a la que corresponde el saldo |
| `installmentAmount` | `Money` | Sí | Valor de la cuota |
| `annualEffectiveRate` | texto (porcentaje) | Sí | Tasa efectiva anual del crédito |
| `rateType` | `"FIXED"` | Sí | Tipo de tasa. El único valor admitido hoy es `FIXED` (tasa fija) |
| `termMonths` | entero | Sí | Plazo total en meses |
| `installmentsPaid` | entero | Sí | Cuotas pagadas |
| `remainingInstallments` | entero | Sí | Cuotas pendientes |
| `disbursementDate` | texto (fecha) | Sí | Fecha de desembolso |
| `nextPaymentDate` | texto (fecha) o `null` | Sí, puede ser `null` | Fecha de la próxima cuota. `null` cuando no quedan cuotas pendientes |
| `maturityDate` | texto (fecha) | Sí | Fecha de vencimiento final del crédito |
| `status` | `"CURRENT"` \| `"PAST_DUE"` \| `"PAID_OFF"` | Sí | Al día, en mora o pagado |
| `daysPastDue` | entero | Sí | Días de mora; `0` si el crédito no está en mora |

Las relaciones entre campos que cumple la fuente simulada, y que una implementación real debería respetar porque el módulo las entrega tal cual a los terceros, son: `installmentsPaid + remainingInstallments = termMonths`; un crédito `PAID_OFF` tiene saldo `"0.00"`, cero cuotas pendientes y `nextPaymentDate` en `null`; `daysPastDue` es mayor que cero solo si `status` es `PAST_DUE`; el saldo de un depósito disponible nunca supera al contable.

### 3.5 Entidades del modelo

Estas son todas las entidades de la interfaz: `Customer`, `DepositAccount`, `ConsumerLoan` y los tipos auxiliares `Money`, `DocumentType` y `DataSourceHealth`. No hay otras. Los estados y tipos de producto que el módulo no conoce no están admitidos: si la entidad necesita un valor nuevo (por ejemplo, otro tipo de crédito), se acuerda y se agrega al tipo antes de usarlo.

## 4. Reglas y garantías que debe cumplir una implementación

### 4.1 Identidad estable

* El `id` de un cliente, de una cuenta y de un crédito debe ser estable en el tiempo: el mismo registro siempre devuelve el mismo `id`. El módulo guarda el `id` del cliente como sujeto de cada consentimiento y de cada entrada del registro de accesos, y los terceros usan los identificadores de cuentas y créditos para volver a consultarlos.
* Los `id` no deben reutilizarse para otro registro ni cambiar por reprocesos, migraciones o recargas.
* Los `id` son identificadores opacos; no deben contener el número de documento ni otro dato personal.
* La combinación (`documentType`, `documentNumber`) identifica a un único cliente.

### 4.2 Consistencia

* `listConsumerLoans`, `listDepositAccounts` y `findConsumerLoan` solo devuelven registros cuyo `customerId` coincide con el cliente consultado. `findConsumerLoan` con el crédito de otro cliente devuelve `null`.
* Lo que devuelve un listado debe coincidir con lo que devuelve la búsqueda puntual del mismo registro.
* `balanceAsOf` debe reflejar la fecha real de los saldos que se entregan.
* La implementación no debe devolver objetos compartidos que el módulo pueda alterar; la fuente simulada entrega copias.

### 4.3 Errores y disponibilidad

* Dato inexistente: `null` o lista vacía, nunca un error.
* Fuente que no puede responder (sistema caído, tiempo agotado, error interno): lanzar `DataSourceUnavailableError` (definida en el mismo archivo de la interfaz, código `data_source_unavailable`). El módulo responde al tercero `503 data_source_unavailable` con `Retry-After`, sin detalles internos, y registra el acceso como denegado con ese motivo. En la renovación de un token, el servidor de autorización responde `503 temporarily_unavailable` con la misma descripción y el refresh token sigue sirviendo para reintentar.
* La implementación debe usar `DataSourceUnavailableError` y no devolver datos parciales ni datos inventados cuando falla. Cualquier otro error que escape de la implementación se trata como error interno del módulo (`500`).
* Respuesta fuera del contrato: si lo que devuelve la implementación no cumple el modelo de la sección 3, el módulo no lo usa ni lo entrega. Responde al tercero `502 data_source_invalid_response`, sin detalles del dato, y registra el acceso como denegado con ese motivo (sección 4.7).
* `checkHealth` debe responder rápido y sin efectos secundarios. Un resultado `ok: false`, o un error, hace que `GET /health` responda `503`.

### 4.4 Tiempos de respuesta

El código no fija tiempos máximos ni reintentos para la fuente de datos: el módulo espera la respuesta de la implementación. Por eso se recomienda, y se deja como punto a acordar:

* que cada operación tenga un tiempo máximo propio dentro de la implementación (por ejemplo, unos pocos segundos) y que al agotarse lance `DataSourceUnavailableError`;
* que `checkHealth` use un tiempo máximo más corto que las demás operaciones;
* que la latencia y la capacidad esperadas se acuerden con la entidad según el volumen de consultas previsto.

### 4.5 Minimización

* El módulo pide a la fuente solo lo que el consentimiento permite: no llama a `listDepositAccounts` si el consentimiento no incluye `deposit_accounts`, ni a `listConsumerLoans` si no incluye `consumer_loans`.
* La implementación debe entregar solo los campos definidos en este contrato, sin campos adicionales, y nunca números completos de cuenta o de crédito. El módulo lo comprueba: una respuesta con campos adicionales o con un número sin enmascarar se rechaza (sección 4.7).
* El módulo no conserva los datos recibidos; la implementación no debe asumir que el módulo los almacena ni depender de ello.

### 4.6 Seguridad del canal

El código no impone el canal, porque la implementación real todavía no existe. Se recomienda, y queda a acordar con la entidad:

* comunicación cifrada (TLS) entre la implementación y los sistemas de la entidad, con autenticación mutua o credenciales propias del servicio;
* credenciales de la fuente solo en variables de entorno, nunca en el código ni en los registros;
* acceso de solo lectura y con el mínimo de permisos sobre los sistemas de la entidad;
* que la implementación no escriba en los registros del módulo datos personales de los clientes.

### 4.7 Validación en la frontera

El módulo valida todo lo que devuelve la implementación configurada antes de usarlo. La validación está en un único envoltorio alrededor de esa implementación (`ValidatedCustomerDataSource`, en `of-api/src/data-source/validated-data-source.ts`), que el módulo aplica siempre, sea cual sea la fuente; no depende de la fuente simulada.

Qué comprueba, en cada operación:

* que estén todos los campos obligatorios, que los que pueden ser `null` estén presentes, y que no haya campos que el contrato no define;
* los tipos: textos no vacíos, enteros donde el modelo pide enteros (sin decimales ni negativos en cuotas, plazos y días de mora);
* las fechas: formato `AAAA-MM-DD` y fecha válida del calendario;
* los montos: `amount` como número decimal con punto, hasta dos decimales y sin ceros a la izquierda, y `currency` igual a `COP`; sin signo, salvo los saldos de cuentas y depósitos, que pueden llevar `-`; las tasas como porcentaje escrito con punto y con hasta dos decimales;
* los valores fijos (`documentType`, `type`, `status`, `product`, `rateType`) dentro de los admitidos;
* los formatos de identificación: número de documento en mayúsculas, correo electrónico válido, teléfono con prefijo internacional y número enmascarado que no muestra más de los últimos cuatro dígitos;
* la pertenencia: que el cliente devuelto sea el consultado, que cada cuenta y crédito de un listado pertenezca al cliente consultado y que `findConsumerLoan` devuelva el crédito pedido.

Las relaciones entre campos de la sección 3.4 (por ejemplo, cuotas pagadas más pendientes igual al plazo) no se validan: son responsabilidad de la implementación.

Si una respuesta no cumple, el módulo:

* no entrega nada al tercero y responde `502 data_source_invalid_response`, un código del catálogo de errores documentado en la especificación OpenAPI;
* deja el intento en el registro de accesos como acceso denegado con el motivo `data_source_invalid_response` y la operación que falló;
* escribe en el registro técnico la operación, el campo y la regla incumplida, nunca el valor recibido, para que el operador de la entidad pueda corregir la implementación sin exponer datos personales.

`of-api/test/data-source-validation.test.ts` comprueba la validación campo por campo con una fuente de prueba que devuelve datos inválidos, comprueba que la población simulada completa la supera sin cambios y comprueba la respuesta y el registro a través de la API.

## 5. Cómo se conecta una implementación real

**Dónde vive la interfaz.**

| Archivo | Contenido |
|---|---|
| `of-api/src/data-source/customer-data-source.ts` | La interfaz `CustomerDataSource`, los tipos del modelo y `DataSourceUnavailableError` |
| `of-api/src/data-source/index.ts` | `createCustomerDataSource`, que elige la implementación según la configuración |
| `of-api/src/data-source/simulated/` | La fuente simulada, referencia de implementación |
| `of-api/src/config.ts` | La lectura y validación de la configuración |

**Cómo se selecciona.** La variable de entorno `CUSTOMER_DATA_SOURCE` es obligatoria y hoy admite un único valor, `simulated`. Para conectar una implementación real se hacen tres cambios acotados, sin tocar el resto del módulo:

1. una clase que implemente `CustomerDataSource` (con su propio valor de `kind`);
2. un nuevo valor admitido para `CUSTOMER_DATA_SOURCE`, con las variables propias de la implementación (dirección, credenciales) validadas en `of-api/src/config.ts`;
3. un caso nuevo en `createCustomerDataSource`, en `of-api/src/data-source/index.ts`.

Dos comportamientos dependen de que la fuente no sea la simulada: la pantalla de identificación incluida (`/sandbox/consumers` y el inicio de sesión por documento) solo funciona con `simulated`, y con cualquier otra fuente el módulo usa `UnconfiguredConsumerAuthenticator`, que responde `consumer_authentication_not_configured` hasta que la entidad aporte la autenticación de su canal. Eso se resuelve con la implementación de `ConsumerAuthenticator`, fuera de este contrato.

**Cómo se valida.** La fuente simulada y las pruebas existentes son la referencia de comportamiento:

* `of-api/test/simulated-source.test.ts` verifica el comportamiento esperado de la interfaz: búsquedas por identificador y por documento, `null` y listas vacías para clientes desconocidos, `null` para un crédito de otro cliente, copias independientes, y la selección por `CUSTOMER_DATA_SOURCE`.
* `of-api/test/product-data.test.ts` y `of-api/test/health.test.ts` verifican cómo el módulo usa la interfaz: las respuestas de la API de datos, el `503 data_source_unavailable` y la verificación de salud.
* `of-api/test/data-source-validation.test.ts` verifica la validación en la frontera (sección 4.7). Una implementación real cuyos datos no cumplan el modelo verá respuestas `502 data_source_invalid_response` y, en el registro técnico, el campo y la regla que incumple.

La implementación real se considera conforme cuando las comprobaciones de comportamiento de `simulated-source.test.ts` (sección de consultas, desconocidos y copias) se ejecutan también contra ella, con datos de prueba de la entidad, y cuando `GET /health` informa `customer_data_source: "ok"`. Cómo se ejecutan esas comprobaciones contra los datos de la entidad se acuerda con ella.

## 6. La fuente simulada

La implementación incluida es `SimulatedCustomerDataSource` (`of-api/src/data-source/simulated/`), con `kind` igual a `"simulated"`.

**Qué datos genera.**

* Clientes colombianos ficticios: nombres y apellidos comunes, documentos `CC` (cédula) y `CE` (cédula de extranjería) únicos, correos en el dominio `example.com`, teléfonos móviles `+57` y ciudades y departamentos reales.
* Entre cero y tres créditos de consumo por cliente, de los tres productos (libre inversión, libranza y vehículo), en estados al día, en mora y pagado, con saldos calculados por amortización francesa a partir de la tasa efectiva anual.
* Cuentas de ahorros, cuentas corrientes y CDT, con saldos disponibles y contables, estados activo e inactivo, y tasa y vencimiento en los CDT.
* Todos los montos en pesos colombianos; todas las fechas ISO 8601.

**Puede simular una fuente lenta.** `SIMULATED_SOURCE_LATENCY_MS` hace que cada consulta tarde ese tiempo, y `SIMULATED_SOURCE_TIMEOUT_MS` hace que, si la latencia alcanza ese límite, la consulta falle con `DataSourceUnavailableError` al cumplirse el límite, como se recomienda en la sección 4.4. Ambas valen 0 por defecto y sirven para las pruebas de fallos.

**Es determinista.** La misma semilla (`SIMULATED_SOURCE_SEED`) y la misma fecha de referencia (`SIMULATED_SOURCE_REFERENCE_DATE`) producen siempre exactamente los mismos datos, incluidos los identificadores. Aumentar el número de clientes (`SIMULATED_SOURCE_CUSTOMERS`, entre 1 y 10 000) conserva los clientes que ya existían. Los datos viven en memoria, se generan al iniciar y no cambian mientras el módulo está en marcha. Sus valores por defecto están en `of-api/.env.example`.

**Para qué sirve.**

* Construcción: permite desarrollar y probar el módulo completo sin acceso a los sistemas de la entidad.
* Pruebas: al ser repetible, las pruebas automáticas pueden afirmar resultados exactos.
* Entorno de pruebas: es la fuente del entorno que usan los terceros para probar su integración; `GET /sandbox/consumers` lista los clientes de prueba disponibles. Esta ruta solo existe con la fuente simulada.

Los datos simulados son ficticios y no corresponden a personas reales. La fuente simulada no debe usarse en un entorno con clientes reales.

## 7. Relación con los estándares

Este contrato es **interno**: separa el módulo de los sistemas de la entidad. No es el formato que ven los terceros.

* El formato de intercambio hacia los terceros lo da la capa de adaptación (perfiles de intercambio, `of-api/src/exchange/`). Hoy se usa un perfil base provisional que renombra y presenta los campos de este contrato para la API pública; la presentación de los datos de cara al tercero es responsabilidad de esa capa, no de la interfaz de datos. Por ejemplo, ese perfil entrega todos los montos y tasas con exactamente dos decimales (`"1000"` sale como `"1000.00"` y `"18.5"` como `"18.50"`), como promete la especificación OpenAPI; no pierde precisión porque la frontera solo admite hasta dos.
* Los estándares técnicos de finanzas abiertas de la Superintendencia Financiera de Colombia están en proyecto y todavía no han sido publicados como norma definitiva. Cuando se publiquen, se incorporarán como un nuevo perfil de intercambio en la capa de adaptación.
* Por eso este contrato no cambia cuando se publique el estándar: la implementación de la entidad no tendrá que modificarse por ese motivo. Si la norma exigiera datos que hoy el modelo no contiene, eso sí implicaría ampliar el modelo, y se haría por el control de cambios acordado.

## 8. Puntos a acordar con la entidad

* La fuente de datos concreta y quién construye la implementación real de `CustomerDataSource`.
* El mecanismo y la seguridad del canal entre el módulo y esa implementación (sección 4.6).
* Tiempos máximos de respuesta, capacidad y política de reintentos (sección 4.4).
* La frescura de los datos: con qué retraso máximo respecto de los sistemas de registro se entregan saldos y estados, y cómo se reflejan en `balanceAsOf`.
* El formato exacto de los montos, de las tasas (hoy con hasta dos decimales; si la entidad las maneja con más precisión, se acuerda cómo redondearlas o se amplía el formato en el contrato, en la validación y en la especificación OpenAPI) y de los números enmascarados, y los valores de `product` y `type` que usará la entidad si difieren de los del modelo. Como el módulo los valida (sección 4.7), cualquier diferencia acordada se refleja en el modelo y en su validación antes de conectar la fuente.
* La autenticación del consumidor en el canal de la entidad (`ConsumerAuthenticator`), que no forma parte de este contrato pero depende de la misma fuente.
* La forma de ejecutar las comprobaciones de conformidad contra la implementación real (sección 5).
