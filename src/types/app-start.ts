// What a person can begin an app with: a list that works, short enough to change into something else. It is written the way
// skills/artifact-app says, and it has no heading, because the viewer shows the title, and that can change.
export const COLLECTION = { name: "things", fields: "what:text done:yesno" };

export const MARKUP = `<main>
<form><input name="what" aria-label="Something new" placeholder="Add something" autocomplete="off"><button>Add</button></form>
<p id="none">Nothing here yet.</p>
<ul id="list"></ul>
</main>`;

export const STYLE = `main { max-width: 560px; margin: 0 auto }
form { display: flex; gap: 8px }
input[name=what] { flex: 1; min-width: 0; padding: 8px 12px; font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line); border-radius: 8px }
button { font: inherit; color: inherit; background: none; border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px; cursor: pointer }
button:hover { background: var(--panel) }
ul { list-style: none; margin: 16px 0 0; padding: 0 }
li { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--line) }
label { flex: 1; display: flex; align-items: baseline; gap: 10px; min-width: 0; padding: 4px 0; overflow-wrap: anywhere; cursor: pointer }
.done span { color: var(--faint); text-decoration: line-through }
li button { border-color: transparent; color: var(--faint); padding: 2px 10px }
#none { margin: 16px 0 0; color: var(--soft) }`;

export const SCRIPT = `const list = document.querySelector("#list"), form = document.querySelector("form");
const make = (tag, props, ...inside) => { const el = Object.assign(document.createElement(tag), props); el.append(...inside); return el; };

artifact.onChange(({ things }) => {
  const at = document.activeElement?.id; // whoever uses the keyboard stays where they are
  list.replaceChildren(...things.map(({ id, what, done }) => make("li", { className: done ? "done" : "" },
    make("label", {}, make("input", { type: "checkbox", id: "done-" + id, checked: done === true, onchange: (e) => artifact.put("things", { done: e.target.checked }, id) }), make("span", { textContent: what })),
    make("button", { type: "button", id: "remove-" + id, ariaLabel: "Remove " + what, textContent: "\\u00d7", onclick: () => artifact.remove(id) }))));
  document.querySelector("#none").hidden = things.length > 0;
  if (at) document.getElementById(at)?.focus();
});

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const field = form.elements.what, what = field.value.trim();
  field.value = "";
  if (what) artifact.put("things", { what });
});`;
