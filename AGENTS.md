# Working on this code

README.md says what this is, how it is used, and which file does what. This page is for changing it.

## Commands

Node 22 or later. Run `npm ci` first.

| | |
|---|---|
| `npm start` | The server and viewer on http://localhost:8799. Its data is in `.wrangler/state` |
| `npm test` | Builds, then runs the viewer tests (`test/dom`) and the server tests (`test/*.test.ts`) |
| `npm run typecheck` | Types |
| `npm run test:e2e` | Packs it, installs it in `example/` and tests both from outside |
| `npm run pack` | Makes the installable `artifacts-<version>.tgz` |

Before you push, run `npm test` and `npm run typecheck`. Run `npm run test:e2e` too if you changed the package, the client, the routes or the example.

## Rules of the code

- `src/web.gen.ts`, `chat/page.gen.ts` and `dist/` are made by the scripts and not committed. Change `src/web/`, `chat/` or `skills/`, never the generated file. If an editor or `npm run test:server` misses it, run `npm run build`.
- The package has no runtime dependencies. `src/core/` has nothing of Cloudflare in it.
- Tables change only by adding a step at the end of `src/schema-steps.ts`. Never edit a step that is there.
- What a change's hash is made of, in `src/core/chain.ts`, never changes, because every hash that exists would be wrong. If a change gets a new field, raise `v` for the new ones and keep the old way for the old ones.
- A document type is made with `src/contract.ts` and nothing else, the built-in ones too. If one needs more, make the contract better, so that everybody's types can do it. No other file knows a type by name.
- A type changes documents only through commands on an `Edit`. If a change would make existing documents invalid, raise the type's `version` and add a step to `upgrades`. Never edit a step that has been released.
- There is no agent, model or harness in the package. The viewer talks to an adapter, described in `types/agent.d.ts`. Nothing that comes over that channel may change a document or be shown as anything but text. `chat/` is an agent for the server of `npm start` and stays outside the package. It uses only what the package offers, by its public names, so that people can copy it.
- Everything in a document is hostile input. A change to `src/frame.ts`, `src/pass.ts`, `src/access.ts` or `src/web/bridge.js` needs a test that tries to get past it, as in `test/hostile.test.ts` and `test/access.test.ts`. Types themselves are trusted code. What is in their documents isn't, so a view escapes it.
- The texts in `skills/` are also what the tool `artifact_guide` gives to agents. Change them together with the tools they describe.
- `src/desktop.ts` hands full access to whoever opens `/start`. That is safe only behind workerd-desktop's gate, so `app.json` never gets `"access": "local"` while it does, and the check of the address stays.
- Secrets stay in `.dev.vars`, which is never committed.
