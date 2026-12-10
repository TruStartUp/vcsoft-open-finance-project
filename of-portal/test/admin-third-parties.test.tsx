import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ADMIN_TOKEN, mockApi, renderApp, thirdParty, type RecordedCall } from "./helpers";

const PENDING = thirdParty();
const ENABLED = thirdParty({
  id: "0196f000-0000-7000-8000-000000000002",
  legal_name: "Fintech Habilitada S.A.S.",
  tax_id: "900000001-5",
  status: "enabled",
});

function routes() {
  const state = new Map<string, Record<string, unknown>>([
    [PENDING.id, { ...PENDING }],
    [ENABLED.id, { ...ENABLED }],
  ]);
  const transitions: Record<string, string> = { enable: "enabled", suspend: "suspended", revoke: "revoked" };
  return {
    "GET /admin/third-parties": ({ query }: RecordedCall) => ({
      body: { data: [...state.values()].filter((item) => !query.get("status") || item.status === query.get("status")) },
    }),
    [`GET /admin/third-parties/${PENDING.id}`]: () => ({ body: state.get(PENDING.id) }),
    [`GET /admin/third-parties/${ENABLED.id}`]: () => ({ body: state.get(ENABLED.id) }),
    ...Object.fromEntries(
      [PENDING.id, ENABLED.id].flatMap((id) =>
        Object.keys(transitions).map((action) => [
          `POST /admin/third-parties/${id}/${action}`,
          ({ body }: RecordedCall) => {
            const current = state.get(id)!;
            const next = { ...current, status: transitions[action], status_reason: (body as { reason?: string }).reason ?? null };
            state.set(id, next);
            return { body: next };
          },
        ]),
      ),
    ),
  };
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Token de administración/), ADMIN_TOKEN);
  await user.type(screen.getByLabelText(/Funcionario/), "officer.1");
  await user.click(screen.getByRole("button", { name: "Ingresar" }));
}

describe("third-party lifecycle", () => {
  it("lists the pending third parties by default", async () => {
    const { calls } = mockApi(routes());
    const user = userEvent.setup();
    renderApp("/admin");
    await signIn(user);
    const table = await screen.findByRole("table", { name: /Pendientes/ });
    expect(within(table).getByRole("link", { name: PENDING.legal_name })).toBeInTheDocument();
    expect(within(table).queryByText(ENABLED.legal_name)).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === "/admin/third-parties" && call.query.get("status") === "pending")).toBe(true);
  });

  it("enables a pending third party with the admin token and the officer", async () => {
    const { calls } = mockApi(routes());
    const user = userEvent.setup();
    renderApp("/admin");
    await signIn(user);
    await user.click(await screen.findByRole("link", { name: PENDING.legal_name }));
    await screen.findByRole("heading", { name: PENDING.legal_name, level: 1 });
    expect(screen.queryByRole("button", { name: "Suspender" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Habilitar" }));
    await user.type(screen.getByLabelText(/Motivo/), "Documentación verificada");
    await user.click(screen.getByRole("button", { name: "Confirmar: habilitar" }));

    expect(await screen.findByText("El tercero quedó habilitado.")).toBeInTheDocument();
    const call = calls.find((item) => item.method === "POST")!;
    expect(call.path).toBe(`/admin/third-parties/${PENDING.id}/enable`);
    expect(call.headers.get("authorization")).toBe(`Bearer ${ADMIN_TOKEN}`);
    expect(call.headers.get("x-admin-actor")).toBe("officer.1");
    expect(call.body).toEqual({ reason: "Documentación verificada" });
    expect(screen.getByRole("button", { name: "Suspender" })).toBeInTheDocument();
  });

  it("requires a reason to suspend and to revoke, then sends it", async () => {
    const { calls } = mockApi(routes());
    const user = userEvent.setup();
    renderApp("/admin/terceros");
    await signIn(user);
    await user.selectOptions(await screen.findByLabelText("Estado"), "enabled");
    await user.click(await screen.findByRole("link", { name: ENABLED.legal_name }));
    await screen.findByRole("heading", { name: ENABLED.legal_name, level: 1 });

    await user.click(screen.getByRole("button", { name: "Suspender" }));
    await user.click(screen.getByRole("button", { name: "Confirmar: suspender" }));
    expect(screen.getByLabelText(/Motivo/)).toHaveAccessibleDescription(/Escribe el motivo/);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);

    await user.type(screen.getByLabelText(/Motivo/), "Incidente de seguridad en revisión");
    await user.click(screen.getByRole("button", { name: "Confirmar: suspender" }));
    expect(await screen.findByText(/El tercero quedó suspendido/)).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST").map((call) => [call.path, call.body])).toEqual([
      [`/admin/third-parties/${ENABLED.id}/suspend`, { reason: "Incidente de seguridad en revisión" }],
    ]);

    await user.click(screen.getByRole("button", { name: "Revocar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar: revocar" }));
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    await user.type(screen.getByLabelText(/Motivo/), "Incumplimiento confirmado");
    await user.click(screen.getByRole("button", { name: "Confirmar: revocar" }));
    expect(await screen.findByText(/El tercero quedó revocado/)).toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST").at(-1)).toMatchObject({
      path: `/admin/third-parties/${ENABLED.id}/revoke`,
      body: { reason: "Incumplimiento confirmado" },
    });
    expect(screen.getByText("Un tercero revocado no admite más cambios de estado.")).toBeInTheDocument();
  });

  it("shows the API refusal of a lifecycle change", async () => {
    mockApi({
      ...routes(),
      [`POST /admin/third-parties/${PENDING.id}/enable`]: {
        status: 409,
        body: { error: "invalid_status_transition", error_description: "A revoked third party cannot become enabled" },
      },
    });
    const user = userEvent.setup();
    renderApp("/admin");
    await signIn(user);
    await user.click(await screen.findByRole("link", { name: PENDING.legal_name }));
    await user.click(await screen.findByRole("button", { name: "Habilitar" }));
    await user.click(screen.getByRole("button", { name: "Confirmar: habilitar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A revoked third party cannot become enabled (invalid_status_transition)");
  });
});
