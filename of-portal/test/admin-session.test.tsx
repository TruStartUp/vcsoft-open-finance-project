import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ADMIN_TOKEN, mockApi, renderApp, thirdParty } from "./helpers";

function adminRoutes(token = ADMIN_TOKEN) {
  const authorized = (headers: Headers) => headers.get("authorization") === `Bearer ${token}`;
  const unauthorized = { status: 401, body: { error: "admin_token_invalid", error_description: "The admin bearer token is not valid" } };
  return {
    "GET /admin/third-parties": ({ headers }: { headers: Headers }) => (authorized(headers) ? { body: { data: [thirdParty()] } } : unauthorized),
  };
}

async function signIn(user: ReturnType<typeof userEvent.setup>, token = ADMIN_TOKEN, actor = "officer.1") {
  await user.type(screen.getByLabelText(/Token de administración/), token);
  if (actor) await user.type(screen.getByLabelText(/Funcionario/), actor);
  await user.click(screen.getByRole("button", { name: "Ingresar" }));
}

describe("admin session", () => {
  it("keeps the token only in memory: no storage, no cookie, no URL, and a remount asks again", async () => {
    const { calls } = mockApi(adminRoutes());
    const user = userEvent.setup();
    const first = renderApp("/admin");
    await signIn(user);
    expect(await screen.findByRole("heading", { name: "Terceros" })).toBeInTheDocument();
    expect(calls.at(-1)!.headers.get("x-admin-actor")).toBe("officer.1");

    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
    expect(window.location.href).not.toContain(ADMIN_TOKEN);
    expect(document.body.innerHTML).not.toContain(ADMIN_TOKEN);

    first.unmount();
    renderApp("/admin/terceros");
    expect(screen.getByLabelText(/Token de administración/)).toHaveValue("");
    expect(screen.queryByRole("heading", { name: "Terceros" })).not.toBeInTheDocument();
  });

  it("rejects an invalid token without entering", async () => {
    mockApi(adminRoutes());
    const user = userEvent.setup();
    renderApp("/admin");
    await signIn(user, "wrong-token");
    expect(await screen.findByRole("alert")).toHaveTextContent("El token de administración no es válido.");
    expect(screen.queryByRole("heading", { name: "Terceros" })).not.toBeInTheDocument();
  });

  it("forgets the token when the officer signs out", async () => {
    const { calls } = mockApi(adminRoutes());
    const user = userEvent.setup();
    renderApp("/admin");
    await signIn(user);
    await screen.findByRole("heading", { name: "Terceros" });
    await user.click(screen.getByRole("button", { name: "Cerrar sesión" }));
    expect(screen.getByLabelText(/Token de administración/)).toHaveValue("");
    const before = calls.length;
    await user.click(screen.getByRole("link", { name: "Administración" }));
    expect(calls.length).toBe(before);
  });

  it("goes back to the sign-in form when the API answers 401", async () => {
    let valid = true;
    mockApi({
      "GET /admin/third-parties": () =>
        valid ? { body: { data: [thirdParty()] } } : { status: 401, body: { error: "admin_token_invalid", error_description: "The admin bearer token is not valid" } },
      "GET /admin/consents": { status: 401, body: { error: "admin_token_invalid", error_description: "The admin bearer token is not valid" } },
    });
    const user = userEvent.setup();
    renderApp("/admin");
    await signIn(user);
    await screen.findByRole("heading", { name: "Terceros" });
    valid = false;
    await user.click(screen.getByRole("link", { name: "Consentimientos" }));
    expect(await screen.findByText(/la sesión de administración terminó/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Token de administración/)).toBeInTheDocument();
  });

  it("validates the officer name before calling the API", async () => {
    const { calls } = mockApi(adminRoutes());
    const user = userEvent.setup();
    renderApp("/admin");
    await signIn(user, ADMIN_TOKEN, "nombre con espacios");
    expect(screen.getByLabelText(/Funcionario/)).toHaveAttribute("aria-invalid", "true");
    expect(calls).toEqual([]);
  });
});
