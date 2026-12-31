// The board in the browser. It runs in the document's sandboxed frame, and `artifact` is all it has there: see
// "artifacts/viewer" for what that can do. This one needs no library. To draw with one, bundle both into one file and
// hand that to the type: esbuild board.js --bundle --minify --format=iife --outfile=board.viewer.js
artifact.viewer((element, first) => {
  let now = first;
  let held = null; // the note that somebody drags, or that is on its way to the server
  const shown = new Map(); // the element of each note, by its ID

  const notes = Object.assign(document.createElement("div"), { className: "notes" });
  const field = Object.assign(document.createElement("input"), { placeholder: "Write a note, then press Enter", ariaLabel: "New note", maxLength: 200 });
  element.append(notes, field);

  const within = (n) => Math.min(Math.max(Math.round(n), 0), 100);
  /** 0 is all the way left and 100 all the way right, with the whole note still on the board. */
  const put = (el, x, y) => Object.assign(el.style, { left: `${x}%`, top: `${y}%`, translate: `-${x}% -${y}%` });
  const move = async (id, x, y) => {
    held = { id };
    put(shown.get(id), x, y); // at once, and the update comes after
    await artifact.run("move", { id, x, y });
    held = null;
    draw(); // where it is now, also when that was refused
  };

  const make = (id) => {
    const el = Object.assign(document.createElement("button"), { className: "note", type: "button" });
    el.dataset.id = id; // so it lights up when somebody else changes it
    const note = () => now.data.notes.find((n) => n.id === id);
    el.onfocus = el.onclick = () => artifact.select([id], note().text);
    el.onpointerdown = (e) => { if (now.editable && !held) held = { id, el, note: note(), from: e }; };
    el.onkeydown = (e) => {
      const [x, y] = { ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2] }[e.key] ?? [0, 0];
      if (!now.editable || held || !(x || y)) return;
      e.preventDefault();
      move(id, within(note().x + x), within(note().y + y));
    };
    notes.append(el);
    shown.set(id, el);
    return el;
  };

  /** What a draft changes, or what has changed since an earlier version: now.before is how it was. */
  const compare = () => {
    notes.querySelectorAll(".old").forEach((el) => el.remove());
    const before = new Map(now.before?.notes.map((n) => [n.id, n]));
    /** Where a note was that has moved or is gone. Behind the others, and only to look at. */
    const old = ({ text, x, y }, gone) => {
      const el = Object.assign(document.createElement("div"), { className: gone ? "note old gone" : "note old", textContent: text, title: gone ? "Taken away" : "It was here" });
      put(el, x, y);
      notes.prepend(el);
    };
    for (const n of now.data.notes) {
      const el = shown.get(n.id), was = before.get(n.id);
      const moved = !!was && (was.x !== n.x || was.y !== n.y), reworded = !!was && was.text !== n.text;
      el.classList.toggle("new", !!now.before && !was);
      el.classList.toggle("changed", moved || reworded);
      if (reworded) el.prepend(Object.assign(document.createElement("del"), { textContent: was.text }));
      if (moved) old(was, false);
      before.delete(n.id);
    }
    for (const was of before.values()) old(was, true);
  };

  const draw = () => {
    notes.classList.toggle("movable", now.editable);
    field.hidden = !now.editable;
    const all = new Set(now.data.notes.map((n) => n.id));
    for (const [id, el] of shown) if (!all.has(id)) { el.remove(); shown.delete(id); }
    for (const { id, text, x, y } of now.data.notes) {
      const el = shown.get(id) ?? make(id);
      el.textContent = text; // as text, because anybody may have written it
      if (held?.id !== id) put(el, x, y);
    }
    compare();
  };

  const target = ({ el, note, from }, e) => [
    within(note.x + ((e.clientX - from.clientX) / (notes.clientWidth - el.offsetWidth)) * 100),
    within(note.y + ((e.clientY - from.clientY) / (notes.clientHeight - el.offsetHeight)) * 100)];
  const dragging = (e) => { if (held?.from) put(held.el, ...target(held, e)); };
  const dropped = (e) => {
    if (!held?.from) return;
    const { id, note } = held, [x, y] = target(held, e);
    held = null;
    if (shown.has(id) && (x !== note.x || y !== note.y)) move(id, x, y); else draw();
  };
  const cancelled = () => { if (held?.from) { held = null; draw(); } };
  addEventListener("pointermove", dragging);
  addEventListener("pointerup", dropped);
  addEventListener("pointercancel", cancelled);

  field.onkeydown = async (e) => {
    const text = field.value.trim();
    if (e.key !== "Enter" || e.isComposing || !text) return;
    field.value = "";
    const { ok } = await artifact.run("add", { text });
    if (!ok && !field.value) field.value = text;
  };

  draw();
  return {
    update(next) { now = next; draw(); },
    // The element goes by itself. What was put on the window doesn't.
    end() { removeEventListener("pointermove", dragging); removeEventListener("pointerup", dropped); removeEventListener("pointercancel", cancelled); },
  };
});
