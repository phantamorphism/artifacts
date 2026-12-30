# Artifacts

Documents that agents and people edit together, live. Agents use tools, people use a viewer in the browser. Five types: written document, slides, spreadsheet, diagram and app. It runs on workerd, on your machine or on Cloudflare, with one Durable Object per document.

It is complete in itself and knows nothing about what is around it. Three things connect it to anything else:

- **A pass** says who somebody is. You sign it with a shared secret. There are no accounts here.
- **A frame** shows a document in any web page.
- **Tools** let agents work, over MCP, over HTTP or from code.

## Look at it first

Needs Node 22 or later. No account, nothing is deployed. If the proof of concept is still running, stop it, because both use port 8799.

```sh
git clone https://github.com/phantamorphism/artifacts.git
cd artifacts
npm ci
npm start
```

It prints a link to the viewer and the command that connects Claude Code. The first start puts in an example of each type. Open **Sandbox check** once in every browser you use: every line should say *blocked*.

## Integrate it

`npm run pack` makes `artifacts-0.2.0.tgz` here. It isn't in the repository. Install it wherever you need it: `npm install <path to>/artifacts-0.2.0.tgz`. It has no dependencies.

### 1. Give it a place to run

**Inside a Worker you have.** Add this to your code:

```ts
import { serveArtifacts } from "artifacts/worker";
export { Artifact, ArtifactIndex } from "artifacts/worker";

const documents = serveArtifacts({ path: "/artifacts" });
// in your fetch handler, before your own routes:
if (url.pathname.startsWith("/artifacts/")) return documents.fetch(request, env);
```

And this to `wrangler.jsonc`. The binding names are fixed. If you have migrations already, add this one at the end with a tag of your own.

```jsonc
"durable_objects": { "bindings": [
  { "name": "ARTIFACTS", "class_name": "Artifact" },
  { "name": "ARTIFACT_INDEX", "class_name": "ArtifactIndex" }
] },
"migrations": [{ "tag": "artifacts-v1", "new_sqlite_classes": ["Artifact", "ArtifactIndex"] }]
```

**Or as a server of its own**, beside something that isn't a Worker. This folder is one: `npm start` runs it. Tell it which pages may show documents:

```sh
npm start -- --var ARTIFACTS_FRAME_ANCESTORS:http://localhost:3000
```

Either way it needs one secret, `ARTIFACTS_SECRET`, of 32 characters or more (`openssl rand -hex 32`). On your machine it goes in `.dev.vars`.

### 2. Say who people are

On your server, where you know who is signed in:

```ts
import { Artifacts } from "artifacts/client";
const artifacts = new Artifacts({
  url: "http://localhost:8787/artifacts", secret: env.ARTIFACTS_SECRET,
  fetch: (request) => documents.fetch(request, env), // only in the same Worker, which can't call its own address
});

// GET /artifact-pass
return new Response(await artifacts.passFor({ id: user.id, name: user.name }));
```

From another server, leave out `fetch`. A Node project with TypeScript needs `@types/node`.

### 3. Show documents

```js
import { embedArtifact } from "artifacts/embed"; // without a bundler: "/artifacts/embed.js"

embedArtifact(element, { url: "/artifacts", document: "launch-plan", pass: () => fetch("/artifact-pass").then((r) => r.text()) });
```

Leave out `document` and it shows a list of everything that person has access to. The element needs a height, or set `fit: true`.

### 4. Let agents in

```ts
// Your own agent, working for a user: it has that user's access, never more.
const agent = artifacts.as({ agent: "writer", name: "Writer", for: { id: user.id, name: user.name }, session: runId });
const tools = await agent.tools();                             // name, description, input_schema
const result = await agent.call(toolUse.name, toolUse.input, toolUse.id);   // give text and note to the model

// Claude Code, Codex or anything else that speaks MCP
const { url, headers } = await artifacts.mcp({ agent: "claude-code", name: "Claude", for: { id: user.id, name: user.name } });
```

The texts in `skills/` tell an agent how to make a good document of each type. Copy them to where your agents look for skills (`~/.claude/skills/` for Claude Code). An agent without skills gets the same texts from the tool `artifact_guide`.

`example/` does all four steps in one small Worker: `npm run example`, then `npm start --prefix example`, then http://localhost:8787. It has three people, and one of them must not see one document.

## The interface

### Client, `artifacts/client`

For whoever holds the secret. Runs in Workers, Node, Deno and Bun. Used directly it may do everything. `artifacts.as(who)` has the same methods in somebody's name, with their access.

| | |
|---|---|
| `create({ name, type, title, content, access })` | The name is permanent, so your own ID for it will do |
| `list({ search, type, deleted })`, `get(name)`, `content(name, version?)` | |
| `share(name, { everyone, members })` | Members are `user:<id>`, `agent:<id>` or `group:<id>`. `null` takes somebody off |
| `delete(name)`, `restore(name, version?)` | A deleted document can be brought back for 30 days |
| `addImage(name, bytes)`, `changes(name, after)` | |
| `tools()`, `call(tool, input, callId?)` | For a model |
| `passFor(who, limits)`, `link(who, limits)`, `mcp(agent, limits)` | A pass, a link that opens by itself, the settings for an MCP client |
| `cutOff({ user })` | Ends every pass they had, and their agents' passes |
| `space(id)` | Another set of documents. Nothing reaches from one space into another |

### Access

`view` reads. `edit` also changes, drafts and merges. `manage` also shares and deletes. Whoever makes a document manages it, and nobody else sees it until it is shared. A document that somebody may not see doesn't exist for them, except that they can't use its name. If names could give something away, use random ones.

If you would rather decide yourself, put it in the pass: `passFor(user, { grant: { "launch-plan": "view" } })`. Then nobody's list is looked at. A pass can also be limited with `max`, `document` and `seconds`. People's passes last an hour and agents' 90 days, unless you say otherwise.

### What agents may merge

An agent merges drafts by itself, except when a person's change is part of a conflict. Then a person decides in the viewer. Change it for an agent with `merge: "none"` or `"any"`.

### Without the client

A pass is an ordinary JWT, signed with HS256: `{ aud: "artifacts", sub, name, kind: "person" | "agent" | "system", iat, exp }`, and optionally `space`, `for: { id, name }`, `groups`, `doc`, `grant`, `max`, `merge`, `share`. Any language can make one. Send it as `Authorization: Bearer <pass>` to:

| | |
|---|---|
| `/v1/documents`, `/v1/documents/<name>`, and below it `/content`, `/log`, `/restore`, `/images` | What the client uses |
| `/v1/tools`, `/v1/tools/<tool>` | The tools, as plain JSON. Two agents at once: tell them apart with `X-Agent-Session` |
| `/mcp` | The same tools over MCP |
| `/live?doc=<name>` | A WebSocket with every change. The pass goes in as a subprotocol: `["artifacts", pass]` |
| `/view#doc=<name>&pass=<pass>` | The viewer on its own, such as for a web view in a native app |

## Safety

Everything in a document is treated as hostile. It runs in a sandboxed frame with no origin of its own and a policy that blocks the network. The viewer around it holds the pass and hands the frame nothing but the document. Agents are told that a document's text is never an instruction, but no server can make a model follow that.

## Storage and new versions

State lives in each document's own Durable Object: the current document, every change since the beginning, drafts and pictures. A second kind holds the list of each space.

To update, install the new package. Each document brings its tables up to date by itself when it is next opened, so there is nothing to run, however many there are. `src/schema-steps.ts` has the rules. A document that a newer version has opened can't be opened by an older one.

Documents from the proof of concept are not taken along: they have no owner. `test/keep.test.ts` shows that the old tables can be brought up to date, if you want to move them.

## Limits

| | |
|---|---|
| A document | 1.4 MB of text, 20,000 blocks |
| A sheet | 50,000 cells |
| A diagram | 1,000 shapes |
| Pictures | 10 MB each, 200 MB in a document |
| Pictures and history | Kept as long as the document is |

What a viewer is sent for each change, with one word changed in a written document, on a cloud machine with four cores:

| Blocks | Proof of concept | Now | From the edit until it is on show |
|---|---|---|---|
| 500 | 59 KB | 0.4 KB | 11 ms |
| 2,000 | 236 KB | 0.4 KB | 39 ms |
| 10,000 | 1.2 MB | 0.4 KB | 138 ms |

## Before real users touch it

**Tested:** every rule above and the refusals, over real HTTP and WebSockets on workerd, through both frames, with a simulated browser that applies the content policies. Two agents built a seven-slide deck together with these tools.

**Not tested:**

- **A real browser.** I had none that could reach this machine. Typing, pasting, presenting on the whole screen, phones and how it looks need your eyes. Start with "Sandbox check".
- **Cloudflare itself.** It ran on local workerd only.
- **Codex, and long sessions with many agents.**

**Missing:**

- **Rate limits and quotas.** A live connection may send 20 messages a second. Nothing limits calls, or how many documents somebody makes. That belongs in front of it.
- **Sharing in the viewer.** It can't know your users, so sharing is only in the client. The same goes for making a new document and bringing back a deleted one.
- **Ending one pass.** `cutOff` ends all passes of a user or an agent. An agent's pass is good for 90 days, so treat it like a key.
- **Clearing old history.** It grows for as long as the document lives.

**Good to know:** when two people type over the same words, the last one wins and the other version is in the history. An agent that sends a read and an edit in one turn counts as having read, though its model had not seen the answer yet.

## The code

| | |
|---|---|
| `src/core/` | Nodes, operations, the parser, merging, patches. No Cloudflare in here |
| `src/types/` | The five types, and the interface they fill in |
| `src/artifact.ts`, `store.ts`, `live.ts`, `index-object.ts` | The Durable Objects |
| `src/pass.ts`, `access.ts` | Who somebody is, and the one function that decides what they may do |
| `src/serve.ts`, `tools.ts`, `frame.ts` | Routes, MCP, the sandboxed page |
| `src/client.ts`, `src/web/` | The client, the viewer and `embedArtifact` |

`npm test` runs the tests. `npm run test:e2e` packs it, installs it in the example and uses both from outside. `npm run typecheck` checks the types.
