import { beforeEach, expect, it } from "vitest";
import { fresh, idIn } from "./helpers";
import type { Handle } from "./helpers";

const TOOL = "artifact_app_data";
const APP = `<app title="Poll">
<collection name="options" fields="title:text votes:number openToAll:yesno">
<record title="Soup" votes="2" openToAll="true"/>
</collection>
<style>b { color: red }</style>
<markup><ul id="list"></ul></markup>
<script>
if (1 < 2 && "</b>") artifact.onChange((data) => { document.title = data.options.length; });
</script>
</app>`;
let doc: Handle;
const data = async () => (await doc.view()).data as { options: Record<string, unknown>[] };

beforeEach(async () => {
  doc = fresh("app");
  expect((await doc.create("app", "Poll", APP)).ok).toBe(true);
  await doc.read("ann");
  await doc.read("bob");
});

it("keeps code exactly and gives data its types", async () => {
  expect(await doc.markup()).toContain(`if (1 < 2 && "</b>") artifact`);
  expect((await data()).options).toEqual([{ id: expect.any(String), title: "Soup", votes: 2, openToAll: true }]);
  await doc.sound();
});

it("records change through commands, and the code stays as it was", async () => {
  const before = (await doc.view()).view;
  const [soup] = (await data()).options;
  const result = await doc.tool("ann", TOOL, { put: [{ collection: "options", fields: { title: `Stew & "bread"\n<b>`, votes: 0 } }, { collection: "options", id: soup!.id, fields: { openToAll: false } }] });
  expect(result.text).toContain("New records:");
  expect((await data()).options).toMatchObject([{ title: "Soup", votes: 2, openToAll: false }, { title: `Stew & "bread"\n<b>`, votes: 0, openToAll: null }]);
  expect((await doc.view()).view).toBe(before);
  await doc.sound();
});

it("adding to a number never loses a count, even unread. Overwriting one is refused", async () => {
  const id = (await data()).options[0]!.id;
  expect((await doc.tool("ann", TOOL, { add: [{ id, field: "votes", by: 1 }] })).ok).toBe(true);
  expect((await doc.tool("bob", TOOL, { add: [{ id, field: "votes", by: 1 }] })).ok).toBe(true);
  expect((await data()).options[0]!.votes).toBe(4);
  expect((await doc.tool("bob", TOOL, { put: [{ collection: "options", id, fields: { votes: 3 } }] })).code).toBe("stale");
});

it("values that don't fit the fields are refused, whole", async () => {
  const id = (await data()).options[0]!.id;
  const before = await doc.markup();
  for (const input of [
    { put: [{ collection: "nope", fields: {} }] }, { put: [{ collection: "options", fields: { color: "red" } }] }, { put: [{ collection: "options", fields: { votes: "many" } }] },
    { put: [{ collection: "options", fields: { title: "ok" } }, { collection: "options", fields: { openToAll: "maybe" } }] }, { add: [{ id, field: "title", by: 1 }] }, { remove: ["nope"] },
    // What isn't a record can't be taken away as one: the collection, and the code itself.
    ...(await Promise.all(["<collection", "<script", "<app"].map(async (tag) => ({ remove: [idIn(await doc.line(tag))] })))),
  ]) expect((await doc.tool("ann", TOOL, input)).ok).toBe(false);
  expect(await doc.markup()).toBe(before);
});

it("changing the fields checks the records that are there", async () => {
  expect((await doc.edit("ann", "votes:number ", "")).code).toBe("schema");
  const record = await doc.line("<record");
  const result = await doc.edits("ann", [{ old_string: "votes:number ", new_string: "" }, { old_string: record, new_string: record.replace(/ votes="\d+"/, "") }]);
  expect(result.ok).toBe(true);
});

it("two agents in different script blocks both land, in the same one the second is refused", async () => {
  await doc.edit("ann", "</app>", "<script>\nconst two = 2;\n</script>\n</app>");
  await doc.read("bob");
  await doc.read("ann");
  expect((await doc.edit("ann", "const two = 2", "const two = 22")).ok).toBe(true);
  expect((await doc.edit("bob", "document.title", "document.body.title")).ok).toBe(true);
  expect((await doc.edit("ann", "data.options.length", "data.options.length + 1")).code).toBe("stale");
});

it("grep finds lines of code without counting them as read", async () => {
  const found = await doc.grep("cat", "onChange");
  expect(found.text).toMatch(/^script \w{5}, line 1: if/);
  expect((await doc.edit("cat", "onChange", "onchange")).code).toBe("not_read");
});

it("a closing script tag inside code can't end the block early without being noticed", async () => {
  expect((await doc.edit("ann", `"</b>"`, `"</script>"`)).ok).toBe(false);
});

it("records move and are ordered like anything else", async () => {
  await doc.tool("ann", TOOL, { put: [{ collection: "options", fields: { title: "Second" } }] });
  const [first, second] = (await data()).options.map((o) => o.id as string);
  await doc.move("ann", second!, { before: first! });
  expect((await data()).options.map((o) => o.title)).toEqual(["Second", "Soup"]);
  expect(idIn(await doc.line("Second"))).toBe(second);
});
