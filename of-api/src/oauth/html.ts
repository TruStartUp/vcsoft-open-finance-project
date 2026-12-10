import type { Response } from "express";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

const STYLE = `:root{color-scheme:light;--ink:#1a1a1a;--muted:#4a4a4a;--line:#c8c8c8;--accent:#0b4f9c;--danger:#a4001d;--ok:#1d6b2c;--focus:#b36b00;--bg:#fff;--surface:#fff;--on-accent:#fff;--notice-bg:#f2f6fb;--error-bg:#fbf0f2;--success-bg:#eef7f0}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--ink:#e4e7eb;--muted:#a7afb9;--line:#3a414c;--accent:#8ab4f8;--danger:#f28b82;--ok:#81c995;--focus:#f2a900;--bg:#14171c;--surface:#1b1f26;--on-accent:#10141a;--notice-bg:#172233;--error-bg:#2b1b1f;--success-bg:#17271d}}
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--bg);max-width:40rem;margin:0 auto;padding:1.5rem 1rem;line-height:1.55;font-size:1.0625rem}
h1{font-size:1.5rem;line-height:1.25;margin:.5rem 0 1rem}h2{font-size:1.15rem;margin:1.5rem 0 .5rem}
label{display:block;font-weight:600;margin:.75rem 0 .25rem}
input,select{display:block;width:100%;padding:.55rem;font:inherit;color:var(--ink);background:var(--surface);border:1px solid var(--muted);border-radius:.35rem}
button{font:inherit;font-weight:600;padding:.7rem 1rem;border-radius:.35rem;border:2px solid var(--accent);background:var(--accent);color:var(--on-accent);cursor:pointer;width:100%;margin:.4rem 0}
button.secondary{background:var(--surface);color:var(--accent)}
button.danger{background:var(--surface);color:var(--danger);border-color:var(--danger);width:auto}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.notice{border-left:4px solid var(--accent);padding:.5rem .75rem;background:var(--notice-bg)}
.error{border-left:4px solid var(--danger);padding:.5rem .75rem;background:var(--error-bg);color:var(--danger)}
.success{border-left:4px solid var(--ok);padding:.5rem .75rem;background:var(--success-bg);color:var(--ok)}
.muted{color:var(--muted);font-size:.95rem}
dl{margin:0}dt{font-weight:700;margin-top:.9rem}dd{margin:.15rem 0 0}
ul{padding-left:1.25rem}
.card{border:1px solid var(--line);border-radius:.5rem;padding:1rem;margin:1rem 0}
.status{display:inline-block;font-weight:700;font-size:.9rem;padding:.1rem .5rem;border-radius:1rem;border:1px solid currentColor}
.actions{display:grid;gap:.25rem;margin-top:1.5rem}
.inline{display:inline}`;

export const HTML_SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  "Cache-Control": "no-store",
} as const;

export function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

export function sendPage(res: Response, title: string, body: string, status = 200): void {
  res.status(status).set(HTML_SECURITY_HEADERS).type("html").send(page(title, body));
}
