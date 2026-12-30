// The page a document is shown in. It is always treated as hostile, whoever wrote it.
//
// Two locks, either of which should be enough: the sandbox gives the page an origin of its own, so it can't reach the
// viewer, its storage or this server as the user. The content policy lets it load and send nothing, except pictures
// from this server's own picture address. What is left is one message channel to the viewer, which checks every
// message (see web/viewer.js).
//
// This page is empty and the same for everybody. The viewer hands it the document. So its address holds no pass that a
// script in the document could read, and opened on its own it shows nothing.
import type { DocType } from "./contract";

const THEME = `:root{color-scheme:light dark;--bg:light-dark(#fff,#14181b);--ink:light-dark(#14181b,#eef2f4);--soft:light-dark(#5b666e,#9fabb3);--line:light-dark(#dde2e5,#333c42);--panel:light-dark(#f3f5f6,#1d2327);--bad:light-dark(#b3261e,#ff9a8f)}
*{box-sizing:border-box}body{margin:0;padding:28px clamp(16px,4vw,44px);background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:break-word}`;
const MARKS = `[data-edit]{outline:0 solid transparent;border-radius:3px}[contenteditable]:hover{box-shadow:0 0 0 2px var(--line)}[contenteditable]:focus{box-shadow:0 0 0 2px #2f7de1}
[data-changed]{animation:changed 2.6s ease-out}@keyframes changed{0%,35%{background-color:color-mix(in srgb,var(--who) 34%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--who) 34%,transparent)}}
@media(prefers-reduced-motion:reduce){[data-changed]{animation-timing-function:step-end}}`;

/** What the frame may do. Also set by the viewer on the element, see SANDBOX there. */
const sandboxOf = (scripts: boolean) => (scripts ? "allow-scripts allow-forms" : "allow-scripts allow-popups allow-popups-to-escape-sandbox");

let bridgeHash: Promise<string> | undefined;
const hashOf = async (script: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)))));

export async function framePage(type: DocType, base: string, bridge: string): Promise<Response> {
  const scripts = type.data !== undefined; // documents of this type bring their own
  const policy = [
    "default-src 'none'", `script-src ${scripts ? "'unsafe-inline'" : `'sha256-${await (bridgeHash ??= hashOf(bridge))}'`}`, "style-src 'unsafe-inline'", `img-src data: ${base}/files/`, "font-src data:", "media-src data:",
    // No frame-ancestors: the page around the viewer is one of them, and there is nothing in here to protect.
    "base-uri 'none'", "form-action 'none'", "webrtc 'block'", `sandbox ${sandboxOf(scripts)}`,
  ].join("; ");
  const page = `<!doctype html>
<html lang="en" data-scripts="${scripts}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Document</title>
<style>${THEME}${scripts ? "" : MARKS}${type.css ?? ""}</style>
<script>${bridge}</script></head>
<body></body></html>`;
  return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache" } });
}
