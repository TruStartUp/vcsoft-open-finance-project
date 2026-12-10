import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { expect } from "vitest";
import { parse } from "yaml";
import { OPENAPI_FILE } from "../../src/api-docs.js";

export type OpenApiDocument = {
  paths: Record<string, Record<string, Record<string, any>>>;
  components: Record<string, Record<string, any>>;
  webhooks?: Record<string, unknown>;
  [key: string]: unknown;
};

export const spec = parse(readFileSync(OPENAPI_FILE, "utf8")) as OpenApiDocument;

const SPEC_ID = "https://openapi.test/spec.json";
const HTTP_METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];

function rebase(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(rebase);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, key === "$ref" && typeof inner === "string" && inner.startsWith("#/") ? `${SPEC_ID}${inner}` : rebase(inner)]),
    );
  }
  return value;
}

const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema({ $id: SPEC_ID, components: rebase({ schemas: spec.components.schemas }) });
let compiled = 0;

export function operations(): { method: string; path: string; operation: Record<string, any> }[] {
  return Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => HTTP_METHODS.includes(method))
      .map(([method, operation]) => ({ method: method.toUpperCase(), path, operation })),
  );
}

function resolve(node: Record<string, any>): Record<string, any> {
  if (typeof node.$ref !== "string") return node;
  const [, kind, name] = /^#\/components\/(\w+)\/(.+)$/.exec(node.$ref)!;
  return spec.components[kind!]![name!];
}

export function expectConforms(method: string, path: string, status: number, body: unknown): void {
  const operation = spec.paths[path]?.[method.toLowerCase()];
  expect(operation, `${method} ${path} is documented`).toBeDefined();
  const response = operation!.responses?.[String(status)];
  expect(response, `${method} ${path} documents ${status}`).toBeDefined();
  const schema = resolve(response).content?.["application/json"]?.schema;
  expect(schema, `${method} ${path} ${status} has a JSON schema`).toBeDefined();
  const validate = ajv.compile({ $id: `${SPEC_ID}/response/${compiled++}`, ...(rebase(schema) as object) });
  const valid = validate(body);
  expect(valid ? [] : validate.errors, `${method} ${path} ${status} matches the documented schema`).toEqual([]);
}
