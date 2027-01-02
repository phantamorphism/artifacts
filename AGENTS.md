# Working on this code

README.md says what this is, how it is used, and which file does what. This page is for changing it.

## Commands

Node 22 or later. Run `npm ci` first.

| | |
|---|---|
| `npm start` | The server and viewer on http://localhost:8799. Its data is in `.wrangler/state` |
| `npm test` | Builds, then runs the tests of the viewer (`test/dom`), the chat's helper (`test/helper`) and the server (`test/*.test.ts`) |
| `npm run typecheck` | Types |
| `npm run test:e2e` | Packs it, installs it in `example/` and tests both from outside |
| `npm run pack` | Makes the installable `artifacts-<version>.tgz` |

Before you push, run `npm test` and `npm run typecheck`. Run `npm run test:e2e` too if you changed the package, the client, the routes or the example.

## Versions

Every merge to main gets the next small version, as a tag such as `v0.3.1`, from `.github/workflows/versions.yml`. Once a day the same file brings in small new versions of the projects this one uses, if the tests pass. So nobody raises the last number. If a change may ask for changes in a project that uses this one, or looks different there, raise the middle number of `version` in `package.json` in the same pull request. [How it works](https://github.com/phantamorphism/workerd-desktop/tree/main/.github/actions/versions).

## Rules of the code

- `src/web.gen.ts` and `dist/` are made by the scripts and not committed. Change `src/web/` or `skills/`, never the generated file. If an editor or `npm run test:server` misses it, run `npm run build`.
- The package has no runtime dependencies. `src/core/` has nothing of Cloudflare in it.
- Tables change only by adding a step at the end of `src/schema-steps.ts`. Never edit a step that is there.
- What a change's hash is made of, in `src/core/chain.ts`, never changes, because every hash that exists would be wrong. If a change gets a new field, raise `v` for the new ones and keep the old way for the old ones.
- A document type is made with `src/contract.ts` and nothing else, the built-in ones too. If one needs more, make the contract better, so that everybody's types can do it. No other file knows a type by name.
- A type changes documents only through commands on an `Edit`. If a change would make existing documents invalid, raise the type's `version` and add a step to `upgrades`. Never edit a step that has been released.
- `artifacts/worker` has no agent, model or harness in it. The viewer's chat talks to an adapter of the page around it, described in `types/agent.d.ts`, or to what the host hands to `serveArtifacts({ chat })`, described in `types/chat.d.ts`. Nothing that comes over either may change a document or be shown as anything but text. The plugins in `chat/` are a part of their own, `artifacts/chat`, and a plugin is made with that contract and nothing else.
- The viewer is made of Palette, and `package.json` names the version. `scripts/web.mjs` puts Palette, its letters and everything in `src/web/` into one script and one stylesheet, so the page needs nothing else and its content policy stays as it is. Colors, sizes and fonts are Palette's tokens. What Palette lacks is added there, in its own repository. The mark of an agent is one path, in `src/web/parts/agent.js`.
- `chats/` puts the chat component into the viewer, public as `artifacts/chats`. This server uses it. What the component lacks is added there, in its own repository, and `package.json` names the version. `test/chats.test.ts` tries to get past the limits of a pass in it, and opens the chats in `test/saved-chats.json`, which an earlier version has written. What is in that file stays as it is.
- Pointing at a part to change it is drawn by the chat component. `src/web/parts/in-place.js` says what there is to point at, and everything in that comes from the view that the server sent. The frame says only where its parts are, where the mouse is in it and that it has scrolled, each of them checked in `fromFrame`, and a document with scripts of its own none of that. What a part is called is a name beside content for a model, so it goes through `unmarked`. A change to this needs a test that tries to get past it, as in `test/dom/in-place.test.mjs`.
- No number in `chats/limits.ts` is there by itself: a limit on the chat is set by whoever pays. What is set and can't be read stops the chat, and is never left out.
- A program that the helper runs gets the documents' tools and nothing else, and ends when the helper does. `test/helper` tries both, and `test/helper/chats.test.mjs` with the real Claude Code and Codex. So have both installed when you bring in another version of the chat component, because what isn't there is skipped. They need no sign-in for it. When one of them gets a new version, check what tools it has: for the earlier chat its flags are in `chat/helper.mjs`. Whatever starts a process here starts it with `leashed`.
- Only `/v1/sign-in` looks at proof from outside, and everything else takes passes. A plugin in `identity/` is made with `types/identity.d.ts` and nothing else, and `artifacts/worker` has none in it. Without `signIn` there is no page to sign in, and nobody is ever shown one that leads nowhere. A change to `src/sign-in.ts` or `identity/` needs a test that tries to get past it, as in `test/sign-in.test.ts`. An issuer and the IDs behind it are in the hashes of the history, so how an ID is written never changes.
- An agent never gets to see, end or change a connection, and no tool of its own does that. Who may is decided by `mayEndConnections` and nothing else. The ID of a connection is made of the claims of its pass, so how it is made never changes: every ended one would count again. A change to `src/connections.ts` needs a test that tries to get past it, as in `test/connections.test.ts`.
- Everything in a document is hostile input. A change to `src/frame.ts`, `src/pass.ts`, `src/access.ts`, `src/deleted.ts`, `src/web/bridge.js` or `chat/helper.mjs` needs a test that tries to get past it, as in `test/hostile.test.ts`, `test/access.test.ts`, `test/deleted.test.ts` and `test/helper/`. Types themselves are trusted code. What is in their documents isn't, so a view escapes it.
- What is counted in `src/limits.ts`, and for whom, is made only of what a pass proves, never of what a request says of itself. A new way in, or a new way to make something, counts there too. Nothing is written for it and nothing else is asked, because it happens with every call. A change to it needs a test that tries to get past it, as in `test/limits.test.ts`.
- Who a document is shared with, and the log of that in `src/sharing.ts`, are only for those who manage it, because names and IDs are private. So neither goes into the history, a `hello` or any message that others get, and nobody gets a list of who has signed in. A change to that needs a test that tries to get at them, as in `test/sharing.test.ts`.
- The texts in `skills/` are also what the tool `artifact_guide` gives to agents. Change them together with the tools they describe.
- `desktop/` is an app for Cell around any document types, public as `artifacts/desktop`, and `src/desktop.ts` is the one of this repository. It hands full access to whoever opens `/start`. That is safe only behind Cell's gate, so an `app.json` never gets `"access": "local"` while it does, and the check of the address stays, and so does the one of what a proxy or a tunnel adds. The person there is `user/me` in every history, so that ID never changes. Their name comes from a job of Cell's and may be missing, late or another one tomorrow, so nothing may depend on it: whose something is, the viewer knows from `by`, never from a name. It lets in the name that Cell gives this app, and only Cell's own page may frame it, never everything under `.cell.localhost`, because other apps are there too. `public` there names `/files/` and nothing else: whoever is on the computer can ask for what is in it, and only the key in a picture's address protects it.
- Secrets stay in `.dev.vars`, which is never committed.
