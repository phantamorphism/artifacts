// The page a document is shown in. It is always treated as hostile, whoever wrote it.
//
// Two locks, either of which should be enough: the sandbox gives the page an origin of its own, so it can't reach the
// viewer, its storage or this server as the user. The content policy lets it load and send nothing, except pictures
// from this server's own picture address. What is left is one message channel to the viewer, which checks every
// message (see web/viewer.js).
//
// A content policy says nothing about WebRTC, or about looking up and connecting to a server ahead of time. Its
// directive webrtc is in the standard, but browsers ignore it. So documents that bring scripts also get a
// Connection-Allowlist, which covers all of that, frames inside the frame included. Chrome and Edge have it since 152.
// Safari and Firefox don't, so there those ways out are open to a script in a document. The other types don't get it,
// because it would stop their links too, and nothing in their documents runs.
//
// Which scripts run is up to the policy too. Our own bridge, by its fingerprint. A type's own viewer, by its address,
// which has its fingerprint in it and answers with nothing else, or by its fingerprint alone where it is in the page.
// Scripts in a document only where the type says that its documents bring some, and such a type can't have a viewer.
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

/** A type's viewer has an address that changes with it, so a browser keeps it for good and large ones are fetched once. */
const viewers = new WeakMap<NonNullable<DocType["viewer"]>, Promise<{ hash: string; file: string }>>();
function viewerOf({ viewer }: DocType) {
  if (!viewer) return null;
  if (!viewers.has(viewer)) viewers.set(viewer, hashOf(viewer.script).then((hash) => ({ hash, file: `${hash.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.js` })));
  return viewers.get(viewer)!;
}
/**
 * The same script inside the page. What would end a script there, or begin a comment around its end, is written in a way that
 * means the same in a string, a template, an expression and a comment. It takes itself out, because the page is the viewer's to fill.
 */
const inlined = new WeakMap<NonNullable<DocType["viewer"]>, Promise<{ hash: string; text: string }>>();
function inlineOf({ viewer }: DocType) {
  if (!viewer) return null;
  if (!inlined.has(viewer)) {
    const text = `document.currentScript?.remove();\n${viewer.script.replace(/\r\n?/g, "\n").replace(/<(?=!--|\/script)/gi, "\\x3c")}`;
    inlined.set(viewer, hashOf(text).then((hash) => ({ hash, text })));
  }
  return inlined.get(viewer)!;
}
export async function viewerScript(type: DocType, file: string): Promise<Response> {
  if ((await viewerOf(type))?.file !== file) return new Response("Not found", { status: 404 });
  // The frame has no origin, so to it this server is another website. Without the first header it couldn't check the fingerprint, nor say what went wrong in the script.
  return new Response(type.viewer!.script, { headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "public, max-age=31536000, immutable" } });
}

let bridgeHash: Promise<string> | undefined;
const hashOf = async (script: string) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)))));

export async function framePage(type: DocType, base: string, bridge: string, inline = false): Promise<Response> {
  const scripts = type.data !== undefined; // documents of this type bring their own
  const viewer = inline ? null : await viewerOf(type), inside = inline ? await inlineOf(type) : null;
  const policy = [
    "default-src 'none'", `script-src ${scripts ? "'unsafe-inline'" : `'sha256-${await (bridgeHash ??= hashOf(bridge))}'${viewer ? ` ${base}/frame/${type.name}/${viewer.file}` : inside ? ` 'sha256-${inside.hash}'` : ""}`}`, "style-src 'unsafe-inline'", `img-src data: ${base}/files/`, "font-src data:", "media-src data:",
    // No frame-ancestors: the page around the viewer is one of them, and there is nothing in here to protect.
    "base-uri 'none'", "form-action 'none'", "webrtc 'block'", // for the day that a browser knows it
    `sandbox ${sandboxOf(scripts)}`,
  ].join("; ");
  const page = `<!doctype html>
<html lang="en" data-scripts="${scripts}"${viewer || inside ? " data-viewer" : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Document</title>
<style>${THEME}${scripts ? "" : MARKS}${type.css ?? ""}</style>
<script>${bridge}</script>${viewer ? `\n<script defer src="${type.name}/${viewer.file}" integrity="sha256-${viewer.hash}" crossorigin="anonymous"></script>` : ""}</head>
<body>${inside ? `<script>${inside.text}</script>` : ""}</body></html>`;
  // Only pictures, no redirects. Leaving out webrtc means that it is blocked.
  const connections = scripts ? { "connection-allowlist": `("${base}/files/*")` } : null;
  return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": policy, ...connections, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache" } });
}
