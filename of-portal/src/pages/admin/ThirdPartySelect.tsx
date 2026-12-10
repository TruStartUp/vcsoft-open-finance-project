import { SelectField } from "../../components/Field";
import { useAdmin } from "./context";

export function ThirdPartySelect({ value, onChange }: { value: string; onChange(value: string): void }) {
  const { thirdParties } = useAdmin();
  return (
    <SelectField
      label="Tercero"
      name="third_party_id"
      value={value}
      onChange={onChange}
      options={[{ value: "", label: "Todos" }, ...thirdParties.map((thirdParty) => ({ value: thirdParty.id, label: thirdParty.legal_name }))]}
    />
  );
}
