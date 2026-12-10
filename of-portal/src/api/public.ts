import { requestJson } from "./http";
import type { RegistrationInput, SandboxConsumers, ThirdPartyDetail } from "./types";

export function registerThirdParty(baseUrl: string, input: RegistrationInput): Promise<ThirdPartyDetail> {
  return requestJson<ThirdPartyDetail>(baseUrl, "/registry/third-parties", { method: "POST", body: input });
}

export function listSandboxConsumers(baseUrl: string, signal?: AbortSignal): Promise<SandboxConsumers> {
  return requestJson<SandboxConsumers>(baseUrl, "/sandbox/consumers", signal ? { signal } : {});
}
