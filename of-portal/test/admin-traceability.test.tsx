import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ADMIN_TOKEN, mockApi, renderApp, thirdParty, type RecordedCall } from "./helpers";

const TP = thirdParty({ status: "enabled", legal_name: "Fintech Habilitada S.A.S." });
const CONSENT_ID = "0196f111-0000-7000-8000-000000000001";

const entry = (sequence: number) => ({
  sequence: String(sequence),
  id: `0196f222-0000-7000-8000-${String(sequence).padStart(12, "0")}`,
  occurred_at: "2026-11-17T12:00:00.000Z",
  event_type: sequence % 2 ? "data.access" : "consent.granted",
  outcome: "allowed",
  third_party_id: TP.id,
  client_id: "client-abc",
  consent_id: CONSENT_ID,
  subject_id: "cust-001",
  resource: "/open-finance/customer",
  data_categories: ["customer_profile"],
  reason: null,
  request_id: null,
  details: null,
  previous_hash: null,
  key_id: "k1",
  hash: `${String(sequence).padStart(2, "0")}${"a".repeat(62)}`,
});

const consentDetail = (status = "active") => ({
  consent_id: CONSENT_ID,
  status,
  purpose: "credit_portability_assessment",
  purpose_description: "Estudiar el traslado de tu crédito",
  data_categories: ["customer_profile", "consumer_loans"],
  valid_from: "2026-11-17T12:00:00.000Z",
  expires_at: "2027-02-15T12:00:00.000Z",
  status_changed_at: "2026-11-17T12:00:00.000Z",
  created_at: "2026-11-17T12:00:00.000Z",
  subject_id: "cust-001",
  third_party_id: TP.id,
  client_id: "client-abc",
  grant_id: "grant-1",
  authorization_details: {},
  evidence: {
    captured_at: "2026-11-17T12:00:00.000Z",
    channel: "module_web",
    terms_version: "2026-11",
    presented: {
      third_party: { legal_name: TP.legal_name, tax_id: TP.tax_id },
      application: "Comparador",
      purpose: { label: "Estudio de portabilidad de tu crédito", description: "Estudiar el traslado de tu crédito" },
      data_categories: [{ label: "Datos de identificación y contacto", description: "Nombre y documento." }],
      valid_until_text: "15 de febrero de 2027",
    },
    user_agent: "Navegador de pruebas",
    ip_address: "127.0.0.1",
  },
  status_history: [
    { from: null, to: "requested", reason: "authorization_request", actor: "third_party:client-abc", occurred_at: "2026-11-17T12:00:00.000Z" },
    { from: "requested", to: status === "revoked" ? "revoked" : "active", reason: "authorized_by_consumer", actor: "consumer", occurred_at: "2026-11-17T12:00:00.000Z" },
  ],
});

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Token de administración/), ADMIN_TOKEN);
  await user.click(screen.getByRole("button", { name: "Ingresar" }));
}

describe("access log", () => {
  it("pages through the entries and shows when the chain is intact", async () => {
    const { calls } = mockApi({
      "GET /admin/third-parties": { body: { data: [TP] } },
      "GET /admin/access-log": ({ query }: RecordedCall) =>
        query.get("after") ? { body: { data: [entry(3)], next_after: null } } : { body: { data: [entry(1), entry(2)], next_after: "2" } },
      "GET /admin/access-log/verify": { body: { intact: true, checked: 3, head: { sequence: "3", hash: "ff".repeat(32) } } },
    });
    const user = userEvent.setup();
    renderApp("/admin/accesos");
    await signIn(user);
    const table = await screen.findByRole("table", { name: /Registros en orden de secuencia/ });
    expect(within(table).getAllByText(TP.legal_name)).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Cargar más" }));
    expect(await within(table).findByText("3")).toBeInTheDocument();
    expect(calls.find((call) => call.path === "/admin/access-log" && call.query.get("after"))!.query.get("after")).toBe("2");
    expect(screen.queryByRole("button", { name: "Cargar más" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Verificar integridad" }));
    expect(await screen.findByText("La cadena está íntegra.")).toBeInTheDocument();
    expect(screen.getByText(/Se verificaron 3 registros/)).toBeInTheDocument();
    expect(screen.getByText("ff".repeat(32))).toBeInTheDocument();
  });

  it("says where a broken chain breaks", async () => {
    mockApi({
      "GET /admin/third-parties": { body: { data: [TP] } },
      "GET /admin/access-log": { body: { data: [], next_after: null } },
      "GET /admin/access-log/verify": { body: { intact: false, checked: 41, broken_at: "42", problem: "hash_mismatch", expected: null } },
    });
    const user = userEvent.setup();
    renderApp("/admin/accesos");
    await signIn(user);
    await user.click(await screen.findByRole("button", { name: "Verificar integridad" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("La cadena está rota en la secuencia 42");
    expect(alert).toHaveTextContent("el contenido del registro no corresponde a su hash");
  });

  it("tells an entry sealed with a key that is no longer configured apart from an alteration", async () => {
    mockApi({
      "GET /admin/third-parties": { body: { data: [TP] } },
      "GET /admin/access-log": { body: { data: [], next_after: null } },
      "GET /admin/access-log/verify": { body: { intact: false, checked: 41, broken_at: "42", problem: "unknown_key", expected: null, key_id: "k1" } },
    });
    const user = userEvent.setup();
    renderApp("/admin/accesos");
    await signIn(user);
    await user.click(await screen.findByRole("button", { name: "Verificar integridad" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("No se puede verificar el registro 42");
    expect(alert).toHaveTextContent("se selló con la clave k1, que ya no está configurada");
    expect(alert).not.toHaveTextContent("rota");
  });

  it("sends the filters to the API", async () => {
    const { calls } = mockApi({
      "GET /admin/third-parties": { body: { data: [TP] } },
      "GET /admin/access-log": { body: { data: [], next_after: null } },
    });
    const user = userEvent.setup();
    renderApp("/admin/accesos");
    await signIn(user);
    await screen.findByText("No hay registros con estos filtros.");
    await user.type(screen.getByLabelText(/^Evento/), "consent.revoked");
    await user.selectOptions(screen.getByLabelText("Tercero"), TP.id);
    await user.click(screen.getByRole("button", { name: "Filtrar" }));
    await screen.findByText("No hay registros con estos filtros.");
    const last = calls.filter((call) => call.path === "/admin/access-log").at(-1)!;
    expect(Object.fromEntries(last.query)).toEqual({ event_type: "consent.revoked", third_party_id: TP.id });
  });
});

describe("notifications", () => {
  it("queues a failed notification again through the retry route", async () => {
    const failed = {
      notification_id: "0196f333-0000-7000-8000-000000000001",
      consent_id: CONSENT_ID,
      client_id: "client-abc",
      consent_status: "revoked",
      reason: "revoked_by_consumer",
      occurred_at: "2026-11-17T12:00:00.000Z",
      status: "failed",
      attempts: 8,
      next_attempt_at: null,
      last_attempt_at: "2026-11-17T13:00:00.000Z",
      last_response_status: 503,
      last_error: "http_503",
      delivered_at: null,
      created_at: "2026-11-17T12:00:00.000Z",
    };
    const delivered = { ...failed, notification_id: "0196f333-0000-7000-8000-000000000002", status: "delivered", attempts: 1, last_error: null };
    const { calls } = mockApi({
      "GET /admin/third-parties": { body: { data: [TP] } },
      "GET /admin/consent-notifications": { body: { data: [failed, delivered], next_before: null } },
      [`POST /admin/consent-notifications/${failed.notification_id}/retry`]: { body: { ...failed, status: "pending", attempts: 0 } },
    });
    const user = userEvent.setup();
    renderApp("/admin/notificaciones");
    await signIn(user);
    const buttons = await screen.findAllByRole("button", { name: /Reencolar/ });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]!);
    expect(await screen.findByText("La notificación quedó en cola para un nuevo envío.")).toBeInTheDocument();
    const retry = calls.find((call) => call.method === "POST")!;
    expect(retry.path).toBe(`/admin/consent-notifications/${failed.notification_id}/retry`);
    expect(retry.headers.get("authorization")).toBe(`Bearer ${ADMIN_TOKEN}`);
    expect(screen.queryByRole("button", { name: /Reencolar/ })).not.toBeInTheDocument();
  });
});

describe("consents", () => {
  it("shows the evidence and history, and revokes with a mandatory reason", async () => {
    const { calls } = mockApi({
      "GET /admin/third-parties": { body: { data: [TP] } },
      "GET /admin/consents": { body: { data: [consentDetail()], next_before: null } },
      [`GET /admin/consents/${CONSENT_ID}`]: { body: consentDetail() },
      [`POST /admin/consents/${CONSENT_ID}/revoke`]: { body: consentDetail("revoked") },
    });
    const user = userEvent.setup();
    renderApp("/admin/consentimientos");
    await signIn(user);
    await user.click(await screen.findByRole("link", { name: CONSENT_ID }));
    expect(await screen.findByText("Lo que vio el consumidor")).toBeInTheDocument();
    expect(screen.getByText(/a través de «Comparador»/)).toBeInTheDocument();
    expect(screen.getByText("15 de febrero de 2027", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: /Cambios de estado del consentimiento/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Revocar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar revocación" }));
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    await user.type(screen.getByLabelText(/Motivo/), "Solicitud del consumidor por canal telefónico");
    await user.click(screen.getByRole("button", { name: "Confirmar revocación" }));
    expect(await screen.findByText(/El consentimiento quedó revocado/)).toBeInTheDocument();
    expect(calls.find((call) => call.method === "POST")!.body).toEqual({ reason: "Solicitud del consumidor por canal telefónico" });
    expect(screen.queryByRole("button", { name: "Revocar" })).not.toBeInTheDocument();
  });
});

describe("portability requests", () => {
  it("lists the requests with the third party name", async () => {
    mockApi({
      "GET /admin/third-parties": { body: { data: [TP] } },
      "GET /admin/portability-requests": {
        body: {
          data: [
            {
              portability_request_id: "0196f444-0000-7000-8000-000000000001",
              consent_id: CONSENT_ID,
              third_party_id: TP.id,
              subject_id: "cust-001",
              consumer_loan_id: "loan-1",
              status: "rejected",
              reason: "consumer_loan_not_eligible",
              exchange_profile: "base-0.1",
              request_id: null,
              requested_at: "2026-11-17T12:00:00.000Z",
            },
          ],
          next_before: null,
        },
      },
    });
    const user = userEvent.setup();
    renderApp("/admin/portabilidad");
    await signIn(user);
    const table = await screen.findByRole("table", { name: /Solicitudes/ });
    expect(await within(table).findByText(TP.legal_name)).toBeInTheDocument();
    expect(within(table).getByText("Rechazada")).toBeInTheDocument();
    expect(within(table).getByText("consumer_loan_not_eligible")).toBeInTheDocument();
  });
});
