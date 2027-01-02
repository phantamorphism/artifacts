/** Puts these in it, in this order. What is there already isn't touched, so a menu stays open and the keyboard stays where it is. */
export function arrange(el, ...wanted) {
  const all = wanted.flat(2).filter(Boolean);
  for (const c of [...el.childNodes]) if (!all.includes(c)) c.remove();
  let at = el.firstChild;
  for (const c of all) if (c === at) at = at.nextSibling; else el.insertBefore(c, at);
}
