import { REPO_DIR } from "./config.js";

export class CheckFailed extends Error {
  override name = "CheckFailed";
}

export function short(secret: unknown, visible = 8): string {
  const value = String(secret ?? "");
  return value.length <= visible ? "<redacted>" : `${value.slice(0, visible)}... (${value.length} chars)`;
}

export function shortId(id: unknown): string {
  return String(id ?? "").slice(0, 8);
}

export class Reporter {
  checks = 0;

  constructor(private readonly write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)) {}

  line(text = ""): void {
    this.write(text.split(REPO_DIR).join("<repo>"));
  }

  heading(text: string): void {
    this.line();
    this.line(`== ${text} ==`);
  }

  step(id: string, title: string, proves: string): void {
    this.line();
    this.line(`[${id}] ${title}`);
    this.line(`      proves: ${proves}`);
  }

  info(text: string): void {
    this.line(`      . ${text}`);
  }

  check(description: string, passed: boolean, detail?: unknown): void {
    this.checks += 1;
    const suffix = detail === undefined ? "" : ` -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
    this.line(`      ${passed ? "PASS" : "FAIL"} ${description}${suffix}`);
    if (!passed) throw new CheckFailed(description);
  }

  equal(description: string, actual: unknown, expected: unknown): void {
    const same = JSON.stringify(actual) === JSON.stringify(expected);
    this.check(description, same, same ? actual : { expected, actual });
  }
}
