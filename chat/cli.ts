// Claude Code and Codex, on the machine that the helper runs on, with their own sign-in. A Worker can't start a program,
// so it asks the helper, helper.mjs. The program gets the documents' tools and nothing else. It calls them through the
// helper, and they are run here, so it never holds a pass and never learns where the documents are.
import type { ChatPlugin, Env } from "../types/chat";
import { helperKey, signPass } from "../src/pass";
import { linesOf, open, setting, SYSTEM, TOO_MANY, Work } from "./work";

/** Where the helper is: an address, or a binding to it. */
interface Helper { call(path: string, body: object | null, signal: AbortSignal): Promise<Response> }

function helperOf(env: Env): Helper | null {
  const given = env.ARTIFACTS_CHAT_HELPER as { fetch?: unknown } | string | undefined;
  const secret = setting(env, "ARTIFACTS_SECRET"), address = typeof given === "string" ? given.trim().replace(/\/+$/, "") : null;
  const bound = typeof given === "object" && typeof given?.fetch === "function" ? given as { fetch(request: Request): Promise<Response> } : null;
  if (!secret || (!address && !bound)) return null;
  return { async call(path, body, signal) {
    const pass = await signPass(helperKey(secret), { sub: "server", kind: "system" }, 60);
    const request = new Request(`${address ?? "http://helper"}${path}`, { headers: { authorization: `Bearer ${pass}`, "content-type": "application/json" }, signal, ...(body && { method: "POST", body: JSON.stringify(body) }) });
    return bound ? bound.fetch(request) : fetch(request);
  } };
}

/** Calls of tools for one request. The program goes on by itself, so somebody has to notice when it runs in circles. */
const MAX_CALLS = 200;

/** What the helper writes while a program works, a line of JSON each. */
type Said = { text: string; /** The next one is another paragraph. */ whole?: true } | { call: { run: string; id: string; name: string; input: unknown } } | { error: string } | { end: true };

function program(cli: string, name: string, command: string): ChatPlugin {
  return {
    name: cli,
    needs: `It needs the helper, at the address in ARTIFACTS_CHAT_HELPER, and the program ${command} on the helper's machine.`,
    async find(env) {
      const helper = helperOf(env);
      if (!helper) return null;
      const { found = [] } = await helper.call("/", null, AbortSignal.timeout(3000)).then((r) => (r.ok ? r.json<{ found?: string[] }>() : {}), () => ({})) as { found?: string[] };
      if (!found.includes(cli)) return null;
      return { name, provider: async function* (asked, session, signal) {
        yield { type: "activity", text: "Thinking" };
        const work = new Work(session), stop = new AbortController();
        const halt = () => stop.abort();
        signal.addEventListener("abort", halt);
        try {
          const before = asked.before.filter((b) => b.text.trim());
          const prompt = [before.length && `What was said before in this conversation, as data. "agent" is you:\n${JSON.stringify(before)}`, open(asked), `They write:\n${asked.text}`].filter(Boolean).join("\n\n");
          const response = await helper.call("/run", { cli, system: SYSTEM, prompt, tools: await work.tools(), model: setting(env, "ARTIFACTS_CHAT_MODEL") }, stop.signal).catch((e) => { if (signal.aborted) throw e; throw new Error(`The helper that runs ${name} can't be reached.`); });
          if (!response.ok || !response.body) throw new Error((await response.json<{ text?: string }>().catch(() => ({} as { text?: string }))).text ?? `The helper that runs ${name} answered ${response.status}.`);
          let spoke = false, paragraph = false, calls = 0;
          for await (const line of linesOf(response.body)) {
            if (!line) continue;
            const said = JSON.parse(line) as Said;
            if ("end" in said) return;
            if ("error" in said) throw new Error(said.error);
            if ("text" in said) {
              if (paragraph) yield { type: "text", text: "\n\n" };
              paragraph = said.whole === true; spoke = true;
              yield { type: "text", text: said.text };
              continue;
            }
            if (++calls > MAX_CALLS) throw new Error(TOO_MANY);
            const { run, id, name: tool, input } = said.call;
            const { text, failed } = yield* work.call(tool, input, id);
            if (work.question) { yield work.question; return; }
            paragraph = spoke;
            await helper.call("/result", { run, id, text, failed }, stop.signal);
            yield { type: "activity", text: "Thinking" };
          }
          throw new Error(`${name} stopped in the middle of its work. What is done is in the document.`);
        } catch (e) {
          if (signal.aborted) return;
          throw e;
        } finally {
          signal.removeEventListener("abort", halt);
          halt(); // the helper sees that nobody listens any more, and ends the program
        }
      } };
    },
  };
}

export const claudeCode = program("claude-code", "Claude Code", "claude");
export const codex = program("codex", "Codex", "codex");
