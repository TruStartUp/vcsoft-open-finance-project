import { describe, expect, it, vi } from "vitest";
import { PortalConfigError, loadPortalConfig, normalizeApiBaseUrl } from "../src/config";

describe("portal configuration", () => {
  it("accepts only absolute http(s) API URLs and drops trailing slashes", () => {
    expect(normalizeApiBaseUrl("https://api.example/")).toBe("https://api.example");
    expect(normalizeApiBaseUrl("http://localhost:3070")).toBe("http://localhost:3070");
    for (const value of ["", "ftp://api.example", "javascript:alert(1)", "/relative", undefined]) {
      expect(() => normalizeApiBaseUrl(value)).toThrow(PortalConfigError);
    }
  });

  it("prefers the runtime config.json and falls back to the build-time URL", async () => {
    const runtime = vi.fn(async () => new Response(JSON.stringify({ apiBaseUrl: "https://runtime.example" }), { headers: { "content-type": "application/json" } }));
    expect(await loadPortalConfig(runtime as unknown as typeof fetch, "http://build.example")).toEqual({ apiBaseUrl: "https://runtime.example" });
    expect(runtime).toHaveBeenCalledWith("/config.json", { cache: "no-store" });

    const missing = vi.fn(async () => new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } }));
    expect(await loadPortalConfig(missing as unknown as typeof fetch, "http://build.example")).toEqual({ apiBaseUrl: "http://build.example" });

    const broken = vi.fn(async () => new Response(JSON.stringify({ apiBaseUrl: "file:///etc" }), { headers: { "content-type": "application/json" } }));
    await expect(loadPortalConfig(broken as unknown as typeof fetch, "http://build.example")).rejects.toThrow(PortalConfigError);
  });
});
