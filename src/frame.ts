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

/**
 * The colors, letters and measures of a document. They are the viewer's, which follow Palette's tokens and Radix Themes, and a type
 * uses them by these names. The letters come from the viewer, see web/bridge.js. --room is what the viewer lays over the page's end.
 */
const THEME = `:root{color-scheme:light dark;--bg:light-dark(#fff,#1c1c1a);--ink:light-dark(#21201c,#eeeeec);--soft:light-dark(#5f5f5a,#b5b3ad);--faint:light-dark(#696863,#9b9992);--mark:light-dark(#8d8d86,#7c7b74);--line:light-dark(#e6e4e1,#353431);--panel:light-dark(#f7f6f5,#252522);--bad:light-dark(#c62a2f,#ff9592);--you:light-dark(#3e63dd,#6e8bf0);
--sans:"Geist",system-ui,-apple-system,"Segoe UI",sans-serif;--title:"Geist Serif","Iowan Old Style",Charter,Georgia,serif;--code:"Geist Mono",ui-monospace,"SF Mono",Menlo,monospace}
*{box-sizing:border-box}html{background:var(--bg);-webkit-text-size-adjust:100%;scrollbar-width:thin;scrollbar-color:var(--line) transparent}body{margin:0;padding:28px clamp(16px,4vw,44px) calc(28px + var(--room,0px));background:var(--bg);color:var(--ink);font:16px/1.6 var(--sans);overflow-wrap:break-word;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}::selection{background:color-mix(in srgb,var(--you) 24%,transparent)}`;
const MARKS = `[data-edit]{outline:0 solid transparent;border-radius:3px;caret-color:var(--you)}[data-plain][contenteditable]:hover{box-shadow:0 0 0 1px var(--line)}[data-plain][contenteditable]:focus{box-shadow:0 0 0 2px var(--you)}[contenteditable]:focus{outline:0}[data-stand-in]:not(:focus),[data-stand-in]:empty::before{opacity:.55}[data-stand-in]:empty::before{content:attr(data-stand-in)}
[data-changed]{animation:changed 2.6s ease-out}@keyframes changed{0%,45%{background-color:color-mix(in srgb,var(--who) 18%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--who) 18%,transparent)}}
[data-lit]{background-color:color-mix(in srgb,var(--who) 16%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--who) 16%,transparent)}
ins[data-new]{text-decoration:none;border-radius:3px;background:color-mix(in srgb,var(--who) 18%,transparent);-webkit-box-decoration-break:clone;box-decoration-break:clone;padding:1px 2px;margin:0 -2px}del[data-old]{color:color-mix(in srgb,currentColor 66%,transparent);text-decoration:line-through 1px}del[data-old]+ins[data-new]{margin-inline-start:.2em}
[data-gone]{opacity:.66;text-decoration:line-through 1px}
[data-pen]{position:relative;display:inline-block;width:2px;height:1.15em;margin:0 1px;vertical-align:-.2em;border-radius:1px;background:var(--who)}[data-pen]::after{content:attr(data-pen);position:absolute;z-index:3;bottom:100%;left:-1px;padding:0 5px;border-radius:4px 4px 4px 0;background:color-mix(in srgb,var(--who) 82%,#000);color:#fff;font:600 11px/17px var(--sans);letter-spacing:0;white-space:nowrap}[data-pen][data-late]::after{left:auto;right:-1px;border-radius:4px 4px 0 4px}[data-pen=""]::after{content:none}:is(ins[data-new],del[data-old]):empty{display:none}del[data-old]:empty+ins[data-new]{margin-inline-start:-2px}[data-written] ins{animation:written 1.1s ease-out forwards}@keyframes written{0%,30%{}100%{background:transparent}}
#around{font:500 13px/20px var(--sans);color:var(--ink);--up:0 0 0 1px light-dark(#1f18001f,#fffaed24),0 12px 40px light-dark(#0000001f,#00000080),0 8px 24px -12px light-dark(#1f180030,#00000080)}#around button{margin:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer}#around :focus-visible{outline:2px solid var(--you);outline-offset:1px}#around [hidden]{display:none}
.by{position:absolute;width:10px;padding:0}.by::before{content:"";position:absolute;inset:0 4px;border-radius:1px;background:var(--who);opacity:var(--fade);transition:inset .1s,opacity .1s}.by:is(:hover,:focus-visible)::before{inset:0 3px;opacity:1}
.by::after{content:attr(data-about);position:absolute;z-index:3;top:0;left:14px;display:none;padding:3px 8px;border-radius:6px;background:light-dark(#21201c,#3a3934);color:#f6f5f2;font-size:12px;line-height:18px;white-space:nowrap}.by[data-about]:is(:hover,:focus-visible)::after{display:block}
.outline{position:fixed;z-index:2;inset:50% 14px auto auto;translate:0 -50%}.outline ol{margin:0;padding:8px 4px;list-style:none;border-radius:12px;transition:background-color .16s}.outline button{display:flex;align-items:center;justify-content:flex-end;width:100%;height:16px;padding:0 6px!important;border-radius:6px}.outline i{width:14px;height:2px;border-radius:1px;background:light-dark(#dad9d6,#494844)}.outline [aria-current] i{width:20px;background:var(--ink)}.outline span{display:none}
.outline:is(:hover,:focus-within) ol{padding:6px;background:light-dark(#fff,#282826);box-shadow:var(--up)}.outline:is(:hover,:focus-within) button{justify-content:flex-start;height:28px;padding:0 10px!important;color:var(--soft)!important;font-weight:400}.outline:is(:hover,:focus-within) i{display:none}.outline:is(:hover,:focus-within) span{display:block;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.outline button:hover{background:light-dark(#2010000c,#f6f6f513)!important;color:var(--ink)!important}.outline:is(:hover,:focus-within) [aria-current]{color:var(--ink)!important;font-weight:500}
.flag{position:absolute;z-index:3;translate:0 -100%;padding:0 5px;border-radius:4px 4px 4px 0;background:color-mix(in srgb,var(--who) 82%,#000);color:#fff;font-size:11px;line-height:17px;font-weight:600;white-space:nowrap;pointer-events:none;animation:flag 2.6s ease-out forwards}@keyframes flag{0%,70%{opacity:1}100%{opacity:0}}
#around .over{position:absolute;z-index:4;height:34px;padding:0 14px;border-radius:99px;background:light-dark(#fff,#282826);box-shadow:var(--up);white-space:nowrap}#around .over:hover{background:light-dark(#f4f3f1,#31312e)}
.presenting #around{display:none}@media(max-width:719.98px){.by::after{content:none}}
@media(prefers-reduced-motion:reduce){[data-changed],.flag{animation-timing-function:step-end}}`;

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
