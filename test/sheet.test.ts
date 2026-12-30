import { beforeEach, describe, expect, it } from "vitest";
import { evaluate } from "../src/types/formula";
import { fresh } from "./helpers";
import type { Handle } from "./helpers";

const TOOL = "artifact_sheet_edit";
let doc: Handle;
const change = (who: string, input: unknown) => doc.tool(who, TOOL, input);
const read = async () => (await doc.read("reader")).text;
const rows = async () => (await read()).split("\n").slice(2);

beforeEach(async () => {
  doc = fresh("sheet");
  await doc.create("sheet", "Budget");
  const made = await change("seed", {
    columns: [{ title: "Item" }, { title: "Each", format: "$" }, { title: "Count" }, { title: "Cost", format: "$" }],
    rows: [{ values: ["Desk", 240, 12, "=B{row}*C{row}"] }, { values: ["Chair", 95, 12, "=B{row}*C{row}"] }, { values: ["Lamp", 30.5, 2, "=B{row}*C{row}"] }, { values: { A: "Total", D: "=SUM(D1:D3)" } }],
  });
  expect(made.text).toContain("D4 = 4,081");
  await doc.read("ann");
  await doc.read("bob");
});

describe("formulas", () => {
  const compute = (cells: Record<string, string>, of: string) => {
    const names = Object.keys(cells);
    const uniq = (list: string[]) => [...new Set(list)].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    const grid = { rows: uniq(names.map((n) => n.replace(/\D/g, ""))), columns: uniq(names.map((n) => n.replace(/\d/g, ""))), input: (c: string) => cells[c] };
    const result = evaluate(grid)(of);
    return result !== null && typeof result === "object" ? result.code : result;
  };
  it.each([
    ["=1+2*3", 7], ["=(1+2)*3", 9], ["=2^3^1", 8], ["=-A1+5", -5], ["=10%*A1", 1], ["=A1/0", "#DIV/0!"], ["=Z9", "#REF!"], ["=NOPE(1)", "#NAME?"], ["=1+", "#ERROR!"],
    ["=SUM(A1:A3)", 60], ["=AVERAGE(A1:A3)", 20], ["=MAX(A1:A3)-MIN(A1:A3)", 20], ["=COUNT(A1:B3)", 3], ["=COUNTA(A1:B3)", 6], ["=SUM(A:A)", 60],
    ['=IF(A1>5,"yes","no")', "yes"], ['=IFERROR(A1/0,"none")', "none"], ["=IF(A1=10,1,A1/0)", 1], ['=COUNTIF(B1:B3,"red")', 2], ['=SUMIF(B1:B3,"red",A1:A3)', 40], ['=COUNTIF(A1:A3,">=20")', 2],
    ['="n: "&A1', "n: 10"], ["=ROUND(2.345,2)", 2.35], ["=ROUND(-2.5,0)", -3], ["=0.1+0.2=0.3", true], ["=AND(A1=10,A2=20)", true], ["=B1+1", "#VALUE!"], ["=SUM(B1:B3)", 0],
  ])("%s is %s", (formula, expected) => {
    expect(compute({ A1: "10", A2: "20", A3: "30", B1: "red", B2: "blue", B3: "red", C1: formula }, "C1")).toBe(expected);
  });
  it("money, percent and thousands count as numbers", () => expect(compute({ A1: "$1,200", A2: "50%", B1: "=A1*A2" }, "B1")).toBe(600));
  it("a circle is an error, not a hang", () => expect(compute({ A1: "=B1", B1: "=A1" }, "A1")).toBe("#CYCLE!"));
});

describe("rows and columns", () => {
  it("a new row gets the next number wherever it goes, and a range takes it in", async () => {
    const result = await change("ann", { rows: [{ values: ["Shelf", 100, 1, "=B{row}*C{row}"], after: "2" }] });
    expect(result.text).toContain("New rows: 5");
    expect(await rows()).toEqual([expect.stringMatching(/^1 /), expect.stringMatching(/^2 /), expect.stringMatching(/^5 \| Shelf/), expect.stringMatching(/^3 /), expect.stringContaining("→ $4,181")]);
    await doc.sound();
  });

  it("rows added right after the list join its total, in the order given, and the reply says so", async () => {
    const result = await change("ann", { rows: [{ values: ["Mat", 10, 1, "=B{row}*C{row}"], after: "3" }, { values: ["Rug", 20, 1, "=B{row}*C{row}"], after: "3" }] });
    expect(result.text).toContain("D4 now takes in the new rows: =SUM(D1:D6).");
    expect((await rows()).map((r) => r.split(" ")[0])).toEqual(["1", "2", "3", "5", "6", "4"]);
    expect((await rows()).at(-1)).toContain("→ $4,111");
    // A subtotal put in the same place must not count itself.
    await change("ann", { rows: [{ values: { A: "Half", D: "=SUM(D1:D6)/2" }, after: "6" }] });
    expect((await rows()).at(-1)).toContain("=SUM(D1:D6) → $4,111");
  });

  it("sorts a stretch of rows by a computed column, and the total stays", async () => {
    await change("ann", { sort: { from: "1", to: "3", by: "D", order: "ascending" } });
    expect((await rows()).map((r) => r.split(" ")[0])).toEqual(["3", "2", "1", "4"]);
    expect((await rows()).at(-1)).toContain("→ $4,081");
    await change("ann", { rows: [{ values: ["Shelf", 500, 1, "=B{row}*C{row}"], after: "1" }], sort: { from: "3", to: "5", by: "D", order: "descending" } });
    expect((await rows()).map((r) => r.split(" ")[0])).toEqual(["1", "2", "5", "3", "4"]);
    expect((await rows()).at(-1)).toContain("→ $4,581");
    await doc.sound();
  });

  it("says so when a range doesn't cover what its numbers suggest", async () => {
    await change("ann", { rows: [{ values: ["Shelf", 100, 1], after: "1" }] });
    expect((await change("ann", { cells: { B4: "=SUM(B1:B5)" } })).text).toContain("B1:B5 covers rows 1, 5");
  });

  it("sorting keeps the total: a range follows the row at its end", async () => {
    await doc.move("ann", "3", { before: "1" });
    expect((await rows()).at(-1)).toContain("→ $4,081");
    await doc.move("ann", "1", { after: "2" });
    expect((await rows()).at(-1)).toContain("→ $4,081");
    await doc.sound();
  });

  it("a row moved below the total leaves the range, without a circle", async () => {
    await doc.move("ann", "3", { after: "4" });
    expect((await rows()).find((r) => r.startsWith("4 "))).toContain("=SUM(D1:D2) → $4,020");
  });

  it("deleting the last row of a range shrinks it, deleting a referenced cell shows an error", async () => {
    await change("ann", { remove: ["3"] });
    expect((await rows()).at(-1)).toContain("=SUM(D1:D2) → $4,020");
    await change("ann", { remove: ["C"] });
    expect((await rows())[0]).toContain("#REF!");
    await doc.sound();
  });

  it("numbers and letters are never used twice", async () => {
    await change("ann", { remove: ["3", "D"] });
    const result = await change("ann", { columns: [{ title: "New" }], rows: [{ values: ["x"] }] });
    expect(result.text).toContain("New columns: E New");
    expect(result.text).toContain("New rows: 5");
  });
});

describe("two agents", () => {
  it("different cells of one row: both land", async () => {
    expect((await change("ann", { cells: { B1: 250 } })).ok).toBe(true);
    expect((await change("bob", { cells: { C1: 10 } })).ok).toBe(true);
    expect((await rows())[0]).toContain("→ $2,500");
  });
  it("the same cell, or an empty one the other just filled: refused, and shown", async () => {
    await change("ann", { cells: { B1: 250, B4: "note" } });
    expect(await change("bob", { cells: { B1: 260 } })).toMatchObject({ code: "stale", text: expect.stringContaining("B1: 250") });
    expect(await change("bob", { cells: { B4: "mine" } })).toMatchObject({ code: "not_read", text: expect.stringContaining("B4: note") });
  });
  it("a row someone else added pushes nothing around", async () => {
    await change("ann", { rows: [{ values: ["First", 1, 1], after: "start" }] });
    await change("bob", { cells: { B1: 260 } });
    expect((await rows()).slice(0, 2)).toEqual([expect.stringMatching(/^5 \| First \| 1 /), expect.stringMatching(/^1 \| Desk \| 260 /)]);
  });
});

it("bad input is refused whole", async () => {
  const before = await read();
  for (const input of [{ cells: { B99: 1 } }, { cells: { Z1: 1 } }, { cells: { hello: 1 } }, { cells: { A1: "ok", B1: "=1 $ 2" } }, { rows: [{ values: [1, 2, 3, 4, 5] }] }, { remove: ["9"] }]) {
    expect((await change("ann", input)).ok).toBe(false);
  }
  expect((await doc.edit("ann", "Desk", "Table")).code).toBe("wrong_tool");
  expect(await read()).toBe(before);
});

it("shows as a table, with what was typed kept for editing, and nothing a cell holds is markup", async () => {
  await change("ann", { cells: { A1: `<img src=x onerror="alert(1)">` } });
  const { view } = await doc.view();
  expect(view).toContain(`data-id="D4"`);
  expect(view).toContain(`data-source="=SUM(D1:D3)" class="num">$4,081</td>`);
  expect(view).not.toContain("<img");
});
