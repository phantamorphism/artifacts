// What somebody can point at in a document, to say there what should change. The chat component draws all of that: the sign,
// the field and what comes of it. Here is what it asks for: which parts there are, what people call each, and what it says now.
//
// Anybody may have written the document, and its frame shows it. So the frame is only believed where a part is. Everything that
// is said about one comes out of what the server has sent, and the chat shows that as text.

/** What a part is called when it is more than its words, or has none. */
const CALLED = { table: "The table", tr: "The row", ul: "The list", ol: "The list", figure: "The picture", img: "The picture", hr: "The line across", section: "The section", header: "The header", footer: "The footer", aside: "The aside" };
const EMPTY = { li: "An empty point", p: "An empty line", td: "An empty cell", th: "An empty cell" };
/** Nobody means these. What is in them is a part of what is around them. */
const PASSED = "thead, tbody";
const plain = (text) => (text ?? "").replace(/\s+/g, " ").trim();
/** A name for something goes to the model beside its content, where nothing in it may look like the end of that. */
export const unmarked = (text) => text.replaceAll("<", "‹").replaceAll(">", "›");
const short = (text, most = 60) => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text);

/** The parts of a document, out of a view that the server has made. It is only read here: a page that is made like this runs and loads nothing. */
export class Parts {
  constructor(view) {
    this.view = view;
    this.all = new Map();
    const { body } = new DOMParser().parseFromString(`<body>${view}</body>`, "text/html");
    // Of two that are one part, such as a slide and the page around it, the inner one.
    for (const el of body.querySelectorAll("[data-id], [data-next][data-edit]")) if (!el.matches(PASSED)) this.all.set(el.dataset.id ?? el.dataset.next, el);
    const [first] = this.all.values();
    // All of a written text is the document, and the document is there anyway.
    if (first?.matches("article, main")) this.all.delete(first.dataset.id);
    this.slides = [...body.querySelectorAll("[data-slide]")];
  }
  /** The part that this one is in, by its ID. */
  around(id) {
    for (let el = this.all.get(id)?.parentElement; el; el = el.parentElement) { const up = el.dataset.id; if (up !== undefined && up !== id && this.all.has(up)) return up; }
  }
  /** The words in it, each part's on a line of its own. */
  says(el) {
    if (el.matches("[data-stand-in]") && el.textContent === el.dataset.standIn) return ""; // nobody has written that
    const inner = [...el.querySelectorAll("[data-id]")].filter((x) => x.dataset.id !== el.dataset.id && !x.querySelector("[data-id]"));
    return (inner.length ? inner.map((x) => plain(x.textContent)).filter(Boolean).join("\n") : plain(el.textContent)).slice(0, 4000);
  }
  /** What people call it. */
  called(id, el, says) {
    const kind = CALLED[el.localName], first = short(says.split("\n")[0]), slide = this.slides.indexOf(el);
    if (slide >= 0) return `Slide ${slide + 1}`;
    // In a grid everything has a name that people see at its edge.
    if (el.closest("table[data-grid]")) return el.localName === "tr" ? `Row ${id}` : `${el.localName === "th" ? "Column " : ""}${id}${short(plain((el.querySelector("[data-edit]") ?? el).textContent)) && `, “${short(plain((el.querySelector("[data-edit]") ?? el).textContent))}”`}`;
    if (el.localName === "img") return el.alt ? `The picture “${short(el.alt)}”` : kind;
    if (kind) return first && el.localName === "tr" ? `${kind} “${first}”` : kind;
    return first ? `“${first}”` : el.dataset.called ? short(el.dataset.called[0].toUpperCase() + el.dataset.called.slice(1), 120) : EMPTY[el.localName] ?? (/^h\d$/.test(el.localName) ? "An empty heading" : "An empty part");
  }
  /** One of them for the chat, without where it is. */
  get(id) {
    if (!this.known.has(id)) this.known.set(id, this.look(id));
    return this.known.get(id);
  }
  known = new Map(); // they are asked for again and again while the mouse moves
  look(id) {
    const el = this.all.get(id);
    if (!el) return null;
    const says = this.says(el), { source } = el.dataset;
    return { of: this.around(id), label: unmarked(this.called(id, el, says)), about: { node: id, ...(!/^(div|span)$/.test(el.localName) && { kind: el.localName }), says, ...(source && source !== says && { source }), ...(el.dataset.id === undefined && { there: "not yet, writing into it makes it" }) } };
  }
}

/** Where the frame says that its parts are, as [ID, left, top, width, height]. Anything else in it is left out. */
export const placesIn = (list) => (Array.isArray(list) ? list.slice(0, 2000) : []).filter((p) => Array.isArray(p) && typeof p[0] === "string" && p.slice(1, 5).length === 4 && p.slice(1, 5).every(Number.isFinite) && p[3] > 0 && p[4] > 0);
