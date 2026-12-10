import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { API, mockApi, renderApp } from "./helpers";

describe("public pages", () => {
  it("lists the sandbox test consumers from the simulated source", async () => {
    mockApi({
      "GET /sandbox/consumers": {
        body: {
          data_source: "simulated",
          data: [
            { document_type: "CC", document_number: "1012345678", given_names: "Ana María", family_names: "Rojas Pérez", city: "Medellín", consumer_loans: 2, deposit_accounts: 1 },
          ],
        },
      },
    });
    renderApp("/entorno-de-pruebas");
    const table = await screen.findByRole("table");
    expect(within(table).getByText("1012345678")).toBeInTheDocument();
    expect(within(table).getByText("Cédula de ciudadanía")).toBeInTheDocument();
    expect(within(table).getByText("Ana María Rojas Pérez")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "«Mis autorizaciones»" })).toHaveAttribute("href", `${API}/consumer/authorizations`);
  });

  it("explains when the deployment has no simulated source", async () => {
    mockApi({ "GET /sandbox/consumers": { status: 404, body: { error: "sandbox_not_available", error_description: "Not available" } } });
    renderApp("/entorno-de-pruebas");
    expect(await screen.findByRole("alert")).toHaveTextContent("no usa la fuente simulada");
  });

  it("links the browsable specification and the consumer panel of the API without duplicating them", async () => {
    mockApi({});
    const user = userEvent.setup();
    renderApp("/");
    expect(screen.getByRole("link", { name: "Especificación" })).toHaveAttribute("href", `${API}/api/docs`);
    await user.click(screen.getByRole("link", { name: "Consumidores" }));
    expect(screen.getByRole("link", { name: "Ir a «Mis autorizaciones»" })).toHaveAttribute("href", `${API}/consumer/authorizations`);
    expect(window.location.pathname).toBe("/consumidores");
  });

  it("renders the integration guide with examples that point to the configured API", async () => {
    mockApi({});
    renderApp("/guia");
    expect(screen.getByRole("heading", { name: "Guía de integración paso a paso" })).toBeInTheDocument();
    for (const name of ["4. Solicitud de autorización (PAR y PKCE)", "10. Notificaciones firmadas", "11. Autogestión de la aplicación"]) {
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    const text = document.body.textContent ?? "";
    expect(text).toContain("${issuer}/request");
    expect(text).toContain(`const issuer = "${API}/oauth"`);
    expect(text).toContain(`${API}/open-finance/notifications/jwks`);
    expect(text).toContain('clientCredentials("applications")');
    const notices = screen.getByRole("region", { name: "10. Notificaciones firmadas" }).textContent ?? "";
    for (const code of ["authorization_code_replay", "refresh_token_replay", "revoked_by_entity"]) expect(notices).toContain(code);
    expect(notices).toContain("token de refresco ya rotado (refresh_token_replay)");
    expect(text).not.toContain("—");
  });

  it("shows a not found page for unknown paths", () => {
    mockApi({});
    renderApp("/no-existe");
    expect(screen.getByRole("heading", { name: "Página no encontrada" })).toBeInTheDocument();
  });
});
