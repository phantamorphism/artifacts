// The cards that a new document is made from, one for each type of this server. Everything on them comes from the types' contracts:
// a type with a preview has that on its card, and any other has its icon, large. So a type of somebody's own needs nothing for it.
import { h, icon } from "@phantamorphism/palette";

const SVG = "http://www.w3.org/2000/svg";
const draw = (name, attributes, ...inside) => { const el = document.createElementNS(SVG, name); for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v); el.append(...inside); return el; };
/** Lines and shapes on a sheet of 160 by 100. What they look like is up to viewer.css, so they follow light and dark. */
const preview = (parts) => draw("svg", { viewBox: "0 0 160 100" }, ...parts.map(({ d, as }) => draw("path", { d, class: `as-${as}` })));

/** How many cards lie side by side where there is room, so that no row is left with one card if that can be helped. */
const across = (n) => (n === 1 ? 1 : n === 2 || n === 4 ? 2 : n <= 6 ? 3 : 4);

/**
 * types: as the server lists them. drawing: the name of a type's icon. pick: somebody has chosen this one.
 * Tab goes through the cards, and so do the arrows. above: where the arrow up leads from the first row.
 */
export function kindCards(types, { drawing, pick, above }) {
  const card = (t) => {
    const about = h("p", { id: `about-${t.name}` }, t.about);
    return h("article", { class: "ui-card kind" }, h("div", { class: `ground${t.preview ? "" : " plain"}`, "aria-hidden": true }, h("div", { class: "paper" }, t.preview ? preview(t.preview) : icon(drawing(t.name)))),
      h("button", { type: "button", class: "ui-cover", value: t.name, "aria-describedby": about.id, onclick: () => pick(t.name) }, t.label), about);
  };
  const el = h("div", { class: `kinds${types.length === 1 ? " one" : ""}`, role: "group", "aria-label": "Kind" }, types.map(card));
  const all = [...el.querySelectorAll("button")];
  /** Whether there is more below, see viewer.css. */
  const more = () => el.toggleAttribute("data-more", el.scrollHeight - el.clientHeight - el.scrollTop > 2);
  el.addEventListener("scroll", more, { passive: true });
  const sizes = new ResizeObserver(more);
  for (const each of [el, el.lastElementChild]) sizes.observe(each);
  const go = (button) => { button.focus(); button.closest("article").scrollIntoView({ block: "nearest" }); };
  /** The nearest one in the row under or over it. */
  const row = (from, down) => {
    const at = (b) => b.closest("article").getBoundingClientRect(), { top, left } = at(from), way = (b) => (at(b).top - top) * (down ? 1 : -1);
    return all.filter((b) => way(b) > 1).sort((a, b) => way(a) - way(b) || Math.abs(at(a).left - left) - Math.abs(at(b).left - left))[0];
  };
  el.addEventListener("keydown", (e) => {
    const i = all.indexOf(e.target), on = getComputedStyle(el).direction === "rtl" ? -1 : 1;
    if (i < 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const next = { ArrowRight: () => all[i + on], ArrowLeft: () => all[i - on], ArrowDown: () => row(all[i], true), ArrowUp: () => row(all[i], false) ?? above, Home: () => all[0], End: () => all.at(-1) }[e.key];
    if (!next) return;
    e.preventDefault(); // or what is around it scrolls
    const to = next();
    if (all.includes(to)) go(to); else to?.focus();
  });
  return {
    el, across: across(types.length), first: () => go(all[0]),
    /** It is being made. */
    busy(name) { for (const b of all) if (b.value === name) b.setAttribute("aria-busy", "true"); else b.removeAttribute("aria-busy"); },
  };
}
