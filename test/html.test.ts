import { beforeEach, describe, expect, it } from "vitest";
import { fresh, idIn } from "./helpers";
import type { Handle } from "./helpers";

const SEED = `<article>
<h1>Plan</h1>
<section>
<h2>Costs</h2>
<p>Hosting is 10% of the budget and support is 20%.</p>
<p>We review it monthly.</p>
</section>
<section>
<h2>Risks</h2>
<ul>
<li>Late delivery</li>
<li>Staff leave</li>
<li>Scope grows</li>
</ul>
</section>
</article>`;

let doc: Handle;
beforeEach(async () => {
  doc = fresh("html");
  expect((await doc.create("html", "Plan", SEED)).ok).toBe(true);
  await doc.read("ann");
  await doc.read("bob");
});

describe("translating text edits to nodes", () => {
  it("changes a node's text and nothing else", async () => {
    const id = await doc.id("monthly");
    expect((await doc.edit("ann", "monthly", "weekly")).code).toBe("ok");
    expect(await doc.lastOps()).toEqual([{ op: "set", id, prop: "#text", value: "We review it weekly.", was: "We review it monthly." }]);
    await doc.sound();
  });

  it("dropped ID: the old block is deleted, the new one gets an ID, and the agent is told", async () => {
    const line = await doc.line("monthly");
    const result = await doc.edit("ann", line, "<p>We review it weekly.</p>");
    expect((await doc.lastOps()).map((o) => o.op)).toEqual(["insert", "delete"]);
    expect(result.text).toContain(`Deleted ${idIn(line)}.`);
    expect(result.text).toContain(`<p id="${await doc.id("weekly")}">`);
    await doc.sound();
  });

  it("duplicated ID: the original keeps it and the copy gets a new one", async () => {
    const line = await doc.line("monthly");
    const result = await doc.edit("ann", line, `${line.replace("monthly", "yearly")}\n${line}`); // the copy comes first
    expect(await doc.id("monthly")).toBe(idIn(line));
    expect(await doc.id("yearly")).not.toBe(idIn(line));
    expect(result.text).toContain("second copy");
    await doc.sound();
  });

  it("duplicated section: children stay with their own section", async () => {
    const section = (await doc.markup()).slice((await doc.markup()).indexOf("<section"), (await doc.markup()).indexOf("</section>") + 10);
    await doc.edit("ann", section, `${section.replace("monthly", "weekly")}\n${section}`);
    expect((await doc.lastOps()).some((o) => o.op === "move" || o.op === "delete")).toBe(false);
    expect(await doc.id("weekly")).toBe(/id="([^"]+)">We review/.exec(section)![1]);
    await doc.sound();
  });

  it("invented ID: replaced, so agents can't collide on made-up names", async () => {
    const line = await doc.line("monthly");
    const result = await doc.edit("ann", line, `${line}\n<p id="summary">New.</p>`);
    expect(await doc.id("New.")).not.toBe("summary");
    expect(result.text).toContain("never issued");
    await doc.sound();
  });

  it("moved in one edit: a reorder is one move", async () => {
    const [late, staff, scope] = await Promise.all(["Late", "Staff", "Scope"].map((t) => doc.line(t)));
    await doc.edit("ann", `${late}\n${staff}\n${scope}`, `${scope}\n${late}\n${staff}`);
    expect(await doc.lastOps()).toEqual([{ op: "move", id: idIn(scope!), parent: await doc.id("<ul"), after: null,
      was: { parent: await doc.id("<ul"), after: idIn(staff!) } }]);
    await doc.sound();
  });

  it("moved across sections with two replacements in one command", async () => {
    const line = await doc.line("monthly");
    const risks = await doc.line("Risks");
    const result = await doc.edits("ann", [{ old_string: `${line}\n`, new_string: "" }, { old_string: risks, new_string: `${risks}\n${line}` }]);
    expect(result.code).toBe("ok");
    expect((await doc.lastOps()).map((o) => o.op)).toEqual(["move"]);
    await doc.sound();
  });

  it("cut in one command and pasted in the next: the ID comes back", async () => {
    const line = await doc.line("monthly");
    await doc.edit("ann", `${line}\n`, "");
    const risks = await doc.line("Risks");
    await doc.edit("ann", risks, `${risks}\n${line}`);
    expect(await doc.id("monthly")).toBe(idIn(line));
    await doc.sound();
  });

  it("wrapping blocks in a new section moves them and keeps their IDs", async () => {
    const [a, b] = [await doc.line("Hosting"), await doc.line("monthly")];
    await doc.edit("ann", `${a}\n${b}`, `<section>\n<h3>Detail</h3>\n${a}\n${b}\n</section>`);
    expect((await doc.lastOps()).map((o) => o.op)).toEqual(["insert", "insert", "move", "move"]);
    await doc.sound();
  });

  it("swapping parent and child doesn't make a cycle", async () => {
    const ul = await doc.line("<ul");
    const text = await doc.markup();
    const section = text.slice(text.lastIndexOf("<section"), text.lastIndexOf("</section>") + 10);
    const open = section.split("\n")[0]!;
    const h2 = await doc.line("Risks");
    const list = section.slice(section.indexOf(ul), section.indexOf("</ul>") + 5);
    await doc.edit("ann", section, `<div>\n${open}\n${list}\n</section>\n${h2}\n</div>`);
    await doc.sound();
  });
});

describe("refused edits leave no trace", () => {
  const refused = async (code: string, old: string, now: string) => {
    const before = await doc.markup();
    const result = await doc.edit("ann", old, now);
    expect(result.code).toBe(code);
    expect(await doc.markup()).toBe(before);
    expect((await doc.log()).length).toBe(1);
    await doc.sound();
  };
  it("an edit that cuts across a tag", async () => refused("broken_text", "monthly.</p>", "weekly.</"));
  it("an edit that removes only a closing tag", async () => refused("broken_text", "monthly.</p>", "weekly."));
  it("an edit that leaves inline markup open", async () => refused("broken_text", "monthly", "<strong>monthly"));
  it("a list inside a paragraph", async () => refused("schema", "monthly.", "monthly.<ul><li>x</li></ul>"));
  it("loose text in a section", async () => refused("schema", "</section>\n</article>", "loose\n</section>\n</article>"));
  it("a second title", async () => refused("schema", "</article>", "<h1>Two</h1>\n</article>"));
  it("a script", async () => refused("schema", "</article>", "<script>alert(1)</script>\n</article>"));
  it("an event handler", async () => refused("schema", "monthly", `<a href="javascript:alert(1)">monthly</a>`));
  it("text that isn't there", async () => refused("not_found", "quarterly", "weekly"));
  it("text that occurs twice", async () => refused("ambiguous", "<li ", "<li class=\"x\" "));
  it("an edit that changes nothing", async () => refused("no_change", "monthly", "monthly"));
});

describe("two agents", () => {
  it("different blocks: both land, no refusal", async () => {
    expect((await doc.edit("ann", "monthly", "weekly")).code).toBe("ok");
    expect((await doc.edit("bob", "Late delivery", "Very late delivery")).code).toBe("ok");
    await doc.sound();
  });

  it("two inserts in the same list: both land", async () => {
    const [late, scope] = [await doc.line("Late"), await doc.line("Scope")];
    await doc.edit("ann", late, `${late}\n<li>From Ann</li>`);
    expect((await doc.edit("bob", scope, `${scope}\n<li>From Bob</li>`)).code).toBe("ok");
    await doc.sound();
  });

  it("stale edit: refused even though the old text still matches, until the agent quotes or reads the new text", async () => {
    await doc.edit("ann", "10%", "12%");
    const first = await doc.edit("bob", "20%", "15%");
    expect(first.code).toBe("stale");
    expect(first.text).toContain("Hosting is 12%");
    const now = "Hosting is 12% of the budget and support is 20%.";
    expect((await doc.edit("bob", now, now.replace("20%", "15%"))).code).toBe("ok");
    expect(await doc.markup()).toContain("Hosting is 12% of the budget and support is 15%.");
    await doc.sound();
  });

  it("calls written in one turn: a refusal or note to the first doesn't make the second fresh", async () => {
    await doc.edit("ann", "10%", "12%");
    await doc.edit("ann", "monthly", "weekly");
    // Bob wrote all three before seeing any result.
    expect((await doc.edit("bob", "budget", "total")).code).toBe("stale");
    expect((await doc.edit("bob", "20%", "15%")).code).toBe("stale");
    expect((await doc.edit("bob", "We review", "They review")).code).toBe("stale");
    await doc.read("bob");
    expect((await doc.edit("bob", "20%", "15%")).code).toBe("ok");
  });

  it("stale old_string: reported as someone else's change, not as a typo", async () => {
    await doc.edit("ann", "We review it monthly.", "Reviews are weekly.");
    const result = await doc.edit("bob", "review it monthly", "check it monthly");
    expect(result.code).toBe("stale");
    expect(result.text).toContain("Reviews are weekly.");
    // Still so on the next try, when the note has long been delivered.
    expect((await doc.edit("bob", "review it monthly", "check it monthly")).code).toBe("stale");
    // A real typo is still called one.
    expect((await doc.edit("bob", "review it fortnightly", "x")).code).toBe("not_found");
  });

  it("several nodes, one stale: none are changed", async () => {
    await doc.edit("ann", "Late delivery", "Late delivery in May");
    const before = await doc.markup();
    const result = await doc.edits("bob", [
      { old_string: "monthly", new_string: "weekly" }, { old_string: "Late", new_string: "Slow" }, { old_string: "Staff leave", new_string: "People leave" }]);
    expect(result.code).toBe("stale");
    expect(await doc.markup()).toBe(before);
    await doc.sound();
  });

  it("editing a block the other deleted is refused, and pasting it back needs a fresh read", async () => {
    const line = await doc.line("monthly");
    await doc.edit("ann", `${line}\n`, "");
    const result = await doc.edit("bob", line, line.replace("monthly", "weekly"));
    expect(result.code).toBe("stale");
    expect(result.text).toContain("was deleted");
    await doc.sound();
  });

  it("deleting a section is refused when it holds something the agent never saw", async () => {
    const text = await doc.markup();
    const section = text.slice(text.lastIndexOf("<section"), text.lastIndexOf("</section>") + 11);
    const late = await doc.line("Late");
    await doc.edit("ann", late, `${late}\n<li>New risk</li>`);
    expect((await doc.edit("bob", section, "")).code).toBe("stale");
    expect(await doc.markup()).toContain("New risk");
  });

  it("blocks added in between: the refusal says what to read again", async () => {
    const [late, staff] = [await doc.line("Late"), await doc.line("Staff")];
    await doc.edit("ann", late, `${late}\n<li>Between</li>`);
    const result = await doc.edit("bob", `${late}\n${staff}`, `${staff}\n${late}`);
    expect(result.code).toBe("stale");
    expect(result.text).toContain("added, moved or removed");
  });

  it("a note says when a block was both edited and moved", async () => {
    const [late, staff] = [await doc.line("Late"), await doc.line("Staff")];
    await doc.edit("ann", `${late}\n${staff}`, `${staff.replace("leave", "resign")}\n${late.replace("Late", "Slow")}`);
    expect((await doc.grep("bob", "Plan")).note).toMatch(/edited .*moved /);
  });

  it("an agent must have read a block before it changes it", async () => {
    expect((await doc.edit("cat", "monthly", "weekly")).code).toBe("not_read");
    await doc.grep("cat", "monthly");
    expect((await doc.edit("cat", "monthly", "weekly")).code).toBe("ok");
  });

  it("notes: once, only about blocks the agent has read, ids only", async () => {
    await doc.grep("cat", "monthly");
    await doc.edit("ann", "monthly", "weekly");
    await doc.edit("ann", "Late delivery", "Slow delivery");
    const { note } = await doc.grep("cat", "Plan");
    expect(note).toContain(`ann: edited ${await doc.id("weekly")}`);
    expect(note).not.toContain("Slow delivery");
    expect((await doc.grep("cat", "Plan")).note).toBeNull();
    expect((await doc.edit("cat", "We review it weekly.", "We review it daily.")).code).toBe("ok");
    expect((await doc.edit("ann", "Slow", "Late")).note).toContain("cat: edited");
  });
});

describe("moving by id", () => {
  it("needs only the id, even while someone edits inside what moves", async () => {
    const [costs, risks] = (await doc.markup()).split("\n").filter((l) => l.startsWith("<section")).map(idIn);
    await doc.edit("bob", "Late delivery", "Very late delivery");
    expect((await doc.move("ann", risks!, { before: costs! })).code).toBe("ok");
    const text = await doc.markup();
    expect(text.indexOf("Very late")).toBeLessThan(text.indexOf("Hosting"));
    expect(await doc.lastOps()).toMatchObject([{ op: "move", id: risks }]);
    await doc.sound();
  });

  it("into, after and before end up where they say", async () => {
    const [late, staff, scope, ul] = await Promise.all(["Late", "Staff", "Scope", "<ul"].map((t) => doc.id(t)));
    const order = async () => (await doc.markup()).split("\n").filter((l) => l.startsWith("<li")).map(idIn);
    await doc.move("ann", late!, { into: ul! });
    expect(await order()).toEqual([staff, scope, late]);
    await doc.move("ann", late!, { after: staff! });
    expect(await order()).toEqual([staff, late, scope]);
    await doc.move("ann", scope!, { before: staff! });
    expect(await order()).toEqual([scope, staff, late]);
  });

  it("refuses a place that makes no sense, or a block that changed since it was read", async () => {
    const [ul, late, p] = await Promise.all(["<ul", "Late", "monthly"].map((t) => doc.id(t)));
    expect((await doc.move("ann", ul!, { after: late! })).code).toBe("bad_input");
    expect((await doc.move("ann", p!, { after: late! })).code).toBe("schema");
    expect((await doc.move("ann", "nope", { after: late! })).code).toBe("no_such_node");
    await doc.edit("bob", "Late delivery", "Late");
    expect((await doc.move("ann", late!, { into: ul! })).code).toBe("stale");
    await doc.sound();
  });
});

describe("retries", () => {
  it("the same command twice applies once and gives the same answer", async () => {
    const late = await doc.line("Late");
    const first = await doc.edit("ann", late, `${late}\n<li>Once</li>`, "cmd-1");
    const again = await doc.edit("ann", late, `${late}\n<li>Once</li>`, "cmd-1");
    expect(again).toMatchObject({ ok: true, code: "replayed", text: first.text });
    expect((await doc.markup()).match(/Once/g)).toHaveLength(1);
    await doc.sound();
  });

  it("a reused command ID with a different edit is refused", async () => {
    await doc.edit("ann", "monthly", "weekly", "cmd-1");
    expect((await doc.edit("ann", "Late", "Slow", "cmd-1")).code).toBe("command_reused");
  });
});

it("the outermost element is checked like any other", async () => {
  const doc = fresh("root");
  expect((await doc.create("html", "T", `<article onclick="x()"><h1>T</h1></article>`)).code).toBe("schema");
  expect((await doc.create("html", "T", `<article class="wide"><h1>T</h1></article>`)).ok).toBe(true);
});
