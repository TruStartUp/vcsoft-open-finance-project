import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { E2E_DIR } from "./config.js";

const STATE_FILE = join(E2E_DIR, ".local", "walkthrough-state.json");

export interface RunState {
  runId: string;
  startedAt: string;
  completed: string[];
  data: Record<string, any>;
}

/** Progress of a run, kept on disk (git-ignored, owner-only) so a failed run resumes at the step that failed. */
export class StateStore {
  constructor(readonly state: RunState) {}

  static load(fresh: boolean): StateStore {
    if (!fresh && existsSync(STATE_FILE)) return new StateStore(JSON.parse(readFileSync(STATE_FILE, "utf8")) as RunState);
    const now = new Date();
    return new StateStore({ runId: now.toISOString().replace(/[-:]/g, "").slice(0, 15), startedAt: now.toISOString(), completed: [], data: {} });
  }

  get data(): Record<string, any> {
    return this.state.data;
  }

  done(stepId: string): boolean {
    return this.state.completed.includes(stepId);
  }

  complete(stepId: string): void {
    if (!this.done(stepId)) this.state.completed.push(stepId);
    this.save();
  }

  save(): void {
    mkdirSync(dirname(STATE_FILE), { recursive: true, mode: 0o700 });
    writeFileSync(STATE_FILE, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
  }
}

export class AdminClient {
  constructor(
    private readonly apiUrl: string,
    private readonly token: string,
    private readonly actor: string,
  ) {}

  async call(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, any> }> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, "x-admin-actor": this.actor };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.apiUrl}/admin${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  get(path: string) {
    return this.call("GET", path);
  }

  post(path: string, body: unknown = {}) {
    return this.call("POST", path, body);
  }

  async accessLog(filter: Record<string, string>): Promise<Record<string, any>[]> {
    const entries: Record<string, any>[] = [];
    let after: string | null = null;
    do {
      const query = new URLSearchParams({ ...filter, limit: "200", ...(after ? { after } : {}) });
      const page = await this.get(`/access-log?${query}`);
      if (page.status !== 200) throw new Error(`access log query failed with ${page.status}`);
      entries.push(...(page.body.data as Record<string, any>[]));
      after = page.body.next_after as string | null;
    } while (after);
    return entries;
  }
}

export function docker(args: string[], options: { cwd?: string } = {}): { status: number; output: string } {
  const result = spawnSync("docker", args, { cwd: options.cwd ?? E2E_DIR, encoding: "utf8" });
  return { status: result.status ?? -1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** JSON log lines the API container wrote since a moment, parsed; other lines are skipped. */
export function apiLogLines(container: string, since: string): Record<string, any>[] {
  const { output } = docker(["logs", "--since", since, container]);
  return output.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Record<string, any>];
    } catch {
      return [];
    }
  });
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor<T>(probe: () => Promise<T | undefined>, timeoutMs: number, intervalMs = 500): Promise<{ value: T | undefined; elapsedMs: number }> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value !== undefined || Date.now() - started >= timeoutMs) return { value, elapsedMs: Date.now() - started };
    await sleep(intervalMs);
  }
}
