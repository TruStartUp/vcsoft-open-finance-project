import { useState, type FormEvent } from "react";
import { ACTOR_PATTERN, createAdminApi, type AdminSession } from "../../api/admin";
import { ApiError, describeError } from "../../api/http";
import { TextField } from "../../components/Field";
import { ErrorNotice } from "../../components/Notice";
import { useConfig } from "../../config";

export function AdminLogin({ expired, onSignedIn }: { expired: boolean; onSignedIn(session: AdminSession): void }) {
  const { apiBaseUrl } = useConfig();
  const [token, setToken] = useState("");
  const [actor, setActor] = useState("");
  const [errors, setErrors] = useState<{ token?: string; actor?: string }>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    const found: { token?: string; actor?: string } = {};
    if (!token.trim()) found.token = "Escribe el token de administración.";
    if (actor.trim() && !ACTOR_PATTERN.test(actor.trim())) found.actor = "Usa hasta 64 letras sin tildes, dígitos, punto, guion, guion bajo o @.";
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const session = { token: token.trim(), actor: actor.trim() };
    setChecking(true);
    try {
      await createAdminApi(apiBaseUrl, session, () => undefined).listThirdParties("pending");
      setToken("");
      onSignedIn(session);
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 401 ? "El token de administración no es válido." : describeError(error));
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <h1>Administración</h1>
      <p className="lead">Habilitación de terceros, consentimientos y trazabilidad, para los funcionarios de la entidad.</p>
      {expired ? <ErrorNotice>La API rechazó el token: la sesión de administración terminó. Ingresa de nuevo.</ErrorNotice> : null}
      {problem ? <ErrorNotice>{problem}</ErrorNotice> : null}
      <form onSubmit={submit} noValidate className="narrow">
        <TextField
          label="Token de administración"
          name="admin_token"
          type="password"
          value={token}
          onChange={setToken}
          error={errors.token}
          required
          autoComplete="off"
          hint="Se guarda solo en la memoria de esta pestaña. Al recargar o cerrar la página tendrás que escribirlo de nuevo."
        />
        <TextField
          label="Funcionario (opcional)"
          name="admin_actor"
          value={actor}
          onChange={setActor}
          error={errors.actor}
          autoComplete="username"
          hint="Queda registrado en el historial de cada cambio de estado."
        />
        <button type="submit" disabled={checking}>
          {checking ? "Verificando…" : "Ingresar"}
        </button>
      </form>
    </>
  );
}
