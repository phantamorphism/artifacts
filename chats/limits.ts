// How much somebody may use in the chat, out of settings, and what models cost. The component counts and holds the limits.
// Nothing is limited until somebody sets something, because how much is right depends on who pays.
import type { Limit, Used } from "chat-component/server";
import { setting } from "../chat/work";

type Env = Record<string, unknown>;
const KINDS = { ANSWERS: "answers", TOKENS: "tokens", DOLLARS: "cost" } as const, PERS = { DAY: "day", MONTH: "month" } as const;

/** What is set, such as ARTIFACTS_CHAT_ANSWERS_A_DAY. Something that isn't a number is an error that people see instead of an answer: a limit that somebody meant to set and that quietly isn't there could cost a lot. */
export function limitsIn(env: Env): Limit[] {
  return Object.entries(PERS).flatMap(([word, per]) => {
    const limit: Limit = { per };
    for (const [name, kind] of Object.entries(KINDS)) {
      const key = `ARTIFACTS_CHAT_${name}_A_${word}`, given = setting(env, key);
      if (given === undefined || given.toLowerCase() === "off") continue;
      if (!(kind === "cost" ? /^\d{1,9}(\.\d{1,2})?$/ : /^\d{1,12}$/).test(given) || Number(given) === 0) throw new Error(`The setting ${key} has to be ${kind === "cost" ? "an amount in dollars, such as 2.50," : "a whole number from 1,"} or "off". Until it is, nothing is answered here.`);
      limit[kind] = Number(given);
    }
    return Object.keys(limit).length > 1 ? [limit] : [];
  });
}

/** What a model takes for a million tokens, in dollars: what it reads, writes, reads from its cache and puts there. */
interface Price { input: number; output: number; cached: number; stored: number }
const AMOUNT = "\\d{1,6}(?:\\.\\d{1,6})?", ONE = new RegExp(`^(?:(\\S+)=)?(${AMOUNT})/(${AMOUNT})(?:/(${AMOUNT}))?(?:/(${AMOUNT}))?$`);
/**
 * ARTIFACTS_CHAT_PRICES: "claude-opus-5=5/25/0.5/6.25 gpt-6=3/15", with spaces between models. The third is for what comes out of the
 * cache and the fourth for what goes into it. Without them that counts as if it were read anew. One without a name is for every other model.
 */
function pricesIn(env: Env): Map<string, Price> {
  const all = new Map<string, Price>();
  for (const one of setting(env, "ARTIFACTS_CHAT_PRICES")?.split(/[\s,]+/).filter(Boolean) ?? []) {
    const m = ONE.exec(one);
    if (!m) throw new Error(`The setting ARTIFACTS_CHAT_PRICES has to be like "model=5/25", in dollars for a million tokens read and written. "${one}" isn't.`);
    const [input, output] = [Number(m[2]), Number(m[3])];
    all.set(m[1] ?? "", { input, output, cached: Number(m[4] ?? input), stored: Number(m[5] ?? input) });
  }
  return all;
}
/** What an answer has cost, or undefined when nobody has said what that model takes. Then an answer ends where money is limited. */
export function priceOf({ model, input, output, cached = 0, stored = 0 }: Used, env: Env): number | undefined {
  const prices = pricesIn(env), price = prices.get(model ?? "") ?? prices.get("");
  return price && (input * price.input + output * price.output + cached * price.cached + stored * price.stored) / 1e6;
}
/** Before a model is asked: where money is limited, whether what it costs can be known at all. costs: the agent says it itself. */
export function payable(env: Env, label: string, costs = false): void {
  if (costs || !limitsIn(env).some((limit) => limit.cost !== undefined)) return;
  if (!pricesIn(env).size) throw new Error(`What the chat may cost is limited here, and nobody has said what ${label} costs. Whoever runs this has to set ARTIFACTS_CHAT_PRICES, or limit answers or tokens instead.`);
}
