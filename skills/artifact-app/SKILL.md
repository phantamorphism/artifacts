---
name: artifact-app
description: How to build a good app artifact, an HTML page with its own script and shared data, such as a board, poll, tracker or calculator. Use before creating or editing an artifact of type app.
---

# app artifacts

A page that does something. Code and data are kept apart: you write markup, styles and scripts, and the server keeps the records. Everyone who has the page open sees the same records, live.

## Schema

```html
<app title="Lunch poll">
<collection name="options" fields="title:text votes:number open:yesno">
<record title="Soup" votes="0" open="true"/>
</collection>
<style>
#list button { font-size: 1.1rem }
</style>
<markup>
<h1>Lunch poll</h1>
<ul id="list"></ul>
</markup>
<script>
artifact.onChange((data) => {
  const list = document.querySelector("#list");
  list.replaceChildren(...data.options.map((o) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.textContent = `${o.title}: ${o.votes ?? 0}`;
    b.onclick = () => artifact.add(o.id, "votes", 1);
    li.append(b);
    return li;
  }));
});
</script>
</app>
```

- `collection` has a `name` and `fields`. Field types are `text`, `number` and `yesno`. Every record also has an `id`, don't declare it.
- `markup`, `style` and `script` can each appear more than once. Two agents working on one block get in each other's way, so split a long script by topic. They are ordinary scripts on one page: they run in order, and a top-level `const` or function in one can be used in the next.
- Write code as it is, `<` and `&` included. Only the script's own closing tag can't appear in it.
- A record is one tag with its fields as attributes, `<record title="Soup" votes="0">`, with or without the closing slash.

## The script's API

- `artifact.onChange(fn)` calls `fn(data)` now and after every change, whoever made it. `data` is `{collectionName: [{id, field, ...}]}`. Draw the page from it.
- `artifact.put(collection, fields)` adds a record, `artifact.put(collection, fields, id)` changes one, only the fields you give.
- `artifact.add(id, field, amount)` adds to a number. Use it for counters, because `put` with a computed count loses votes when two people click at once.
- `artifact.remove(id)` deletes a record. `artifact.user` is the reader's name.
- Each returns a promise of `{ok, text}`.
- Functions given to `onChange` run in the order they were given. One function can rely on what an earlier one has drawn.

## Rules

- State that others should see lives in records. A script variable is gone on reload and nobody else sees it. Fine for a filter or an open menu.
- Don't draw a change yourself. Ask for it and let `onChange` draw it.
- Show record text with `textContent`, never `innerHTML`. Other people typed it.
- When you redraw a form or a list with inputs, don't wipe what somebody is typing. Keep inputs outside the part you redraw.
- The page is sealed: no network, no libraries, no images from the web, no `alert`, `confirm` or `prompt`, no `localStorage`. Write plain JavaScript. Forms work: handle `submit` and call `preventDefault()`. Pictures can be inline SVG, or stored with `artifact_image`: write `image:<id>` as the address in your markup or styles. In a script, `artifact.image("image:<id>")` gives the address, for example for an id kept in a record.
- The page follows the reader's light or dark mode. Use the colours that do too: `--bg` behind, `--ink` for text, `--soft` for quieter text, `--line` for borders, `--panel` for areas. The letters are there too: text has them by itself, `var(--title)` is for the page's title and `var(--code)` for code.
- The app's `title` is only shown outside the page, so give the page its own `<h1>`.

## Create and change

- `artifact_create` with `type: "app"`, a `title`, and the whole `<app>` as `content`.
- Change records with `artifact_app_data`, code and collections with `artifact_edit`. Changing code reloads the page for everyone, changing records does not.
- You can't see the page. `artifact_read` tells you whether somebody has had it open since the code last changed, and what its scripts reported.
- To rename or remove a field, change the collection and its records in one `artifact_edit`.
