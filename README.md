# Artifacts

Documents that agents and people edit together, live. Agents use tools, people use a viewer in the browser. A document type is a contract: what is in a document, what can be done to it, how it looks. Five come with it (written document, slides, spreadsheet, diagram and app), and you can add your own. It runs on workerd, on your machine or on Cloudflare, with one Durable Object per document.

It is complete in itself and knows nothing about what is around it. Five things connect it to anything else:

- **A pass** says who somebody is. You sign it with a shared secret, or a plugin makes it for who has signed in somewhere else. There are no accounts here.
- **A frame** shows a document in any web page.
- **Tools** let agents work, over MCP, over HTTP or from code.
- **A type** adds a kind of document.
- **A chat** beside the document, with a plugin that decides what answers: Claude Code or Codex on your machine, or a model over an API.

## Look at it first

Needs Node 22 or later. No account, nothing is deployed. If the proof of concept is still running, stop it, because both use port 8799.

```sh
git clone https://github.com/phantamorphism/artifacts.git
cd artifacts
npm ci
npm start
```

It prints a link to the viewer and the command that connects Claude Code. If Claude Code or Codex is installed and signed in on this machine, it answers in the viewer's chat, without a key. See [The chat of this server](#the-chat-of-this-server) for others. The first start puts in an example of each type. Open **Sandbox check** once in every browser you use: every line should say *blocked*.

### As a desktop app

It also runs in [Cell](https://github.com/phantamorphism/workerd-desktop), in a window of its own. `app.json` says how. Once you have the `cell` command, which [Cell's own page](https://github.com/phantamorphism/workerd-desktop#run-it) explains, run this here after `npm ci`:

```sh
cell .                 # in Cell's manager, where it stays in the list
cell . --standalone    # by itself, with documents of its own
```

- **Whoever sits at the computer** is the one person there, and may do everything. No link, pass or sign-in is needed, because Cell lets in only the app's own windows. They go by the name of their account on the computer, and their ID is `me` whatever that name is.
- **Nobody else can be that person.** `/start` hands out their pass. It answers only behind Cell's gate, at the app's own address, and never to a request that came through a proxy or a tunnel. Something that lets people in from outside has to keep `/start` and Cell's session away from them, and have them sign in as [below](#or-let-people-sign-in-without-an-app-around-it).
- **So agents from outside can't connect**, such as Claude Code over MCP. Use `npm start` here for that.
- **The chat works there too.** `app.json` starts the helper for Claude Code and Codex beside the app, over a Unix socket. It needs Node 22 or later, and without it only those two are missing. API keys and the other settings of [the chat](#the-chat-of-this-server) are secrets in the app's settings in Cell.
- **In a browser it works too**, when you open Cell's manager in one. A document's frame has no session there, so `"public": ["/files/"]` in `app.json` lets Cell hand out pictures without one. Each picture still asks for its own key, which only somebody who can open the document gets.
- **It needs Cell 0.1.2 or later.** An older one stops at `unknown field "public"` and doesn't start it. Its documents stay, so update Cell and start it again.
- **Its documents are its own.** They are where Cell keeps an app's data, not in `.wrangler/state`.
- **On a Mac the window is Safari's engine**, so what [Safety](#safety) says about Safari holds.

After an update, run `npm ci` again before you start it.

An app with document types of your own is the same with your types handed in. Your app's Worker is this, and its `app.json` is like the one here, with an `id` of its own. Two apps with one `id` would share their data. For the person's name it needs the job `account-name`, whose command may be just `["id", "-F"]` on a Mac. Without it the viewer says "You".

```js
import { builtInTypes, serveDesktop } from "artifacts/desktop";
import { id } from "./app.json";

const app = serveDesktop({ id, types: [checklist, ...builtInTypes] });
export class Artifact extends app.Artifact {}
export class ArtifactIndex extends app.ArtifactIndex {}
export class Chat extends app.Chat {}
export class ChatDesk extends app.ChatDesk {}
export class Desk extends app.Desk {}
export default { fetch: app.fetch };
```

- **A viewer that your type brings** works there. The gate wants the window's session, and a document's frame has none, so its script comes inside the frame's page: `viewers: "inline"` in `serveArtifacts` does that, for any server behind such a gate.
- **Documents of a server that wrangler ran** come along with `node scripts/bring-over.mjs <its state folder> <the app's folder>`, with history, drafts and pictures. For that, `app.json` files the two classes under what wrangler calls them: `"Artifact": { "storageKey": "<name in wrangler.jsonc>-Artifact" }`, and the same for `ArtifactIndex`. It only reads the server's folder, and the app must not run.

## Integrate it

`npm run pack` makes `artifacts-<version>.tgz` here. It isn't in the repository. Install it wherever you need it: `npm install <path to>/artifacts-<version>.tgz`. It has no dependencies.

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

### Or let people sign in without an app around it

Where no app of yours knows who is signed in, something else can say so. A plugin looks at its proof, and the server swaps that for a pass. Without one, a person comes in with a pass from your app, or as the one person at the computer, and there is no page to sign in.

```ts
import { cloudflareAccess } from "artifacts/identity";

const documents = serveArtifacts({ signIn: { with: [cloudflareAccess({ team: "https://your-team.cloudflareaccess.com", audience: env.ACCESS_AUD })] } });
```

The server of `npm start` takes the same two from `ARTIFACTS_ACCESS_TEAM` and `ARTIFACTS_ACCESS_AUD`. `npm run try-sign-in` shows it on your machine, with a stand-in for Cloudflare Access and documents of its own.

- **Put Cloudflare Access in front of `/v1/sign-in` and nothing else.** That is the only address that looks at its token. Everything else needs a pass, as before. A document's frame, its pictures and agents have no cookie for Access, so it would turn them away.
- **Access decides who is let in at all.** Whoever it lets through gets a pass, and sees what is shared with everyone in the space. Documents made with `share: "manage"`, as with `npm start` and in Cell, are shared with everyone. So look at what is there before you turn this on.
- **Somebody's ID is the issuer and their ID there**, such as `access:7335d417`, never their email address. Share with `user:access:7335d417`. It is in the history for good, so it says nothing that changes: not the name of your team at Access, nor theirs. Access gives somebody another ID when it removes and adds them again, or in another account of Cloudflare's. Then they are somebody new here, until you link that login to who they were. If your app signs passes for the same space, none of its own IDs may begin with `access:`.
- **Their name** comes from `custom.name` in the token, if your Access application passes that on, and otherwise from the part of their address before the @.
- **A pass lasts an hour**, or `seconds`, and never longer than the sign-in. Somebody you remove in Access is out after that, and at once with `cutOff` as well.
- **Another way to sign in** is a plugin of your own: `{ issuer, who(request, env) }`. `checkToken` and `keysAt` check any JWT with public keys. `types/identity.d.ts` says what it has to do.

**Two logins of one person** are two people until you say otherwise, by hand:

```sh
npm run people                                # who has signed in
npm run people -- link access:7335d417 me     # this login is "me" from now on
npm run people -- unlink access:7335d417
```

`artifacts.logins()`, `linkLogin(login, person)` and `unlinkLogin(login)` do the same. What the login was given or had made goes over to that person. This is also how documents from before there was a sign-in find their owner. In the history, and for undo, what was changed under the old ID stays under it, and so do its chats. Nobody is linked because an email address is the same: whoever controls that address somewhere else would then be them.

### 3. Show documents

```js
import { embedArtifact } from "artifacts/embed"; // without a bundler: "/artifacts/embed.js"

embedArtifact(element, { url: "/artifacts", document: "launch-plan", pass: () => fetch("/artifact-pass").then((r) => r.text()) });
```

Whoever manages a document can also share it there, see [Sharing](#sharing-in-the-viewer). `sharing: false` leaves that out, if your page does it itself.

With `document` it shows that one and no list. Leave it out and it shows everything that person has access to, in its folders, with a search, in a list that they can put away. The element needs a height, or set `fit: true`.

### 4. Let agents in

```ts
// Your own agent, working for a user: it has that user's access, never more.
const agent = artifacts.as({ agent: "writer", name: "Writer", for: { id: user.id, name: user.name }, session: runId });
const tools = await agent.tools();                             // name, description, input_schema
const result = await agent.call(toolUse.name, toolUse.input, toolUse.id);   // give text and note to the model

// Claude Code, Codex or anything else that speaks MCP
const { url, headers } = await artifacts.mcp({ agent: "claude-code", name: "Claude", for: { id: user.id, name: user.name } });
```

Each agent that connects this way is in the viewer, in the menu under its person's name, where they can end it. See [The agents that are connected](#the-agents-that-are-connected).

The texts in `skills/` tell an agent how to make a good document of each type. Copy them to where your agents look for skills (`~/.claude/skills/` for Claude Code). An agent without skills gets the same texts from the tool `artifact_guide`.

`example/` does all of this in one small Worker, with two types and an agent of its own: `npm run example`, then `npm start --prefix example`, then http://localhost:8787. It has three people, and one of them must not see one document.

## Add a document type

```ts
import { command, defineType, EditError, escape, escapeAttr, only } from "artifacts/type";

export const checklist = defineType({
  name: "checklist", label: "Checklist", about: "Things to do, ticked off together.", guide: "## A good checklist\n…",
  schema: { root: "checklist", elements: {
    checklist: { children: ["item"], attribute: only({ title: null }) },
    item: { text: "plain", attribute: only({ done: /^yes$/ }) },
  } },
  start: (title) => `<checklist title="${escapeAttr(title)}"></checklist>`,
  title: (doc) => doc.nodes.get(doc.root)!.props.title ?? "",
  commands: {
    tick: command({
      description: "Tick an item off.", inView: true,
      input: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
      run(edit, { id }) {
        if (edit.node(id)?.kind !== "item") throw new EditError("no_such_node", `there is no item ${id}`);
        edit.set(id, "done", "yes");
      },
    }),
  },
  view: (doc) => `<ul>${doc.nodes.get(doc.root)!.children.map((id) => doc.nodes.get(id)!).map(({ id, props }) =>
    `<li data-id="${id}"><button data-command="tick" data-command-input="${escapeAttr(JSON.stringify({ id }))}">${props.done ? "✓" : ""}</button> ${escape(props["#text"] ?? "")}</li>`).join("")}</ul>`,
});
```

Hand it to the server, and export classes made from the two that come back, because the documents have to know the type too:

```ts
import { builtInTypes, serveArtifacts } from "artifacts/worker";

const documents = serveArtifacts({ path: "/artifacts", types: [...builtInTypes, checklist] });
export class Artifact extends documents.Artifact {}
export class ArtifactIndex extends documents.ArtifactIndex {}
```

`src/contract.ts` says what every part is for, and `example/checklist.ts` is a whole one. `example/board.ts` is one that draws with a script. What to know before you start:

- **A command comes down to a few operations** on a tree of nodes: insert, set, add, rename, move, remove. That is why your type has history, drafts, merging, live viewers and protection against stale edits without a line about them.
- **Agents get each command as a tool**, `artifact_checklist_tick` here, and your guide from `artifact_guide`. They can also edit the markup and move parts, as in any type. If markup isn't a good way to read it, give the type a `read`, and then only its commands change it.
- **A new one is made from a card** in the viewer, with the type's `label`, its `about` and its `icon`, large. To show what one looks like instead, give the type a `preview`: a few lines and shapes on a sheet of 160 by 100, as in `example/checklist.ts`. The viewer colors them for light and dark.
- **A question that reading doesn't answer** goes into `queries`: `{ path: query({ description, input, run(doc, { from, to }) { … } }) }`. Agents get each as a tool too, marked as one that only reads, so somebody who may only view can ask. It returns text, or `{ text, read: ids }` with the nodes that it shows whole.
- **People** type into elements with `data-edit` and press those with `data-command`. A press runs only commands with `inView`, with that person's access.
- **A new document has to be begun by somebody, and that can be a person.** In a sheet they type into the empty grid, which `page` draws: the view for the page that people look at now. An earlier version and the HTTP interface have the `view`, with nothing in it that isn't in the document. In a diagram they press a button. For a type where neither works, such as an app, `starter` is something small that works, and the viewer offers it as long as the document is empty.
- **Enter ends typing, unless the type says what it begins.** `enter: { h1: "p", p: "p", li: "li" }` makes it go on in a new element, with what was behind the cursor. Backspace in an empty one takes it out again.
- **The title is changed in the viewer's bar.** That sets the attribute `title` of the outermost element. If your `title(doc)` reads it from somewhere else, say in `retitle(edit, title)` how it is changed, or people aren't offered it.
- **People can point at every element with `data-id`** and [say there what should change](#changing-something-in-place). It goes by its words. One that holds none, such as an arrow, can say in `data-called` what it is.
- **The history says what was changed** by the first words in it. Where a part holds none, such as an arrow, or they say too little, such as a number in a cell, `named(doc, id)` returns what people call it.
- **`input` is JSON Schema**, and it is checked before your code runs. A keyword that isn't checked is refused when the server starts, and so is any other mistake in a contract.
- **Your type is trusted, its documents are not.** It runs in your server like the rest of your code. What is in a document can come from anybody who may edit it, so escape it in `view`. The frame around it would still stop a script that gets through.
- **An error in your code** refuses the call, writes nothing and goes to the server's log.

### Draw it with a script of your own

A view is HTML and CSS. For what that can't do, such as dragging things around or a library that draws, give the type a viewer. It has two parts, the script for the browser and what the script gets of a document:

```ts
import script from "./board.viewer.js"; // as text: a rule in wrangler.jsonc, see example/

viewer: { script, data: (doc) => ({ notes: notesOf(doc) }) }, // any JSON
```

```js
// board.viewer.js, in the browser
artifact.viewer((element, now) => {
  const drawing = draw(element, now.data.notes, { dark: now.theme === "dark", fixed: !now.editable });
  drawing.onMove = (id, x, y) => artifact.run("move", { id, x, y }); // a command with inView

  return {
    update(now) { drawing.show(now.data.notes, { dark: now.theme === "dark", fixed: !now.editable }); },
    end() { drawing.destroy(); },
  };
});
```

| | |
|---|---|
| `now` | `{ data, before, editable, theme, user, changed }`, all there is to know at one moment. `before` is only there in a comparison, see below |
| `update(now)` | Called when any of it is new: a change by anybody, another theme, other access. The script goes on running. Without `update` it is ended and started again |
| `artifact.run(command, input)` | Runs a command in the name of whoever is looking, with the same checks as a press in a view. Resolves with `{ ok, text }` |
| `artifact.select(ids, text)` | What is selected, for the agent beside the document |
| `artifact.image(ref)` | The address of a stored picture |

The types are in `artifacts/viewer`. What to know:

- **The script is the type's, so it is trusted. The document isn't.** The frame lets in this one script, by an address that has its fingerprint in it. So nothing in a document runs, even if your script puts it into the page as HTML. The data holds text as people wrote it, so still show it with `textContent`.
- **It can fill its frame.** `100vh` is all that can be seen of it: the frame ends above the viewer's bar at the foot, and gets larger when that bar goes.
- **It is as shut in as everything else in the frame:** no requests, no storage, no `eval`, no workers, no downloads. WebRTC is not blocked for a type's viewer, because the script is yours. Styles, fonts and pictures have to be in the script or the type's `css`, fonts as `data:`. The viewer's own letters, `var(--sans)`, `var(--title)` and `var(--code)`, are there beside them.
- **Bundle it into one file that isn't a module**, such as with `esbuild --bundle --minify --format=iife`. A browser fetches it once and keeps it until it changes, so it may be large. Anybody can fetch it, so it holds no secrets.
- **Somebody who may only view, an earlier version and a merged draft** come with `editable: false`. Then `run` sends nothing. The history and drafts are drawn like the document.
- **HTML elements with `data-id`** light up when that part changes, and text marked in them counts as selected, as in a view. For SVG, a canvas, or a library that draws later, use `now.changed` and `artifact.select`. `data-edit` and `data-command` belong to views and do nothing in what a script draws.
- **`view` is still needed.** It is on show, and works, where the script doesn't start, and it is the `html` of the HTTP interface. A type with a viewer can't have `presents`, nor `data`, which is for documents that bring scripts.

### Show what a draft changes

For a type that only has a view, `compares: true` is all it takes. Then a draft has the button **Changes**: the words that merging it would bring are marked, in the color of whoever wrote them, those that go are struck out, and so is a part that would be deleted. An earlier version shows in the same way what was changed in it. It goes by `data-id`, so give one to every part that can change by itself. The built-in types have it, except for `app`, whose documents draw themselves.

If your own viewer can draw two versions at once, say so there, and people get a button for it, **Changes** in a draft and **What changed** in an earlier version:

```ts
viewer: { script, compares: true, data: (doc) => ({ notes: notesOf(doc) }) },
```

```js
update(now) { drawing.show(now.data.notes, { before: now.before?.notes }); } // before is only there while they compare
```

| | `now.before` | `now.data` |
|---|---|---|
| In a draft | Main, as it is now | Main with the draft merged into it |
| In an earlier version | That version | Now |

- **It shows what a merge would do**, which isn't the same as the draft next to main. A draft lacks what main has got since it was made, and that would look as if the draft took it away. Where both changed the same thing, the result has what is in main, and the page says how many of those there are.
- **Both are live.** A change to the draft or to main comes as an `update`. Only lines that changed are sent, and nothing extra while nobody compares.
- **It is only to look at,** so `editable` is `false`.
- **Both come from your `data`,** so a thing that is in both has the same ID in both.

Leave out `compares` and there is no button. `example/board.ts` has it.

### When a contract changes

Adding a command, changing the view or allowing more needs nothing. When documents that exist wouldn't fit any more, raise `version` and say how they get there:

```ts
version: 2,
upgrades: { 2: (edit) => { for (const node of [...edit.doc.nodes.values()]) if (node.kind === "item") edit.set(node.id, "priority", "normal"); } },
```

Each document takes the steps it is missing when it is next opened, and the history shows it. Its drafts do the same, and an earlier version is shown in the shape it would have now. For a draft to still merge, both sides have to agree on what is the same thing. So change nodes with `set` and `rename` instead of replacing them, and if a step puts in several of a kind, give each an ID that comes from what it belongs to: ``edit.insert(place, "row", {}, `row-${item.id}`)``. A step that doesn't is refused. If a step fails, that document stays as it was and says why. A server with an older version of the type leaves it alone.

If you take a type away, its documents stay. They are in the list, can be shared and deleted, and say what is missing. They open again when the type is back. So a type's name is permanent.

## The chat of this server

`npm start` and the desktop app have the [chat component](https://github.com/phantamorphism/chat-component) in the viewer, where it opens beside the document. Everybody has many chats, can search and delete them, and has one that starts, tells, reads and stops the others and goes on by itself when they are done.

- **Chats belong to a person,** not to a document. They are kept on the server, and what is open goes along with each message. So give each person an ID of their own: whoever shares one shares the chats.
- **What answers has the access of whoever wrote last in that chat,** with every limit of their pass, and never `manage`. When that pass runs out or is withdrawn, it can do nothing more, and the main chat stops going on by itself.
- **Others see it at work** in a document only until its answer is done.
- **A pass for one document** has chats of its own, and a pass that is only good for looking has none.
- **Claude Code and Codex** answer through the helper, with the sign-in that they have on its machine. Each gets the documents' tools and none of its own: no shell, no files, no web, and nothing of your settings, servers, hooks, skills, `CLAUDE.md` or `AGENTS.md`. Codex has to be 0.179 or later, because an older one can't leave its own tools out. It gets nothing to do then, and the chat says so.
- **A message can be edited** after it was sent, with **Edit** below it or the up arrow in the empty field. It gets a new answer, and the version before is kept with everything that came after it: two arrows at the message go between them. What was changed in a document stays changed. The chat says so before the edit is sent, and **Undo** takes it back.
- **`ARTIFACTS_CHAT`** picks `anthropic`, `openai`, `claude-code`, `codex` or `workers-ai`, or `off`. Without it, people pick in the chat. `ARTIFACTS_CHAT_MODEL` is the model until somebody picks another. It goes to whichever answers, so set `ARTIFACTS_CHAT` with it.
- **Chats from before version 0.11** open as they were. Going back to an older version is no good after a message was edited: it shows all versions in a row, as if each had been said. So copy the data first if you may want to go back.
- **A message can be spoken**, and an answer read aloud, where the browser can do that. What was said comes into the field and isn't sent by itself. The chat says where the sound goes, and asks before it leaves the device. [Its README](https://github.com/phantamorphism/chat-component#speaking-and-listening) has the details. In a page that embeds the viewer, the frame doesn't pass the microphone on, so there the chat says that it isn't possible.
- **A page that brings an agent of its own** has the panel for that, as before.

### Changing something in place

Somebody points at a part of a document, such as a heading, a shape or a cell, writes there what they want, and sees it change there. The chat needn't be open.

- **With the mouse,** a sign appears at the part one is over. Press it, write, and press Enter.
- **With the round button** beside the field at the foot, with the one below the field of an open chat, or with Ctrl+E (⌘E on a Mac), everything can be pressed until one is done. That also works with a finger.
- **With the keyboard,** Ctrl+E starts at the part where the cursor is. Up and down go along, right goes into a part, such as a list or a slide, and left to what it is in, up to the whole document. Escape ends it.
- **What can be pointed at:** in written documents and slides each heading, paragraph, point, picture and cell, and the list, table or slide that it is in. In a sheet each cell, also one that isn't there yet, and rows and columns. In a diagram shapes and arrows. An app, and a type that draws with a script of its own, only as a whole.
- **It is an ordinary message** to the chat that was last on show, so what was said above holds: the agent changes the document with that person's access, others see it as it happens, and **Undo** takes it back.
- **Only where somebody may change something now.** Not with a pass for looking, in an earlier version, in a draft that was merged, or while two versions are compared.
- **What the agent hears** is the name of the document, the ID of the part and the words in it, marked as content. All of that comes from the server. The document's frame is only asked where its parts are, and it can't press or say anything for somebody.

### How much the chat may use

What people ask for is billed to whoever's key or account is behind the chat. **Nothing is limited until you set something**, because how much is right depends on who pays:

| Setting | |
|---|---|
| `ARTIFACTS_CHAT_ANSWERS_A_DAY`, `ARTIFACTS_CHAT_ANSWERS_A_MONTH` | How many answers one person gets. One that the main chat gives by itself counts too |
| `ARTIFACTS_CHAT_TOKENS_A_DAY`, `ARTIFACTS_CHAT_TOKENS_A_MONTH` | How many tokens the models may read and write for them, without what comes from their cache |
| `ARTIFACTS_CHAT_DOLLARS_A_DAY`, `ARTIFACTS_CHAT_DOLLARS_A_MONTH` | What that may cost, such as `2.50` |
| `ARTIFACTS_CHAT_PRICES` | What models take for a million tokens, in dollars: `<model>=<read>/<written>`, with spaces between several, such as `big=5/25 small=1/5`. `5/25` without a name is for every other model. A third and a fourth number are for what is read from the model's cache and what is put there |

They go where the [limits on calls](#how-much-one-may-ask) go: in `vars` in `wrangler.jsonc`, as `npm start -- --var ARTIFACTS_CHAT_ANSWERS_A_DAY:100`, or in the app's settings in Cell. `off` is the same as leaving one out.

- **People see what they have used** under the list of chats, with or without a limit. From four fifths of one on it is also above the field. When it is reached, the chat says which one it was and when there is more, and keeps what they write.
- **It counts for a person,** by their ID, over all their chats, spaces and passes. Nobody sees what others have used. Days and months begin by UTC.
- **An answer that is going on** ends when tokens or money run out, before the model is asked again. So it can go over by one request.
- **With a limit on money, a model needs a price,** unless it is asked through OpenRouter, which says what it took. Without one it isn't asked. Claude Code and Codex with a subscription cost nothing for each answer, so limit answers or tokens there.
- **A setting that isn't a number** is an error that the chat shows instead of an answer, so that no limit is quietly missing.

A host of its own can hand `limits` and `price` to `serveChats`, also as functions, for different people. Then these settings aren't looked at.

A host of its own takes it from `artifacts/chats`:

```ts
import { serveChats } from "artifacts/chats";

const documents = serveArtifacts({ path: "/artifacts", chats: "/chat" }); // tells the viewer where the chat is
const chats = serveChats({ path: "/chat", mount: "/artifacts", documents: (request, env) => documents.fetch(request, env) });
export class Chat extends chats.Chat {}
export class ChatDesk extends chats.Desk {}

// in fetch: if the path starts with /chat/, return chats.fetch(request, env)
```

The viewer needs both on one origin. The Worker needs the bindings `CHATS` for `Chat` and `CHAT_DESKS` for `ChatDesk`, both in a migration under `new_sqlite_classes`, as in `wrangler.jsonc`. For Claude Code and Codex, start the helper of `chat-component/helper` beside the server and give the Worker its address as `CHAT_HELPER` and the secret between them as `CHAT_HELPER_SECRET`, as in `scripts/start.mjs`. That one is a package of its own, because it brings programs along.

To run it beside another server of this kind, in a folder of its own: `npm start -- --port 8802`.

## The earlier chat

The chat that was in the viewer before. This server no longer uses it. It is still in the package for hosts that do, and nothing about it has changed. It needs no storage, and remembers nothing after a reload.

A panel beside the document, where people say what they want and see it change. What answers edits the document directly, with the access of whoever asks, and **Undo** takes it back. With no document open, it is asked for a new one. In **New document** it can be asked for a first version.

```ts
import { chat } from "artifacts/chat";

const documents = serveArtifacts({ path: "/artifacts", chat: chat() });
```

The viewer finds it by itself, wherever it is shown. Five plugins come with it. The first that finds what it needs in `env` answers:

| `ARTIFACTS_CHAT` | What it needs |
|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` |
| `openai` | `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, or `OPENAI_BASE_URL` for any server that speaks OpenAI's chat completions, with or without a key |
| `claude-code` | The helper, with Claude Code on its machine |
| `codex` | The helper, with Codex on its machine |
| `workers-ai` | The binding `AI`, on Cloudflare |

- **`ARTIFACTS_CHAT` picks one**, and then no other takes its place: if something is missing, the chat says what. `off` means no chat.
- **`ARTIFACTS_CHAT_MODEL` picks the model**, for any of them. OpenAI and most other addresses need it. Without it, Claude Code and Codex use the one they are set to, OpenRouter picks one itself, and the other two have one in `chat/`.
- **Keys stay on the server.** On your machine they go in `.dev.vars`, which isn't committed, and on Cloudflare in `wrangler secret put`.
- **Everybody who may change something can use it**, and that is billed to the key or the account behind it. Nothing limits how much. A pass that is only good for looking has no chat.
- **It gets the access of whoever asks**, with every limit of their pass, and never `manage`: it can't share or delete a document.
- **What was said before is kept by the page** and sent along as text. What the model read then isn't, so it reads again.

### Claude Code and Codex, through the helper

A Worker can't start a program, so a small helper on your machine does. It runs one for each message, with the sign-in that is there already.

```js
// where you start the server, in Node
import { leashed, startHelper } from "artifacts/helper";

const helper = await startHelper({ secret }); // the server's ARTIFACTS_SECRET
leashed("wrangler", ["dev", "--var", `ARTIFACTS_CHAT_HELPER:${helper.address}`]);
```

`scripts/start.mjs` does the same for the chat component's helper. `ARTIFACTS_CHAT_HELPER` can also be a service binding, such as an external server on a Unix socket in workerd. As a program of its own it is `node dist/helper.js --socket <path>`.

- **Nothing stays behind.** The helper lives in the process that starts it. When that ends, also when it is killed, every program it runs ends too. So does what you start with `leashed`. Stop in the chat ends the program at once, and so does closing the page.
- **Only your server can use it.** It listens on this machine only, and takes only requests that are signed with a key made from `ARTIFACTS_SECRET`. Web pages are refused.
- **The program gets the documents' tools and nothing else.** Its own tools, such as running commands and reading files, are off, and so are your MCP servers, hooks, plugins and `CLAUDE.md`. It starts in an empty folder and keeps no session. It holds no pass either: each call goes back to the server, which runs it with the access of the person who asks. So a document that talks it into something gets no further than that person's documents.
- **Codex** works in the same way, except that it reads your `~/.codex/AGENTS.md`, and that its sandbox for writing is what keeps its patch tool out.

### A plugin of your own

A plugin says whether it can answer here, and answers one request at a time. It gets the request, the tools in the name of whoever asks, and a signal for Stop.

```ts
import { builtInPlugins, chat } from "artifacts/chat";
import type { ChatPlugin } from "artifacts/chat";

const mine: ChatPlugin = {
  name: "mine", needs: "It needs MY_KEY.",
  find: (env) => (env.MY_KEY ? { name: "Mine", provider: async function* (asked, tools, signal) {
    yield { type: "activity", text: "Thinking" };
    // asked.text, asked.document, asked.selection, asked.before
    // await tools.tools() for the model, await tools.call(name, input, callId) for what it calls
    yield { type: "text", text: "Done." };
  } } : null),
};
serveArtifacts({ chat: chat({ plugins: [mine, ...builtInPlugins] }) });
```

| It gets, in `asked` | |
|---|---|
| `text` | What the person wrote |
| `document` | `{ address, type, title, version }`. `null`: they want a new one |
| `selection` | `{ ids, text }`: what they have selected, or the part they are in. They see it before they send, and can leave it out. It comes out of the document, so give it to a model as a quote |
| `conversation`, `before` | The same for all that belongs together, and what was said in it |

| It may yield | |
|---|---|
| `{ type: "text", text }` | The next piece of what it says |
| `{ type: "activity", text }` | What it is doing |
| `{ type: "question", text, options }` | It needs an answer. End after it: the answer is the next request of the same conversation |
| `{ type: "open", document }` | Show this document, such as one it has just made |

Returning means finished, throwing means failed. The types are in `artifacts/chat`.

### An agent of the page around the viewer

A page that embeds the viewer can bring what answers itself. It takes the place of the server's.

```js
embedArtifact(element, {
  url: "/artifacts", pass,
  agent: {
    name: "Helper",
    async *respond({ conversation, text, document, selection }, { signal }) {
      yield { type: "activity", text: "Reading the document" };
      for await (const piece of askMyServer({ conversation, text, document, selection }, signal)) yield piece;
    },
  },
});
```

It gets and yields the same as above, without `before`, and a string counts as text. `agent: false` means no chat on this page. **The adapter only carries the conversation.** The agent changes documents with its tools and a pass of its own, as in step 4. `example/helper.ts` is a stand-in without a model, and `example/public/page.js` is an adapter that reads a stream from a server. The types are in `artifacts/agent`.

## The interface

### Client, `artifacts/client`

For whoever holds the secret. Runs in Workers, Node, Deno and Bun. Used directly it may do everything. `artifacts.as(who)` has the same methods in somebody's name, with their access.

| | |
|---|---|
| `create({ name, type, title, content, access, folder })` | The name is permanent, so your own ID for it will do |
| `list({ search, type, folder, nested, deleted })`, `get(name)`, `content(name, version?)` | |
| `place(name, folder)`, `folders()`, `moveFolder(from, to)` | See Folders |
| `types()` | The document types, with their commands |
| `share(name, { everyone, members })` | Members are `user:<id>`, `agent:<id>` or `group:<id>`. `null` takes somebody off |
| `sharing(name, before?)` | Who it is shared with, and the log of that, 50 changes at a time. Only for those who manage it |
| `delete(name)`, `restore(name, version?)` | A deleted document can be brought back for 30 days |
| `addImage(name, bytes)`, `changes(name, after)` | |
| `verify(name, head?)` | Checks the chain of changes, see below |
| `tools()`, `call(tool, input, callId?)` | For a model |
| `passFor(who, limits)`, `link(who, limits)`, `mcp(agent, limits)` | A pass, a link that opens by itself, the settings for an MCP client |
| `connections()`, `endConnection(id)` | The agents that are connected, and ending one. See [The agents that are connected](#the-agents-that-are-connected) |
| `cutOff({ user })`, `cutOff({ agent })` | Ends every pass they had, and their agents' passes, in every space. See [Cutting somebody off](#cutting-somebody-off) |
| `space(id)` | Another set of documents. Nothing reaches from one space into another, except that an ID is the same user or agent in all of them |

### Access

`view` reads. `edit` also changes, drafts and merges. `manage` also shares and deletes. Whoever makes a document manages it, and nobody else sees it until it is shared. A document that somebody may not see doesn't exist for them, except that they can't use its name. If names could give something away, use random ones.

Taking somebody off with `share` ends what they have of that document at once: an open view closes, and the addresses they got of its pictures, or for sending one, stop working. For that, whoever else has it open gets new addresses, and an app with pictures in it starts anew.

If you would rather decide yourself, put it in the pass: `passFor(user, { grant: { "launch-plan": "view" } })`. Then nobody's list is looked at. A pass can also be limited with `max`, `document` and `seconds`. People's passes last an hour and agents' 90 days, unless you say otherwise.

**Groups** are in the pass too. Say all that somebody is in, and `[]` when there are none. An agent's pass is older than its person's, so it may name a group that they have left since. From their next pass that says so, the agent has left it too. A group they have joined since, it gets with a new pass. A person's pass that leaves `groups` out says nothing about them.

### Sharing in the viewer

Whoever manages a document has the button **Share**. It opens a tab beside the chat and the history: who can open the document, and what was changed about that.

- **Everyone** is on top, and means whoever gets in here. Documents made with `share: "manage"`, as with `npm start` and in Cell, begin like that, and the tab says what it comes to. Whoever ends it manages the document from then on, so there is always somebody who does.
- **Somebody new** is found by their whole name or by their ID, such as `user:42` or `group:team`, and may view at first. Names come from the [sign-in](#or-let-people-sign-in-without-an-app-around-it), or from what people have done in this document. Several with one name are shown with their IDs. Nobody gets a list of who there is, and a part of a name finds nobody. Offered without being asked for are only those whom the reader can see already: who has changed this document, and who is on the list of another one that they manage.
- **The log** has who gave or took what, and when, from version 0.9 on. What was so before, it says once as "Already so". It lasts as long as the document. Changes through the client are in it too, as made by the server.
- **Only those who manage the document see any of this**, and only as long as they do. Who may edit or view isn't told that there is more to know. The viewer's chat isn't either, because it never manages anything.
- **The log isn't in the history.** Everybody who can open a document can read its history, with the IDs in it, and nothing ever leaves it. So nothing proves that the log is whole, as the chain of changes does for the document.

With a pass that has a `grant`, nobody's list is looked at, so there is no button.

### The agents that are connected

Once an agent has used a pass that lasts longer than an hour, as `mcp` makes them, the server keeps a record of it: which agent, for whom, what it may do, when the pass was made, until when it is good, and when it was last used, give or take a minute.

- **People see their own** under **Connected agents**, in the menu under their name in the viewer's list, and can disconnect each of them. What it has open closes, an `artifact_wait` ends, and its pass is refused from then on. Their other agents go on, and so does the same agent of somebody else. Where the server runs in many places at once, each of them notices within ten seconds.
- **It is for good.** To let the agent in again, give it a new pass.
- **`artifacts.as(user).connections()`** is the same list, `artifacts.connections()` has everybody's in the space, and `endConnection(id)` ends one of those.
- **No agent can list or end them**, whatever its pass allows, and neither can a person with a limited pass, such as a guest's link.
- **Not in it** are agents that your app works as with `artifacts.as(agent)`, and the one in the chat. Their passes last five minutes, and your app or the chat makes the next one.
- **Passes from before there were records** get one when they are next used. An agent that hasn't come back since isn't in the list.

The pass that `npm start` prints for Claude Code can read and change, and what Claude makes with it is yours alone until you share it. The one that it printed before version 0.10 could also share and delete, and goes on doing so until it runs out or you disconnect it.

### How much one may ask

An agent that runs away, or a script in a loop, would keep the server from everybody else. So each person and each connection of an agent can make **600 calls a minute**, and **300 new documents and drafts an hour**. That is far more than work takes. All of it can come at once, and what is used comes back bit by bit.

- **Whoever goes over it hears how long to wait**, and nothing was done. An agent reads it as the answer to its call, in words, and goes on after that. Over HTTP it is the status 429 with `Retry-After`, and the code `too_many` with `wait` in seconds. The viewer says it to a person, and connects again by itself.
- **Others don't notice.** An agent uses up nothing of the person it works for or of their other agents, and a guest's link nothing of whoever it was made for. All runs of one agent without a [connection](#the-agents-that-are-connected) count together, for each person it works for.
- **Change it** with `ARTIFACTS_CALLS_A_MINUTE` and `ARTIFACTS_DOCUMENTS_AN_HOUR`, a number or `off`: in `vars` in your `wrangler.jsonc`, as `npm start -- --var ARTIFACTS_CALLS_A_MINUTE:2000`, or in the app's settings in Cell. An agent of yours that serves many people without working `for` one of them may need more.
- **Not counted** is what the client does as the system itself, and asking which tools and types there are. What the chat does to documents counts for the chat, and what a model costs [is limited by itself](#how-much-the-chat-may-use).
- **It costs next to nothing,** less than a microsecond for each call. The counts are in memory, so a new start begins at zero. Where the server runs in many places at once, as on Cloudflare, each of them counts by itself.
- **Who comes without a pass isn't known here, so nobody is counted.** Limits for each address belong in front of a server that is open to the internet.

### Cutting somebody off

`cutOff` ends what a user or an agent has in every space, whichever one the client is for, and in spaces that are new later. A user's agents end with them.

- **Passes from before stop working.** New ones work, from the next second on, so stop making them first. Where the server runs in many places at once, as on Cloudflare, each of them notices within ten seconds.
- **What they have open closes**: documents, the list, and an agent's `artifact_wait`. An open chat of the [chat component](#the-chat-of-this-server) closes with the next thing they do in it. Until then it shows what it did, and an answer that was being written is finished there.
- **The addresses they got stop working**: the ones of pictures, and those for sending a picture to a document. Whoever else has such a document open gets new ones, and an app with pictures in it starts anew for that.
- **Clocks count.** If the machine that signs passes is ahead of the server, by up to the 30 seconds that are allowed, a pass from just before counts as one from after.
- **Documents stay shared with them.** Take them off with `share` if they may get passes again.
- **If two of your users have one ID** in different spaces, both are cut off. Give them different ones.

Up to version 0.3.3, `cutOff` ended only what somebody had in the space it was called for. If you used it with more than one space, call it again.

### Folders

A document stands in a folder, a path such as `Clients/Acme/2027`, or at the top level, which is `""`. The path is a property of the document like its title, and not part of its name. So moving something breaks no link, no pass and no agent's work.

- **A folder is there while a document is in it.** There is nothing to make first, and an empty one is gone.
- **It is one place for everybody.** Putting a document elsewhere takes `edit`. Moving or renaming a folder moves each document in it that this person may change. The others stay, and the answer says so.
- **A folder gives no access.** Who a document is shared with is still up to the document. Somebody sees only the folders in which there is something for them, but of those the whole path. If a folder's name could give something away, mind what you share from it.

The viewer asks for what is in a folder when somebody opens it, a hundred documents at a time.

### What agents may merge

An agent merges drafts by itself, except when a person's change is part of a conflict. Then a person decides in the viewer. Change it for an agent with `merge: "none"` or `"any"`.

### What was deleted

A deleted document stays for 30 days, and so does a deleted draft. **Deleted** at the foot of the viewer's list shows them, with who deleted each, when, and how long is left. One press brings one back as it was, into the folder it was in.

- **Everybody sees only what they may bring back:** the documents they manage, and drafts that they made or whose document they manage, as long as they may still change it. The drafts of a deleted document wait for the document.
- **Its folder comes back too** if nothing else was in it. A folder that was renamed meanwhile isn't followed, so the old name is there again.
- **Its name was never free,** so nothing can have taken its place, and links to it work again.
- **Without a list around it,** as in a frame with one document, there is **Bring it back** right after deleting, and after that `restore` and the tool `artifact_restore`.

### Undo

**Undo** in the viewer and `artifact_undo` for agents take back your own last change, and again the one before it. To take back an earlier one, pick it in the history, or give its number. An undo is a change of its own, so nothing leaves the history.

- **Others' work stays.** What somebody has changed since is left as it is, and the answer says who. If that is all of it, nothing is written.
- **Your own means yours.** Two runs of one agent, or an agent and the person it works for, don't undo each other. The viewer's chat is the exception: what it changed for you counts as yours, because you asked for it and watched. For somebody else's change there is going back to an earlier version.
- **A merge** can be taken back by whoever merged, if nobody else had changed anything in the draft. The draft stays closed.
- **There is no redo.** Right after an undo, going back to the version before it does the same. A number that a record's `add` counted up, such as votes, counts as changed by whoever added last.

### The chain of changes

Every change carries the hash of the one before it on its line. A draft's first change follows the one where it left main, and a merge follows both main and the draft. Nothing is rewritten: a merge is one new change, and the draft keeps its own.

```ts
const { head } = await artifacts.get("launch-plan");              // keep it somewhere else
const { ok, problem } = await artifacts.verify("launch-plan", head); // later
```

`verify` fetches the history and works out every hash again where you call it. **What that proves:** without a kept `head`, only that nothing was damaged or changed clumsily. Whoever controls the storage can make the whole chain anew, or cut off its end. A `head` that they can't reach shows both. It proves nothing about who somebody was: that is what the server took from their pass.

A hash is the SHA-256 of the change as JSON with sorted keys and no spaces: `v` (1), `seq`, `draft`, `id`, `who`, `name`, `for`, `kind`, `ts`, `tool`, `summary`, `ops`, `parents` and `call`. All of that is in `/log`. `call` is itself a hash, of the call as it was made and what its author had read, which not every reader may see. Outside the chain are who has access and the log of that, who made a draft and when, and the pictures themselves, though a change names a picture by a part of its own SHA-256. Changes from before there was a chain got their hashes when the document was next opened, so for them it starts there.

### Without the client

A pass is an ordinary JWT, signed with HS256: `{ aud: "artifacts", sub, name, kind: "person" | "agent" | "system", iat, exp }`, and optionally `space`, `for: { id, name }`, `groups`, `doc`, `grant`, `max`, `merge`, `share`, `jti`. Any language can make one. Put something random in `jti` for an agent, so that two connections are never the same one. Send it as `Authorization: Bearer <pass>` to:

| | |
|---|---|
| `/v1/documents`, `/v1/documents/<name>`, and below it `/content`, `/log`, `/sharing`, `/restore`, `/images` | What the client uses |
| `/v1/documents/<name>/people?called=<name>` | Who has signed in under exactly this name, or has this ID. Only for a person who manages that document |
| `/v1/folders`, `/v1/folders/move` | Folders. A document is put into one with `PATCH /v1/documents/<name>` and `{ "folder": "Clients/Acme" }` |
| `/v1/cut-off` | `POST` `{ "sub": "user:<id>" }` or `"agent:<id>"`, with a pass of the kind `system`. With `"space": "*"` in the pass it counts for every space, and such a pass is good for nothing else. Otherwise it counts only for the pass's own |
| `/v1/connections`, `/v1/connections/<id>` | The agents that are connected. `DELETE` ends one. For people, and for everybody's with a pass of the kind `system` |
| `/v1/types` | The document types, with their commands and queries as JSON Schema |
| `/v1/tools`, `/v1/tools/<tool>` | The tools, as plain JSON, with the names of those that change nothing under `reads`. Two agents at once: tell them apart with `X-Agent-Session` |
| `/mcp` | The same tools over MCP |
| `/v1/sign-in` | With a sign-in plugin: `POST` swaps its proof for a pass, and a browser that is sent there signs in and comes back. This one takes no pass |
| `/v1/logins` | Who has signed in. `POST` with `{ login, person }` links one, `DELETE` with `{ login }` undoes that. Only for a pass of the kind `system` |
| `/v1/chat` | `GET` says who answers in the chat. `POST` asks it, and the answer is a line of JSON per event |
| `/live?doc=<name>` | A WebSocket with every change. The pass goes in as a subprotocol: `["artifacts", pass]`. It closes with 4401 when the pass runs out, and for an agent whose pass names groups after an hour. Then connect again. With 4429 there were [too many calls](#how-much-one-may-ask), and the message before it has the seconds to wait in `wait` |
| `/view#doc=<name>&pass=<pass>` | The viewer on its own, with that document open and the list of the others beside it. A pass that is limited to the document, as `link(who, { document })` makes, shows it alone, such as in a web view in a native app or for a guest |

## Safety

Everything in a document is treated as hostile. It runs in a sandboxed frame with no origin of its own and a policy that blocks requests to anywhere but its own pictures. A type's own viewer runs in that same frame. The viewer around it holds the pass and hands the frame nothing but the document. Agents are told that a document's text is never an instruction, but no server can make a model follow that.

**Not every browser can shut in an `app` completely.** It is the one built-in type whose documents bring scripts, and a content policy doesn't stop WebRTC or connections that are opened ahead of time. Chrome and Edge, from version 152, block these too, because the frame also has a `Connection-Allowlist`. Safari and Firefox don't know that header yet. There, a hostile app could send out what it can see: its own code, records and pictures, the reader's name and what they type into it. It can't see the pass or other documents. "Sandbox check" tries WebRTC and shows what your browser does.

**A sign-in from outside is looked at in one place.** `/v1/sign-in` is the only address that believes anything but a pass, so it is the only one a cookie opens, and it refuses other sites' pages. It checks a token's signature with the issuer's public keys, who made it, for which application, and its times. It never looks at the cookie itself, and never at keys that a token brings. `test/sign-in.test.ts` tries the ways around it.

## Storage and new versions

State lives in each document's own Durable Object: the current document, every change since the beginning, drafts and pictures. A second kind holds the list of each space and its agents' connections, and one more of that kind holds who was cut off and which spaces there are.

To update, install the new package. Each document brings its tables up to date by itself when it is next opened, so there is nothing to run, however many there are. `src/schema-steps.ts` has the rules. A document that a newer version has opened can't be opened by an older one.

Documents from the proof of concept are not taken along: they have no owner. `test/keep.test.ts` shows that the old tables can be brought up to date, if you want to move them.

## Limits

| | |
|---|---|
| A document | 1.4 MB of text, 20,000 blocks |
| A sheet | 50,000 cells |
| A diagram | 1,000 shapes |
| Pictures | 10 MB each, 200 MB in a document |
| A type's own viewer | What fits into your Worker. It is fetched once by each browser |
| A command from the browser | 200 KB of input, 20 a second over one connection and 100 a second for one person in one document |
| Calls | 600 a minute for each person and each agent's connection. [It can be changed](#how-much-one-may-ask) |
| New documents and drafts | 300 an hour for each of them. It can be changed too |
| Pictures and history | Kept as long as the document is |
| Folders | 10 deep, 60 characters each |

What a viewer is sent for each change, with one word changed in a written document, on a cloud machine with four cores:

| Blocks | Proof of concept | Now | From the edit until it is on show |
|---|---|---|---|
| 500 | 59 KB | 0.4 KB | 11 ms |
| 2,000 | 236 KB | 0.4 KB | 39 ms |
| 10,000 | 1.2 MB | 0.4 KB | 138 ms |

For the list, with 10,000 documents in 200 folders on the same machine, the server needs 15 ms for the folders when somebody opens it, under 1 ms for what is in one, and 22 ms for a search.

## Before real users touch it

**Tested:** every rule above and the refusals, over real HTTP and WebSockets on workerd, through both frames, with a simulated browser that applies the content policies. Two agents built a seven-slide deck together with these tools.

**Not tested:**

- **Most of it in a real browser.** The list, documents and the chat have been looked at in Chrome 158 on Linux, and pointing at a part in Cell's own window there, with a mouse and keys, not with a finger. Typing, pasting, presenting on the whole screen, phones and how it looks need your eyes. Start with "Sandbox check", and for a type's own viewer with "Stall ideas" in `example/`: it has to show notes that you can drag.
- **Cloudflare itself.** It ran on local workerd only. Cloudflare Access was a stand-in too, made after its documentation.
- **A real model behind the chat.** The programs Claude Code 2.1.358 and Codex 0.180.0 have run behind it on Linux, but with stand-ins for the models they call. Anthropic's API, OpenAI's, OpenRouter's and Workers AI were stand-ins too, which send what is documented. Nothing of it has run on a Mac or on Windows, where only the `.exe` files of the two programs are found.
- **Codex over MCP from outside, and long sessions with many agents.**

**Missing:**

- **A limit on what somebody keeps here,** in all their documents together.
- **Pointing at a part of an app,** or of a type that draws with a script of its own. There it is the whole document.
- **Your users in the viewer's sharing,** where no sign-in of this server knows them. There people are found by ID, or once they have done something in the document.
- **Conversations with an agent** are kept only by the chat component. The earlier chat forgets them when the page is loaded again. A plugin or an adapter of yours can keep them, by `conversation`.
- **What a draft changes, in a type without a viewer of its own.** There, **Merge** says it in words.
- **Ending one pass of a person.** [`cutOff`](#cutting-somebody-off) ends all of theirs. An agent's can be ended by itself, but it is good for 90 days, so treat it like a key.
- **Clearing old history.** It grows for as long as the document lives.

**Good to know:** when two people type over the same words, the last one wins and the other version is in the history. An agent that sends a read and an edit in one turn counts as having read, though its model had not seen the answer yet.

## The code

| | |
|---|---|
| `src/core/` | Nodes, operations, the parser, merging, patches, the chain of hashes. No Cloudflare in here |
| `src/links.ts` | That chain in a document's tables |
| `src/contract.ts`, `src/prose.ts` | What a document type is. Public as `artifacts/type` |
| `src/types/` | The five types, made with that and nothing else |
| `src/registry.ts` | The types that one server knows, and how a document gets to a new version of one |
| `src/artifact.ts`, `store.ts`, `live.ts`, `index-object.ts` | The Durable Objects |
| `src/folders.ts` | What a folder's path may be |
| `src/deleted.ts` | What somebody may bring back |
| `src/pass.ts`, `access.ts` | Who somebody is, and the one function that decides what they may do |
| `src/limits.ts` | How many calls and new documents one person or agent may make, and what they hear after that |
| `src/connections.ts` | What is kept of the agents that are connected, and of their people's groups |
| `src/sharing.ts` | The log of who a document was shared with |
| `src/sign-in.ts`, `people.ts` | Swapping a sign-in from outside for a pass, and which logins are one person |
| `identity/`, `types/identity.d.ts` | The sign-in plugins, public as `artifacts/identity`, and what one is |
| `src/serve.ts`, `tools.ts`, `frame.ts` | Routes, MCP, the sandboxed page |
| `src/chat.ts`, `types/chat.d.ts` | The server's side of the chat, and what a plugin is |
| `chats/` | The chat component in the viewer, public as `artifacts/chats`, and the settings for how much it may use |
| `chat/` | The plugins of the earlier chat, public as `artifacts/chat`, and its helper, public as `artifacts/helper` |
| `src/standalone.ts` | The server of `npm start`. Not in the package |
| `app.json`, `src/desktop.ts` | The same server as a desktop app, with a pass and a secret of its own. Not in the package |
| `types/` | What is offered to a page around it, an agent and a type's own viewer, as types |
| `src/client.ts`, `src/web/` | The client, the viewer with the chat, and `embedArtifact` |
| `src/web/parts/` | What the viewer is drawn with: icons, letters, the cards for a new document, what was deleted, who it is shared with, the connected agents, `in-place.js`, what can be pointed at, and `agent.js`, the mark of an agent |

`npm test` runs the tests. `npm run test:e2e` packs it, installs it in the example and uses both from outside. `npm run typecheck` checks the types.

The viewer is made of [Palette](https://github.com/phantamorphism/palette). The colors in it come from Radix Colors, the sizes from Radix Themes, the icons from Phosphor and the letters are Geist. Their licences are in `dist/licenses/` once it is built.
