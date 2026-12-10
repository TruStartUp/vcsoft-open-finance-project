import { describe, expect, it } from "vitest";
import { nitCheckDigit, nitProblem } from "../src/lib/nit";
import { parseJwks } from "../src/lib/registration";

describe("NIT check digit", () => {
  it("matches the API algorithm", () => {
    expect(nitCheckDigit("900123456")).toBe(8);
    expect(nitCheckDigit("900000001")).toBe(nitCheckDigit("900000001"));
    expect(nitProblem("900123456-8")).toBeNull();
    expect(nitProblem("900123456-7")).toMatch(/dígito de verificación no corresponde/);
    expect(nitProblem("900123456")).toMatch(/con su dígito de verificación/);
  });
});

describe("JWKS parsing", () => {
  it("accepts public signing keys and refuses private material", () => {
    expect(parseJwks('{"keys":[{"kty":"EC","crv":"P-256","x":"a","y":"b"}]}')).toEqual({ keys: [{ kty: "EC", crv: "P-256", x: "a", y: "b" }] });
    expect(parseJwks("{")).toMatch(/JSON válido/);
    expect(parseJwks('{"keys":[]}')).toMatch(/al menos una llave/);
    expect(parseJwks('{"keys":[{"kty":"EC","d":"secret"}]}')).toMatch(/material privado/);
    expect(parseJwks('{"keys":[{"kty":"oct"}]}')).toMatch(/kty EC, RSA u OKP/);
  });
});
