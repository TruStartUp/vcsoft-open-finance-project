import type { Request } from "express";
import { z } from "zod";
import type { CustomerDataSource } from "../data-source/index.js";
import { AppError } from "../errors.js";
import { escapeHtml } from "../oauth/html.js";

export interface LoginFormContext {
  action: string;
  csrfToken: string;
  error?: string | undefined;
}

/**
 * Extension point: how the module learns which customer is in front of the screen.
 * Both the consent screen and the "Mis autorizaciones" panel depend only on this interface.
 * The entity's channel replaces the simulated implementation (for example by verifying an
 * assertion issued by its own login) without touching either screen.
 */
export interface ConsumerAuthenticator {
  readonly kind: string;
  renderLogin(form: LoginFormContext): string;
  authenticate(req: Request): Promise<string | null>;
}

const documentForm = z.object({
  document_type: z.enum(["CC", "CE", "PA"]),
  document_number: z.string().trim().regex(/^[A-Za-z0-9]{5,12}$/),
});

export class SimulatedConsumerAuthenticator implements ConsumerAuthenticator {
  readonly kind = "simulated";

  constructor(private readonly dataSource: CustomerDataSource) {}

  renderLogin({ action, csrfToken, error }: LoginFormContext): string {
    return `<h1>Identifícate</h1>
<p class="notice">Entorno de pruebas con clientes simulados. En producción, este paso lo realiza el canal de la entidad.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="${escapeHtml(action)}">
<input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}">
<label for="document_type">Tipo de documento</label>
<select id="document_type" name="document_type"><option value="CC">Cédula de ciudadanía</option><option value="CE">Cédula de extranjería</option><option value="PA">Pasaporte</option></select>
<label for="document_number">Número de documento</label>
<input id="document_number" name="document_number" inputmode="numeric" autocomplete="off" required>
<div class="actions"><button type="submit">Continuar</button></div>
</form>`;
  }

  async authenticate(req: Request): Promise<string | null> {
    const parsed = documentForm.safeParse(req.body ?? {});
    if (!parsed.success) return null;
    const customer = await this.dataSource.findCustomerByDocument(parsed.data.document_type, parsed.data.document_number.toUpperCase());
    return customer?.id ?? null;
  }
}

export class UnconfiguredConsumerAuthenticator implements ConsumerAuthenticator {
  readonly kind = "unconfigured";

  renderLogin(): string {
    return `<h1>Identificación no disponible</h1>
<p class="error" role="alert">La autenticación del consumidor la provee el canal de la entidad y todavía no está configurada.</p>`;
  }

  authenticate(): Promise<string | null> {
    return Promise.reject(
      new AppError("consumer_authentication_not_configured", "Consumer authentication is not configured for this data source"),
    );
  }
}

export function createConsumerAuthenticator(dataSource: CustomerDataSource): ConsumerAuthenticator {
  return dataSource.kind === "simulated" ? new SimulatedConsumerAuthenticator(dataSource) : new UnconfiguredConsumerAuthenticator();
}
