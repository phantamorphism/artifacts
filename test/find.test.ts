import { expect, it } from "vitest";
import { finder } from "../src/core/find";

it("agrees with JavaScript's own engine", () => {
  const patterns = ["cost", "COST", "^a", "b$", "a.c", "a+b*", "(ab|cd)+", "[a-c]{2,3}x?", "[^a-z ]", "\\d+%", "\\bcat\\b", "\\Bat", "x{0}y", "(a|b)*c$", "a{2}", "a{2,}", "[\\w-]+@", "colou?r", "", "(?:a|)b", "[]", "\\$1", "[\\]a]", "é", "a|", "^$", "[A-Z][a-z]+", "\\s{2}", "\\.", "a+?b", "[.]", "[-a]", "[a-]"];
  const texts = ["", "Costs rise 12% in cat town", "aab", "abcd", "ABCABCx", "  two", "me-too@x", "colour color", "É", "a\nb", "$1.50", "-", "concat", "b", "aaaa]"];
  for (const p of patterns.filter((p) => p !== "[]")) for (const t of texts) expect(finder(p)(t), `${p} in ${t}`).toBe(new RegExp(p, "i").test(t));
});
it("random patterns too", () => {
  let seed = 11;
  const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const piece = (depth: number): string => { const k = random(depth > 2 ? 4 : 7); return k < 3 ? "abc"[k]! : k === 3 ? "." : k === 4 ? `(${piece(depth + 1)}|${piece(depth + 1)})` : k === 5 ? `(${piece(depth + 1)}${piece(depth + 1)})${["*", "+", "?", "{1,2}"][random(4)]}` : "[ab]"; };
  for (let i = 0; i < 1500; i++) {
    const p = `${["", "^"][random(2)]}${piece(0)}${piece(0)}${["", "$"][random(2)]}`;
    const t = Array.from({ length: random(9) }, () => "abcd"[random(4)]).join("");
    expect(finder(p)(t), `${p} in ${t}`).toBe(new RegExp(p, "i").test(t));
  }
});
it("patterns that hang other engines are quick, or refused", () => {
  const start = Date.now();
  for (const p of ["(a+)+$", "((.+))+\u0001", "(a|a)*b", "(.*)*x", "(a{1,30}){1,30}z"]) { try { expect(finder(p)(`${"a".repeat(5000)}!`)).toBe(false); } catch (e) { expect((e as Error).message).toMatch(/pattern/); } }
  expect(Date.now() - start).toBeLessThan(5000);
  for (const p of ["(a", "a)", "[a", "*a", "a{3,1}", "(?=a)", "(a)\\1", "(a{1000}){1000}", "\\", `${"(".repeat(200)}a${")".repeat(200)}`]) expect(() => finder(p), p).toThrow(/pattern/);
});
