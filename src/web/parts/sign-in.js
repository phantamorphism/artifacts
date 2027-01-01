// Signing in where no page around this one says who somebody is. The server has a plugin for it, or this does nothing.
// The viewer never sees a password or a cookie: it goes to an address that somebody else guards, and then swaps what
// that leaves behind for a pass. types/identity.d.ts says how.
import { h } from "@phantamorphism/palette";

const { base = "", signIn } = document.documentElement.dataset;
const ADDRESS = `${base}/v1/sign-in`, KEPT = "before-sign-in";

// Back from signing in. What was open before is in the address bar again before the viewer reads it.
if (location.hash === "#signed-in") {
  let before = "";
  try { before = sessionStorage.getItem(KEPT) ?? ""; sessionStorage.removeItem(KEPT); } catch { /* then the list */ }
  history.replaceState(null, "", `${location.pathname}${before.startsWith("#") ? before : ""}`);
}

let asking = null, offered = null;
/** Where people sign in on this server, or not. */
export const signsIn = signIn !== undefined;
/** A new pass. null: nobody is signed in. undefined: it can't be said now, so try again later. Asked for by several at once, it is fetched once. */
export const fetchPass = () => (asking ??= (async () => {
  try {
    // Not followed to another site: then somebody has to sign in, and for that they have to go there themselves.
    const response = await fetch(ADDRESS, { method: "POST", redirect: "manual", headers: { "x-requested-with": "XMLHttpRequest" } });
    const said = await response.json().catch(() => ({}));
    if (response.ok && typeof said.pass === "string") { offered?.remove(); offered = null; show(true); return said.pass; }
    if (response.status >= 500) return undefined;
    offer(said.code && said.code !== "missing" ? said.text : null);
    return null;
  } catch { return undefined; } // no network, such as right after waking up
})().finally(() => { asking = null; }));

const show = (on) => { const shell = document.getElementById("shell"); if (shell) shell.inert = !on; };
/** In front of everything, because without it nothing here works. */
function offer(why) {
  const go = h("button", { type: "button", class: "ui-button ui-main", onclick: () => {
    try { sessionStorage.setItem(KEPT, location.hash); } catch { /* then they come back to the list */ }
    location.assign(ADDRESS);
  } }, "Sign in");
  const now = h("section", { id: "sign-in", "aria-label": "Sign in" }, h("h1", {}, "Artifacts"), h("p", {}, "Sign in to see your documents."), why && h("p", { role: "alert", class: "why" }, why), go);
  if (offered) offered.replaceWith(now); else document.body.append(now);
  offered = now;
  show(false);
  go.focus();
}

/** For the menu under somebody's name. Nothing, where nobody signs in here or there is no way to sign out. */
export const signOut = () => signIn && h("div", { role: "group" }, h("button", { type: "button", onclick: () => location.assign(signIn) }, "Sign out"));
