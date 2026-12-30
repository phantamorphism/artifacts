---
name: artifact-diagram
description: How to draw a good diagram artifact, shapes joined by arrows such as flows, architectures and org charts. Use before creating or editing an artifact of type diagram.
---

# diagram artifacts

You say what the shapes are and how they connect. The server sizes and places them.

## Create

`artifact_create` with `type: "diagram"` and a `title`. It starts empty. Then add everything with one call to `artifact_diagram_edit`:

```json
{"artifact": "order-flow",
 "add": [
   {"name": "cart", "text": "Customer places order", "kind": "round"},
   {"name": "paid", "text": "Paid?", "kind": "diamond", "color": "yellow"},
   {"name": "db", "text": "Orders", "kind": "cylinder", "color": "blue"}],
 "connect": [
   {"from": "cart", "to": "paid"},
   {"from": "paid", "to": "db", "text": "yes"}],
 "arrange": "right"}
```

The names only live for that call. The reply gives each shape its id, which you use from then on.

## Schema

- Shapes: `box` (a step or a part), `round` (start and end), `diamond` (a question), `cylinder` (stored data), `ellipse` (a person or an outside system), `note` (a remark).
- Colours: `plain blue green yellow red purple`. Give a colour a meaning, or leave it out.
- Arrows: `from`, `to`, an optional short `text`, and `line` as `solid` or `dashed`.
- As text it reads `<shape id=".." at="0,40" kind="box">Label</shape>` and `<arrow id=".." from=".." to="..">label</arrow>`.

## Change

- Add shapes and arrows with `artifact_diagram_edit`. New shapes land next to what they connect to.
- Change wording with `set`, or with `artifact_edit` on the text.
- `arrange` lays out everything again and overrides positions that others chose. Use it after larger additions, not after every change, and not while somebody else is placing things.
- When several of you add to one diagram, whoever finds everybody else `done` arranges (see `artifact_wait`).
- The reply tells you when shapes overlap. If it says nothing, none do. Arrows find their own way around shapes, so you don't have to check them.
- To point an arrow somewhere else, use `set` with `from` or `to`.

## A good one

- 5 to 15 shapes. Beyond that, make a second diagram.
- Labels of one to four words. Every shape is connected, or is a note.
- Main flow in one direction. Label the arrows that leave a question.
