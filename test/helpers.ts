import { env } from "cloudflare:workers";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { expect } from "vitest";
import { callerOf } from "../src/access";
import type { Caller } from "../src/access";
import type { Artifact, Replacement } from "../src/artifact";
import type { Data } from "../src/types/type";
import { MAIN } from "../src/core/types";

let n = 0;
/** Somebody with a genuine pass. In most tests everybody may do everything, because access has a file of its own. */
export const callerFor = (claims: Record<string, unknown>, session = ""): Caller => callerOf({ space: "test", kind: "person", share: "manage", iat: 0, exp: Date.now() / 1000 + 3600, ...claims }, session);
export const agent = (name: string) => callerFor({ sub: name, kind: "agent" });
export const person = (name: string) => callerFor({ sub: name });
/** Opens a live connection straight to a document, as the Worker does after checking a pass. */
export const connectTo = (stub: DurableObjectStub<Artifact>, caller: Caller, draft = MAIN) => stub.fetch(`http://x/?draft=${draft}`, { headers: { upgrade: "websocket", "x-artifact-caller": JSON.stringify(caller) } });

/** One artifact with short names for what tests do most. */
export class Handle {
  constructor(readonly stub: DurableObjectStub<Artifact>, readonly name: string) {}

  create = (type: string, title: string, content?: string, who = "seed") => this.stub.create(agent(who), this.name, type, title, content);
  read = (who: string, node?: string, draft = MAIN) => this.stub.read(agent(who), draft, node);
  grep = (who: string, pattern: string, draft = MAIN) => this.stub.grep(agent(who), draft, pattern);
  edits = (who: string, edits: Replacement[], id?: string, draft = MAIN) => this.stub.edit(agent(who), draft, edits, id);
  edit = (who: string, old_string: string, new_string: string, id?: string, draft = MAIN) => this.edits(who, [{ old_string, new_string }], id, draft);
  move = (who: string, id: string, to: { after?: string; before?: string; into?: string }, draft = MAIN) => this.stub.move(agent(who), draft, id, to);
  tool = async (who: string, tool: string, input: unknown, draft = MAIN, id?: string) => (await this.stub.typeTool(agent(who), draft, tool, input, id)) as { ok: boolean; code: string; text: string; note: string | null };
  markup = async (draft = MAIN, at?: number): Promise<string> => (await this.content(draft, at)).markup;
  content = async (draft = MAIN, at?: number) => (await this.stub.content(person("reader"), draft, at)) as unknown as { title: string; seq: number; markup: string; html: string; data: Data | null };
  view = async (draft = MAIN, at?: number) => { const { title, html, data } = await this.content(draft, at); return { title, view: html, data }; };
  log = async (draft = MAIN) => (await this.stub.log(person("reader"), draft)) as unknown as { seq: number; who: string; name: string; kind: string; tool: string; summary: string; ops: any[] }[];
  lastOps = async (draft = MAIN) => (await this.log(draft)).at(-1)!.ops;

  /** The whole line of the element containing some text, and its ID. */
  line = async (text: string, draft = MAIN) => (await this.markup(draft)).split("\n").find((l) => l.includes(text))!;
  id = async (text: string, draft = MAIN) => idIn(await this.line(text, draft));

  /** The log alone still produces what is stored, and a restart changes nothing. */
  async sound(draft = MAIN) {
    const before = await this.markup(draft);
    expect(await this.stub.sound(draft)).toBe(true);
    await evictDurableObject(this.stub);
    expect(await this.markup(draft)).toBe(before);
    expect(await this.stub.sound(draft)).toBe(true);
  }
}

export const fresh = (prefix = "test"): Handle => {
  const name = `${prefix}-${n++}`;
  return new Handle(env.ARTIFACTS.getByName(`test/${name}`), name);
};
export const idIn = (line: string) => /id="([^"]+)"/.exec(line)![1]!;
export const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); expect(ok()).toBe(true); };
/** Reaches into an object, past its types. */
export const inside = (stub: unknown, run: (object: any, state: DurableObjectState) => unknown): Promise<any> => (runInDurableObject as any)(stub, run);
