// Any address that speaks OpenAI's chat completions: OpenAI, OpenRouter, a server on this machine.
import type { ChatPlugin, Found } from "../types/chat";
import { completions } from "./completions";
import { setting } from "./work";

const OPENAI = "https://api.openai.com/v1", OPENROUTER = "https://openrouter.ai/api/v1";

export const openai: ChatPlugin = {
  name: "openai",
  needs: "It needs OPENAI_API_KEY or OPENROUTER_API_KEY, or OPENAI_BASE_URL for a server that asks for no key.",
  find(env): Found | null {
    const own = setting(env, "OPENAI_API_KEY"), router = setting(env, "OPENROUTER_API_KEY"), address = setting(env, "OPENAI_BASE_URL");
    if (!own && !router && !address) return null;
    const base = (address ?? (own ? OPENAI : OPENROUTER)).replace(/\/+$/, "");
    const key = base.startsWith("https://openrouter.ai/") ? router ?? own : own ?? router;
    const name = base === OPENAI ? "OpenAI" : base === OPENROUTER ? "OpenRouter" : hostOf(base);
    const model = setting(env, "ARTIFACTS_CHAT_MODEL") ?? setting(env, "OPENAI_MODEL") ?? (base === OPENROUTER ? "openrouter/auto" : null);
    // Which models there are changes all the time and depends on the address, so guessing one would only fail later.
    if (!model) return { name, provider: async function* () { throw new Error(`Say which model ${name} should use, in ARTIFACTS_CHAT_MODEL.`); } };
    return { name, provider: completions(name, model, async (body, signal) => {
      let response: Response;
      try { response = await fetch(`${base}/chat/completions`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...(key && { authorization: `Bearer ${key}` }) }, signal }); } catch (e) { if (signal.aborted) throw e; throw new Error(`${name} can't be reached. Try again in a moment.`); }
      if (response.ok && response.body) return response.body;
      throw new Error(explained(name, model, response.status, await response.text().catch(() => ""), key));
    }) };
  },
};

const hostOf = (base: string) => { try { return new URL(base).host; } catch { return "The model"; } };

/** The person can do something about some errors, so those are said in words. Never with the key, which some servers repeat. */
function explained(name: string, model: string, status: number, body: string, key?: string): string {
  if (status === 401) return key ? `${name} doesn't accept the API key.` : `${name} asks for an API key. Set OPENAI_API_KEY.`;
  if (status === 429) return `${name} has reached a limit. Try again in a moment.`;
  if (status >= 500) return `${name} has a problem at the moment. Try again in a moment.`;
  let said = body;
  try { const m = JSON.parse(body); said = m.error?.message ?? m.message ?? m.error ?? body; } catch { /* then as it is */ }
  said = String(said).slice(0, 300);
  return `${name} refused the request for ${model} (${status}): ${key ? said.replaceAll(key, "…") : said}`;
}
