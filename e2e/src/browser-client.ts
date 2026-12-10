interface StoredCookie {
  value: string;
  path: string;
  expiresAt: number | null;
}

/** Host-only cookie jar for a single origin, honouring Path, Max-Age and Expires. */
export class CookieJar {
  readonly #cookies = new Map<string, StoredCookie>();

  store(response: Response, requestPath: string): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";").map((part) => part.trim());
      const separator = pair!.indexOf("=");
      const name = pair!.slice(0, separator);
      const value = pair!.slice(separator + 1);
      let path = requestPath.slice(0, requestPath.lastIndexOf("/") + 1) || "/";
      let expiresAt: number | null = null;
      for (const attribute of attributes) {
        const [key, raw = ""] = attribute.split("=");
        const lower = key!.toLowerCase();
        if (lower === "path" && raw.startsWith("/")) path = raw;
        if (lower === "max-age") expiresAt = Date.now() + Number(raw) * 1000;
        if (lower === "expires" && expiresAt === null) expiresAt = Date.parse(raw);
      }
      const id = `${name}\n${path}`;
      if (value === "" || (expiresAt !== null && expiresAt <= Date.now())) this.#cookies.delete(id);
      else this.#cookies.set(id, { value, path, expiresAt });
    }
  }

  header(requestPath: string): string {
    const now = Date.now();
    return [...this.#cookies]
      .filter(([, cookie]) => (cookie.expiresAt === null || cookie.expiresAt > now) && pathMatches(requestPath, cookie.path))
      .sort(([, a], [, b]) => b.path.length - a.path.length)
      .map(([id, cookie]) => `${id.split("\n")[0]}=${cookie.value}`)
      .join("; ");
  }
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/";
}

export interface HtmlForm {
  method: string;
  action: string;
  fields: Record<string, string>;
  buttons: string[];
}

const decodeEntities = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#39);/g, (_match, entity: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[entity]!);

const attribute = (tag: string, name: string): string | undefined => {
  const match = new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag);
  return match ? decodeEntities(match[1]!) : undefined;
};

/** Reads the forms of a server-rendered page: method, action, the values a browser would submit, and button labels. */
export function parseForms(html: string): HtmlForm[] {
  return [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].map(([, formTag, body]) => {
    const fields: Record<string, string> = {};
    for (const [input] of body!.matchAll(/<input\b[^>]*>/gi)) {
      const name = attribute(input, "name");
      if (name) fields[name] = attribute(input, "value") ?? "";
    }
    for (const [, selectTag, options] of body!.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
      const name = attribute(selectTag!, "name");
      const first = /<option\b([^>]*)>/i.exec(options!);
      if (name && first) fields[name] = attribute(first[0], "value") ?? "";
    }
    const buttons = [...body!.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)].map(([, label]) => decodeEntities(label!.replace(/<[^>]+>/g, "").trim()));
    return { method: (attribute(formTag!, "method") ?? "get").toLowerCase(), action: attribute(formTag!, "action") ?? "", fields, buttons };
  });
}

export function findForm(html: string, button: string, actionPattern?: RegExp): HtmlForm {
  const form = parseForms(html).find((candidate) => candidate.buttons.includes(button) && (!actionPattern || actionPattern.test(candidate.action)));
  if (!form) throw new Error(`no form with the button "${button}" on the page`);
  return form;
}

export interface Page {
  status: number;
  url: string;
  headers: Headers;
  html: string;
  redirects: string[];
}

export type Navigation = { kind: "page"; page: Page } | { kind: "external"; location: string; redirects: string[] };

/**
 * Behaves like a browser towards one origin: keeps its cookies, follows its redirects (303 turns a
 * POST into a GET) and stops at the first redirect that leaves the origin, such as the third
 * party's redirect URI.
 */
export class ConsumerBrowser {
  readonly jar = new CookieJar();
  readonly userAgent = "Mozilla/5.0 (end-to-end walkthrough)";

  constructor(readonly origin: string) {}

  async open(url: string): Promise<Navigation> {
    return this.#follow(await this.#request("GET", new URL(url, this.origin)), []);
  }

  async submit(form: HtmlForm, values: Record<string, string> = {}): Promise<Navigation> {
    if (form.method !== "post") throw new Error(`unexpected form method ${form.method}`);
    const body = new URLSearchParams({ ...form.fields, ...values });
    return this.#follow(await this.#request("POST", new URL(form.action, this.origin), body), []);
  }

  async #follow(first: { response: Response; url: URL }, redirects: string[]): Promise<Navigation> {
    let { response, url } = first;
    for (let hops = 0; hops < 10; hops += 1) {
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        return { kind: "page", page: { status: response.status, url: url.href, headers: response.headers, html: await response.text(), redirects } };
      }
      await response.arrayBuffer();
      const next = new URL(response.headers.get("location") ?? "", url);
      redirects.push(next.origin === this.origin ? next.pathname : next.href);
      if (next.origin !== this.origin) return { kind: "external", location: next.href, redirects };
      ({ response, url } = await this.#request("GET", next));
    }
    throw new Error("too many redirects");
  }

  async #request(method: string, url: URL, body?: URLSearchParams): Promise<{ response: Response; url: URL }> {
    const headers: Record<string, string> = { "user-agent": this.userAgent, accept: "text/html" };
    const cookie = this.jar.header(url.pathname);
    if (cookie) headers.cookie = cookie;
    if (body) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      headers.origin = this.origin;
    }
    const response = await fetch(url, { method, headers, redirect: "manual", ...(body ? { body } : {}) });
    this.jar.store(response, url.pathname);
    return { response, url };
  }
}

export function expectPage(navigation: Navigation): Page {
  if (navigation.kind !== "page") throw new Error(`expected a page, got a redirect to ${navigation.location}`);
  return navigation.page;
}

export function textOf(html: string): string {
  return decodeEntities(html.replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}
