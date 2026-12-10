const NIT_WEIGHTS = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

export function nitCheckDigit(nit: string): number {
  const sum = [...nit].reverse().reduce((total, digit, index) => total + Number(digit) * NIT_WEIGHTS[index]!, 0);
  const remainder = sum % 11;
  return remainder > 1 ? 11 - remainder : remainder;
}

export function nitProblem(value: string): string | null {
  const nit = value.trim();
  if (nit === "") return "Escribe el NIT.";
  if (!/^\d{9}-\d$/.test(nit)) return "Escribe el NIT con su dígito de verificación, por ejemplo 900123456-8.";
  if (nitCheckDigit(nit.slice(0, 9)) !== Number(nit.slice(10))) return "El dígito de verificación no corresponde al NIT.";
  return null;
}
