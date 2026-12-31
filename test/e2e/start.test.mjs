// npm start, with a program that plays Claude Code: the chat works without a key, and nothing of it stays behind.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Artifacts } from "../../dist/client.js";
import { secret } from "../../scripts/dev.mjs";
import { Browser, until } from "./browser.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url)), port = 8795, base = `http://localhost:${port}`;
const state = mkdtempSync(join(tmpdir(), "artifacts-start-"));
let started, out = "";
/** Every process that belongs to this server: its port or its state is in the arguments, or it plays Claude Code. */
const left = () => execFileSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8" }).split("\n").filter((l) => (l.includes(state) || /helper\/programs\/claude/.test(l)) && !l.includes("ps -axww"));

before(async () => {
  started = spawn(process.execPath, ["scripts/start.mjs", "--port", String(port), "--persist-to", state, "--inspector-port", "0"], { cwd: root, env: { ...process.env, PATH: [fileURLToPath(new URL("../helper/programs", import.meta.url)), process.env.PATH].join(delimiter) } });
  for (const stream of [started.stdout, started.stderr]) stream.on("data", (text) => { out += text; });
  for (let i = 0; i < 240 && !/answers in the chat|started\.exitCode/.test(out) && started.exitCode === null; i++) await new Promise((r) => setTimeout(r, 250));
});
after(() => { started.kill("SIGKILL"); rmSync(state, { recursive: true, force: true }); });

describe("npm start", () => {
  it("says who answers, and that one changes the open document live, without a key", async () => {
    assert.match(out, /Claude Code answers in the chat\./);
    const artifacts = new Artifacts({ url: base, secret });
    await artifacts.create({ name: "plan", type: "html", title: "Plan", content: "<article><h1>Plan</h1><p>We start in May.</p></article>", access: { members: { "user:mia": "edit" } } });
    const browser = new Browser(), page = await browser.open(`${base}/view#doc=plan&pass=${await artifacts.passFor({ id: "mia", name: "Mia" })}`);
    const button = (name) => [...page.window.document.querySelectorAll("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
    const text = () => browser.pages.findLast((p) => p.parent && Browser.shown(p))?.window.document.body.textContent ?? "";
    const panel = () => page.window.document.querySelector("#panel").textContent;
    const say = (plan) => { const field = page.window.document.querySelector("#panel textarea"); field.value = JSON.stringify(plan); field.closest("form").dispatchEvent(new page.window.Event("submit", { bubbles: true, cancelable: true })); };
    await until(() => /in May/.test(text()), "the document");
    await until(() => button("Chat"), "the button").then((b) => b.click());
    say({ calls: [["artifact_read", { artifact: "plan" }], ["artifact_edit", { artifact: "plan", old_string: "in May", new_string: "in June" }], ["artifact_delete", { artifact: "plan" }]] });
    await until(() => /in June/.test(text()), "the change");
    await until(() => button("Send") && !button("Send").hidden, "its end");
    assert.match(panel(), /failed: /); // deleting is more than Mia may do, and more than the chat ever may
    const { name, for: whom } = (await artifacts.changes("plan")).at(-1);
    assert.deepEqual([name, whom], ["Claude Code", "Mia"]);
    button("Undo").click(); // Mia's own button
    await until(() => /in May/.test(text()), "it to be taken back");
    say({ wait: true });
    await until(() => left().some((l) => /programs\/claude/.test(l)) && /waiting/.test(panel()), "the program");
    button("Stop").click();
    await until(() => !left().some((l) => /programs\/claude/.test(l)), "the program to end");
    assert.deepEqual([browser.blocked, browser.errors], [[], []]);
    say({ wait: true });
    await until(() => left().some((l) => /programs\/claude/.test(l)), "another one");
    browser.close();
  });
  it("leaves nothing running when it is killed, with somebody still talking to it", async () => {
    assert.ok(left().length > 2);
    started.kill("SIGKILL");
    await until(() => left().length === 0, `everything to end, but there is ${left().join("\n")}`);
    await assert.rejects(fetch(`${base}/view`));
  });
});
