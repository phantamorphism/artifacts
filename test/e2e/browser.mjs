// A small stand-in for a browser: loads real pages from a real server, runs their scripts, puts frames inside frames,
// carries messages between them with their true sender and origin, and applies the parts of a content policy that decide
// whether an embedded document works at all. It has no layout and draws nothing, so it can't replace a look in a real one.
import { JSDOM, VirtualConsole } from "jsdom";
import { complete } from "../page.mjs";

export class Browser {
  /** Whether a page is still in the page around it, all the way up. */
  static shown = (page) => !page.closed && (!page.parent?.page.window || ([...page.parent.page.frames].some(([el, child]) => child === page && el.isConnected) && Browser.shown(page.parent.page)));
  cookies = new Map();
  pages = [];
  /** Everything a policy stopped, in words. */
  blocked = [];
  errors = [];

  async open(url, parent = null) {
    const response = await this.fetch(url, { headers: { "sec-fetch-dest": parent ? "iframe" : "document" } });
    const policies = [policy(response.headers.get("content-security-policy")), ...(parent?.sandbox !== undefined ? [{ sandbox: parent.sandbox.split(" ") }] : [])];
    const page = { browser: this, url: new URL(url), parent, children: [], policies, frames: new Map() };
    // Frames inside frames: every page around this one has to be allowed.
    for (let up = parent?.page; up; up = up.parent?.page) {
      if (!this.allows(page, "frame-ancestors", up.url.origin)) { this.blocked.push(`frame ${page.url.pathname} inside ${up.url.origin}`); return null; }
    }
    page.opaque = policies.some((p) => p.sandbox && !p.sandbox.includes("allow-same-origin"));
    page.origin = page.opaque ? "null" : page.url.origin;
    const console = new VirtualConsole();
    console.on("jsdomError", (e) => { if (!/Not implemented/.test(e.message)) this.errors.push(`${page.url.pathname}: ${e.detail?.stack ?? e.stack ?? e.message}`); });
    console.on("error", (...a) => this.errors.push(a.join(" ")));
    const html = await response.text();
    page.dom = new JSDOM(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, ""), { url: String(url), runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: console });
    const { window } = page.dom;
    page.window = window;
    this.pages.push(page);

    window.fetch = (input, init = {}) => {
      const to = new URL(input, page.url);
      if (!this.allows(page, "connect-src", to.href)) { this.blocked.push(`fetch ${to}`); return Promise.reject(new window.TypeError("blocked")); }
      // The page's own AbortSignal means nothing to Node's fetch.
      const { signal } = init, stop = new AbortController();
      signal?.addEventListener("abort", () => stop.abort());
      return this.fetch(to, { ...init, signal: stop.signal, headers: { ...init.headers, ...(!["GET", undefined].includes(init.method) && { origin: page.origin }) } }, init.credentials !== "omit" && !page.opaque);
    };
    const Socket = window.WebSocket, browser = this;
    window.WebSocket = class extends Socket { constructor(to, protocols) { if (!browser.allows(page, "connect-src", String(to))) { browser.blocked.push(`socket ${to}`); throw new Error("blocked"); } super(String(to), protocols); page.socket = this; } };
    window.ResizeObserver = class { constructor(fn) { this.fn = fn; } observe() { setTimeout(() => this.fn()); } disconnect() {} };
    window.CSSStyleSheet.prototype.replaceSync ??= () => {}; // nothing is drawn here
    window.TextEncoder ??= TextEncoder;
    window.HTMLBodyElement.prototype.getBoundingClientRect = () => ({ height: 432, width: 600, top: 0, bottom: 432, left: 0, right: 600 });
    window.structuredClone = (v) => window.JSON.parse(JSON.stringify(v));
    window.matchMedia = () => Object.assign(new window.EventTarget(), { matches: false });
    window.TextDecoder ??= TextDecoder;
    window.Element.prototype.scrollIntoView ??= () => {};
    complete(window);
    if (parent) Object.defineProperty(window, "parent", { value: { postMessage: (m, target) => deliver(parent.page, page, m, target) } });
    page.self = { postMessage: (m, target) => deliver(page, parent?.page, m, target), focus() {} }; // what the page around it holds

    // Frames, whenever a page puts one in.
    const adopt = (el) => {
      if (page.frames.has(el) || !el.getAttribute("src")) return;
      const to = new URL(el.src);
      page.frames.set(el, null);
      Object.defineProperty(el, "contentWindow", { configurable: true, get: () => page.frames.get(el)?.self ?? null });
      if (!this.allows(page, "frame-src", to.href)) { this.blocked.push(`frame ${to}`); return; }
      const sandbox = el.getAttribute("sandbox");
      this.open(to, { page, ...(sandbox !== null && { sandbox }), adopted: (child) => page.frames.set(el, child) }).then((child) => { if (child) el.dispatchEvent(new window.Event("load")); });
    };
    // And a script that a page puts in later, such as the chat component's: one file, without imports.
    const later = async (el) => {
      if (page.scripts.has(el)) return;
      page.scripts.add(el);
      if (!this.allows(page, "script-src", el.src)) { this.blocked.push(`script ${el.src}`); return; }
      const text = await (await this.fetch(el.src)).text();
      if (!page.closed) window.eval(`(() => {${text.replace(/export\s*\{[^}]*\};?\s*$/, "")}\n})()`);
    };
    page.scripts = new Set();
    new window.MutationObserver(() => { window.document.querySelectorAll("iframe").forEach(adopt); window.document.querySelectorAll("script[src]").forEach(later); }).observe(window.document, { childList: true, subtree: true });
    parent?.adopted(page);

    // Scripts, in the order a browser runs them: inline ones, then deferred ones and modules.
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map(([, attributes, text]) => ({ src: /src="([^"]+)"/.exec(attributes)?.[1], integrity: /integrity="([^"]+)"/.exec(attributes)?.[1], module: /type="module"/.test(attributes), text }));
    for (const script of scripts.filter((s) => !s.src)) {
      const allowed = await allowsInline(policies, script.text);
      if (allowed) window.eval(script.text); else this.blocked.push(`inline script in ${page.url.pathname}`);
    }
    for (const { src, module, integrity } of scripts.filter((s) => s.src)) {
      const at = new URL(src, page.url);
      if (!this.allows(page, "script-src", at.href)) { this.blocked.push(`script ${at}`); continue; }
      if (integrity) { // read across origins and compared, as a browser does
        const response = await fetch(at, { headers: { origin: page.origin } }), text = await response.text();
        const print = `sha256-${Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("base64")}`;
        if (!["*", page.origin].includes(response.headers.get("access-control-allow-origin")) || print !== integrity) { this.blocked.push(`script ${at}`); continue; }
        window.eval(text);
        continue;
      }
      window.eval(module ? await this.bundle(at) : await (await this.fetch(at)).text());
    }
    window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
    // Pictures: only whether they may load, and whether they are there.
    page.pictures = async () => Promise.all([...window.document.querySelectorAll("img")].map(async (img) => {
      if (!this.allows(page, "img-src", img.src)) return "blocked";
      const r = img.src.startsWith("data:") ? { status: 200, headers: new Headers() } : await fetch(img.src); // a sandboxed page sends no cookies
      return r.status === 200 ? "shown" : String(r.status);
    }));
    return page;
  }

  /** The one kind of module these pages use: named imports of a file with exported functions. */
  async bundle(at) {
    const text = await (await this.fetch(at)).text();
    let before = "";
    const rest = await text.replace(/^import \{[^}]+\} from "([^"]+)";$/gm, (_all, from) => { before += `/*${from}*/`; return ""; });
    for (const [, from] of before.matchAll(/\/\*(.*?)\*\//g)) before = before.replace(`/*${from}*/`, (await (await this.fetch(new URL(from, at))).text()).replace(/^export /gm, ""));
    return `(() => {${before}\n${rest}})()`;
  }

  async fetch(url, init = {}, withCookies = true) {
    const headers = new Headers(init.headers);
    if (withCookies && this.cookies.size) headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(url, { ...init, headers, redirect: "follow" });
    for (const cookie of response.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(cookie); this.cookies.set(k, v); }
    return response;
  }

  allows(page, directive, target) {
    return page.policies.every((p) => {
      const list = p[directive] ?? (directive === "frame-ancestors" ? undefined : p["default-src"]);
      if (!list) return true;
      return list.some((source) => source === "*" || (source === "'self'" && new URL(target).origin === page.url.origin) || (source === "data:" && target.startsWith("data:")) || (/^(https?|wss?):/.test(source) && matches(source, target)));
    });
  }
  close() { for (const page of this.pages) { page.closed = true; page.dom.window.close(); } this.pages = []; }
}

function deliver(to, from, data, target) {
  if (!to || to.closed || from?.closed) return;
  if (target !== "*" && new URL(target).origin !== to.origin) { to.browser.blocked.push(`message for ${target} at ${to.origin}`); return; }
  const copy = structuredClone(data); // throws for what can't be sent, as a browser does
  setTimeout(() => {
    if (to.closed) return;
    // The page sees its parent or its frame as the sender, as in a browser.
    const el = [...to.frames].find(([, child]) => child === from)?.[0];
    const source = el ? (el.isConnected ? el.contentWindow : {}) : to.parent?.page === from ? to.window.parent : null;
    const e = new to.window.MessageEvent("message", { data: to.window.eval("(x) => JSON.parse(x)")(JSON.stringify(copy) ?? "null"), origin: from?.origin ?? "" });
    Object.defineProperty(e, "source", { value: source });
    to.window.dispatchEvent(e);
  });
}
const policy = (text) => Object.fromEntries((text ?? "").split(";").map((d) => d.trim().split(/\s+/)).filter(([name]) => name).map(([name, ...rest]) => [name, rest]));
const matches = (source, target) => {
  const [s, t] = [new URL(source), new URL(target)];
  return s.origin === t.origin && s.host === t.host && s.protocol === t.protocol && (s.pathname === "/" || (s.pathname.endsWith("/") ? t.pathname.startsWith(s.pathname) : t.pathname === s.pathname));
};
export async function allowsInline(policies, text) {
  for (const p of policies) {
    const list = p["script-src"] ?? p["default-src"];
    if (!list) continue;
    const print = `'sha256-${Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("base64")}'`;
    const strict = list.some((s) => /^'(sha256|nonce)-/.test(s));
    if (!list.includes(print) && (strict || !list.includes("'unsafe-inline'"))) return false;
  }
  return true;
}
export const until = async (ok, what = "it") => {
  for (let i = 0; i < 400; i++) { const found = await ok(); if (found) return found; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error(`waited ten seconds for ${what}`);
};
