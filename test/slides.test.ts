import { beforeEach, expect, it } from "vitest";
import { agent, fresh, idIn } from "./helpers";
import type { Handle } from "./helpers";

let doc: Handle;
const DECK = `<deck title="Plan" look="night"><slide layout="title"><h1>Plan</h1></slide><slide><h2>Why</h2><ul><li>One</li><li>Two</li></ul><notes>Say <em>this</em>.</notes></slide><slide layout="columns"><h2>Both</h2><column><h3>A</h3><p>a</p></column><column><h3>B</h3><p>b</p></column></slide></deck>`;
beforeEach(async () => { doc = fresh("slides"); expect((await doc.create("slides", "Plan", DECK)).ok).toBe(true); await doc.read("ann"); });
const slideIds = async () => (await doc.markup()).split("\n").filter((l) => l.startsWith("<slide")).map(idIn);

it("starts with a title slide, and shows notes outside the slide", async () => {
  const empty = fresh("deck");
  await empty.create("slides", "A & B");
  expect(await empty.markup()).toMatch(/<slide id="\w+" layout="title">\n<h1 id="\w+">A &amp; B<\/h1>/);
  const { view } = await doc.view();
  expect(view.match(/data-slide /g)).toHaveLength(3);
  expect(view).toContain('class="deck night"');
  expect(view).toMatch(/<\/section>\n<p class="notes" [^>]+>Say <em>this<\/em>\.<\/p>/);
  expect(view.match(/<div class="column"/g)).toHaveLength(2);
  expect(view.match(/<div class="columns"/g)).toHaveLength(1);
  expect(view).not.toContain("<column");
});

it("slides move by ID, and two people's changes to different slides both land", async () => {
  const [, second, third] = await slideIds();
  await doc.move("ann", third!, { before: second! });
  expect((await slideIds())[1]).toBe(third);
  await doc.read("ben");
  await doc.edit("ann", "One", "First");
  expect((await doc.edit("ben", ">a<", ">a, by Ben<")).ok).toBe(true);
  await doc.sound();
});

it("refuses what isn't a slide", async () => {
  const second = (await slideIds())[1];
  for (const bad of ["<script>1</script>", "<style>p{}</style>", `<h2 style="color:red">x</h2>`, "<column><p>x</p></column>", "<notes>twice</notes>", "loose text"]) {
    expect((await doc.edit("ann", "<notes", `${bad}<notes`)).ok, bad).toBe(false);
  }
  expect((await doc.edit("ann", `<slide id="${second}">`, `<slide id="${second}" layout="fancy">`)).ok).toBe(false);
  expect((await fresh("bad").create("slides", "x", `<deck title="x" accent="red;}"></deck>`)).ok).toBe(false);
});

it("says when a slide probably holds too much, for the slide that changed", async () => {
  const quiet = await doc.edit("ann", "One", "Uno");
  expect(quiet.text).not.toContain("more than fits");
  const full = await doc.edit("ann", "Uno", "many words ".repeat(60).trim());
  expect(full.text).toContain(`Slide ${(await slideIds())[1]} holds`);
});

it("a draft with slides moved, added and changed merges", async () => {
  await doc.stub.fork(agent("ann"), "d");
  await doc.read("ann", undefined, "d");
  const [first, second, third] = await slideIds();
  await doc.edit("ann", `<slide id="${third}"`, `<slide layout="quote"><blockquote>New</blockquote></slide>\n<slide id="${third}"`, undefined, "d");
  await doc.move("ann", third!, { after: first! }, "d");
  await doc.edit("ann", "Two", "2");
  expect((await doc.stub.merge(agent("ann"), "d", true) as any).ok).toBe(true);
  const now = await doc.markup();
  expect(await slideIds()).toHaveLength(4);
  expect(now).toContain(">2<");
  expect(now.indexOf("New")).toBeGreaterThan(now.indexOf(`"${second}"`));
  await doc.sound();
});
