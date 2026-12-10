import { createContext, useContext } from "react";
import type { AdminApi, AdminSession } from "../../api/admin";
import type { ThirdParty } from "../../api/types";

export interface AdminContextValue {
  api: AdminApi;
  session: AdminSession;
  thirdParties: ThirdParty[];
  refreshThirdParties(): void;
  logout(): void;
}

export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue {
  const value = useContext(AdminContext);
  if (!value) throw new Error("useAdmin must be used inside the admin area");
  return value;
}

export function useThirdPartyName(): (id: string | null | undefined) => string {
  const { thirdParties } = useAdmin();
  const names = new Map(thirdParties.map((thirdParty) => [thirdParty.id, thirdParty.legal_name]));
  return (id) => (id ? (names.get(id) ?? id) : "");
}
