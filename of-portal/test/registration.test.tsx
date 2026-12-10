import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { mockApi, renderApp, thirdParty } from "./helpers";

const JWKS = '{"keys":[{"kty":"EC","crv":"P-256","x":"f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU","y":"x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0","kid":"key-1","alg":"ES256","use":"sig"}]}';

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/Razón social/), "Fintech Ejemplo S.A.S.");
  await user.type(screen.getByLabelText(/^NIT/), "900123456-8");
  await user.type(screen.getByLabelText(/Correo de contacto/), "integraciones@fintech.example");
  await user.type(screen.getByLabelText(/Nombre de la aplicación/), "Comparador de créditos");
  await user.type(screen.getByLabelText(/URI de redirección/), "https://fintech.example/callback");
  await user.click(screen.getByLabelText(/^JWKS/));
  await user.paste(JWKS);
  await user.type(screen.getByLabelText(/URI de notificaciones/), "https://fintech.example/events");
}

describe("enablement request form", () => {
  it("validates every field before sending anything", async () => {
    const { calls } = mockApi({});
    const user = userEvent.setup();
    renderApp("/solicitud");

    await user.type(screen.getByLabelText(/^NIT/), "900123456-7");
    await user.type(screen.getByLabelText(/URI de redirección/), "http://fintech.example/callback");
    await user.click(screen.getByLabelText(/^JWKS/));
    await user.paste('{"keys":[{"kty":"EC","d":"private"}]}');
    await user.click(screen.getByRole("button", { name: "Enviar solicitud" }));

    const summary = screen.getByRole("alert");
    expect(within(summary).getByText(/El dígito de verificación no corresponde al NIT/)).toBeInTheDocument();
    expect(within(summary).getByText(/Escribe la razón social/)).toBeInTheDocument();
    expect(within(summary).getByText(/Escribe un correo electrónico válido/)).toBeInTheDocument();
    expect(within(summary).getByText(/URL https absoluta/)).toBeInTheDocument();
    expect(within(summary).getByText(/material privado/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^NIT/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/^NIT/)).toHaveAccessibleDescription(/dígito de verificación no corresponde/);
    expect(calls).toEqual([]);
  });

  it("rejects malformed JWKS JSON and requires the JWKS URI when that option is chosen", async () => {
    const { calls } = mockApi({});
    const user = userEvent.setup();
    renderApp("/solicitud");
    await user.click(screen.getByLabelText(/^JWKS/));
    await user.paste("{not json");
    await user.click(screen.getByRole("button", { name: "Enviar solicitud" }));
    expect(screen.getByLabelText(/^JWKS/)).toHaveAccessibleDescription(/no es un JSON válido/);

    await user.click(screen.getByLabelText("Indicar la URI donde publico mi JWKS"));
    await user.click(screen.getByRole("button", { name: "Enviar solicitud" }));
    expect(screen.getByLabelText(/URI del JWKS/)).toHaveAccessibleDescription(/URL https donde publicas tu JWKS/);
    expect(calls).toEqual([]);
  });

  it("sends the registration and shows the pending third party and its client_id", async () => {
    const created = thirdParty({ legal_name: "Fintech Ejemplo S.A.S." });
    const { calls } = mockApi({ "POST /registry/third-parties": { status: 201, body: created } });
    const user = userEvent.setup();
    renderApp("/solicitud");
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Enviar solicitud" }));

    expect(await screen.findByRole("heading", { name: "Solicitud recibida" })).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get("authorization")).toBeNull();
    expect(calls[0]!.body).toEqual({
      legal_name: "Fintech Ejemplo S.A.S.",
      tax_id: "900123456-8",
      contact_email: "integraciones@fintech.example",
      application: {
        client_name: "Comparador de créditos",
        redirect_uris: ["https://fintech.example/callback"],
        grant_types: ["authorization_code", "refresh_token", "client_credentials"],
        jwks: JSON.parse(JWKS),
        notification_uri: "https://fintech.example/events",
      },
    });
    expect(screen.getByText("client-abc")).toBeInTheDocument();
    expect(screen.getByText(created.id)).toBeInTheDocument();
    expect(screen.getAllByText(/pendiente de habilitación/i).length).toBeGreaterThan(0);
  });

  it("shows the API validation details next to the field names", async () => {
    mockApi({
      "POST /registry/third-parties": {
        status: 400,
        body: {
          error: "validation_failed",
          error_description: "The request is invalid",
          details: [{ path: "application.redirect_uris.0", message: "must be an absolute https URL" }],
        },
      },
    });
    const user = userEvent.setup();
    renderApp("/solicitud");
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Enviar solicitud" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("La API rechazó la solicitud");
    expect(alert).toHaveTextContent("URI de redirección: must be an absolute https URL");
  });

  it("explains an already registered tax id and the rate limit", async () => {
    let attempt = 0;
    mockApi({
      "POST /registry/third-parties": () =>
        ++attempt === 1
          ? { status: 409, body: { error: "third_party_already_registered", error_description: "A third party with this tax id is already registered" } }
          : {
              status: 429,
              headers: { "retry-after": "1800" },
              body: { error: "rate_limited", error_description: "Too many requests", details: { retry_after_seconds: 1800 } },
            },
    });
    const user = userEvent.setup();
    renderApp("/solicitud");
    await fillValidForm(user);
    await user.click(screen.getByRole("button", { name: "Enviar solicitud" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ya existe un tercero registrado con ese NIT");

    await user.click(screen.getByRole("button", { name: "Enviar solicitud" }));
    expect(await screen.findByText(/Intenta de nuevo en 30 minutos/)).toBeInTheDocument();
  });
});
