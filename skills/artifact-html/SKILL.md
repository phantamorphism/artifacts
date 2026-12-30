---
name: artifact-html
description: How to write a good html artifact, a shared document of headings, text, lists and tables. Use before creating or editing an artifact of type html.
---

# html artifacts

A written document, shown in one clean style. You decide what it says and how it is structured. There is no CSS and there are no scripts.

## Schema

- One `<article>` holds everything. Exactly one `<h1>`, which is the title in the list. When you give `content`, its `<h1>` counts and not `title`.
- Blocks: `section div header footer aside h1-h6 p blockquote pre ul ol li table caption thead tbody tr th td figure figcaption img hr`.
- Inside text: `a strong em b i u s code span sub sup small mark br`.
- Attributes: `class`, `title`, `data-*`, `href` on links (web, mail or `#`), `colspan rowspan scope` on cells, `start` on `ol`. A picture's `src` is the id that `artifact_image` gave it, `image:...`. Nothing is loaded from the web.
- Text goes inside a text block, never directly in a section. A list item holds text only, so lists don't nest. Use a second list or a table.

## Create

`artifact_create` with `type: "html"`, a `title` and `content`:

```html
<article>
<h1>Move to the new office</h1>
<p>We move on 14 March. Two things still need a decision: parking and the old furniture.</p>
<section>
<h2>What happens when</h2>
<table>
<thead><tr><th>Day</th><th>What</th><th>Who</th></tr></thead>
<tbody><tr><td>12 March</td><td>Pack</td><td>Everyone</td></tr></tbody>
</table>
</section>
</article>
```

Wrap each part in a `<section>` with its heading, so that it can be moved as one.

## Change

- `artifact_edit` replaces exact text. For a word or a sentence, quote only that. For a whole block, quote its line with the id and keep the id.
- To add something, quote a neighbouring line and repeat it with the new markup before or after it, without ids. Between two sections, quote the opening tag of the second one. How you break the new markup into lines doesn't matter.
- To reorder, use `artifact_move`.

## A good one

- The first paragraph says what the reader needs to know or do.
- Headings say something. "Costs rise in May" beats "Costs".
- Tables for things you compare, lists for things you count, sentences for reasons.
