import { beforeEach, expect, it } from "vitest";
import { fresh, idIn } from "./helpers";
import type { Handle } from "./helpers";

const TOOL = "artifact_diagram_edit";
let doc: Handle;
const change = (who: string, input: unknown) => doc.tool(who, TOOL, input);
const boxes = async () => (await doc.markup()).split("\n").filter((l) => l.startsWith("<shape")).map((l) => ({ id: idIn(l), text: />(.*)</.exec(l)![1]!, at: /at="(-?\d+),(-?\d+)"/.exec(l)!.slice(1, 3).map(Number) as [number, number] }));

beforeEach(async () => {
  doc = fresh("diagram");
  await doc.create("diagram", "Orders");
  await change("seed", {
    add: [{ name: "a", text: "Order placed", kind: "round" }, { name: "b", text: "Paid?", kind: "diamond" }, { name: "c", text: "Store & ship", kind: "box" }, { name: "d", text: "Cancel" }],
    connect: [{ from: "a", to: "b" }, { from: "b", to: "c", text: "yes" }, { from: "b", to: "d", text: "no", line: "dashed" }],
  });
  await doc.read("ann");
  await doc.read("bob");
});

it("places a new diagram by its arrows, with nothing overlapping", async () => {
  const [a, b, c, d] = await boxes();
  expect(a!.at[0]).toBeLessThan(b!.at[0]);
  expect(b!.at[0]).toBeLessThan(c!.at[0]);
  expect(Math.abs(c!.at[1] - d!.at[1])).toBeGreaterThan(40);
  expect((await change("ann", { set: [{ id: a!.id, text: "Order" }] })).text).not.toContain("overlap");
  await doc.sound();
});

it("a circle of arrows still gets a layout", async () => {
  const [a, , c] = await boxes();
  expect((await change("ann", { connect: [{ from: c!.id, to: a!.id, text: "again" }], arrange: "down" })).ok).toBe(true);
  const after = await boxes();
  expect(after[0]!.at[1]).toBeLessThan(after[1]!.at[1]);
});

it("a shape added later lands next to its neighbour, and nobody else moves", async () => {
  const before = await boxes();
  const result = await change("ann", { add: [{ name: "mail", text: "Send receipt" }], connect: [{ from: before[2]!.id, to: "mail" }] });
  expect(result.text).toContain("mail is ");
  const after = await boxes();
  expect(after.slice(0, 4)).toEqual(before);
  expect(after[4]!.at[0]).toBeGreaterThan(before[2]!.at[0]);
});

it("removing a shape removes its arrows, by tool or as text", async () => {
  const [, , c, d] = await boxes();
  await change("ann", { remove: [d!.id] });
  expect(await doc.markup()).not.toContain(d!.id);
  await doc.edit("ann", `${await doc.line("Store")}\n`, "");
  expect(await doc.markup()).not.toContain(c!.id);
  expect((await doc.markup()).match(/<arrow/g)).toHaveLength(1);
  await doc.sound();
});

it("two agents: different shapes both land, the same one is refused", async () => {
  const [a, b] = await boxes();
  expect((await change("ann", { set: [{ id: a!.id, color: "blue" }] })).ok).toBe(true);
  expect((await change("bob", { set: [{ id: b!.id, color: "yellow" }] })).ok).toBe(true);
  expect((await change("bob", { set: [{ id: a!.id, text: "Start" }] })).code).toBe("stale");
});

it("an arrow to nowhere, an unknown shape and a bad colour are refused", async () => {
  const [a] = await boxes();
  expect((await change("ann", { connect: [{ from: a!.id, to: "ghost" }] })).code).toBe("no_such_node");
  expect((await doc.edit("ann", `kind="round"`, `kind="star"`)).code).toBe("schema");
  expect((await doc.edit("ann", "</diagram>", `<arrow from="${a!.id}" to="zzzzz"></arrow>\n</diagram>`)).code).toBe("schema");
});

it("shows labels as text", async () => {
  const [a] = await boxes();
  await change("ann", { set: [{ id: a!.id, text: "<script>1</script> & co" }] });
  const { view } = await doc.view();
  expect(view).toContain("&lt;script&gt;1&lt;/script&gt; &amp; co");
  expect(view).not.toContain("<script>");
});
