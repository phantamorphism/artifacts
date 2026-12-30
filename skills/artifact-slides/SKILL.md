---
name: artifact-slides
description: How to make a good slides artifact, a presentation that people and agents build together. Use before creating or editing an artifact of type slides.
---

# slides artifacts

You write what is on each slide and pick a layout. The deck has one look, so slides by different people still match.

## Schema

```html
<deck title="Opening the second bakery" look="plain" accent="#1f5fd0">
<slide layout="title">
<h1>We should open in May, not March</h1>
<p>Board meeting, 12 January</p>
</slide>
<slide layout="text">
<h2>March costs us the oven</h2>
<ul>
<li>The supplier delivers in week 14</li>
<li>Renting one until then is $9,400</li>
</ul>
<notes>They will ask about the lease. It starts on 1 April either way.</notes>
</slide>
</deck>
```

- `deck`: `title`, `look` (`plain`, `night`, `paper` or `bold`), `accent` (a colour such as `#1f5fd0`).
- `slide`: `layout` is one of
  - `title`: the opening, or the start of a part. An `h1` and a line.
  - `text`: a heading and points, a table or a short text. The default.
  - `columns`: a heading and two or three `<column>`s, each with its own `h3` and text.
  - `picture`: a picture fills the right half, a heading and a few words stand on the left.
  - `quote`: one `blockquote` and who said it, or a single number.
- On a slide: `h1 h2 h3 p ul ol li table blockquote pre figure figcaption img`, at most one `notes`. Text goes inside a block, and lists don't nest.
- Pictures: store them with `artifact_image`, then `<img src="image:..." alt="...">`.

```html
<slide layout="columns">
<h2>Two ways to get there</h2>
<column>
<h3>Rent an oven</h3>
<p>Open in March, $9,400 more</p>
</column>
<column>
<h3>Wait for ours</h3>
<p>Open in May, nothing more</p>
</column>
</slide>
<slide layout="picture">
<h2>The corner gets the morning sun</h2>
<p>Room for eight tables outside</p>
<img src="image:0a1b2c3d4e5f60718293" alt="The empty shop on the corner">
</slide>
```

- No styles and no scripts. Slide numbers are added for you.

## Make and change

- `artifact_create` with `type: "slides"`, a `title` and the whole `<deck>` as `content`. Leave ids out.
- Change words with `artifact_edit`. To add a slide, quote the next slide's opening tag and put the new slide before it. Reorder with `artifact_move`.
- Working with others: change only the slides you were given. If nobody said who does what, take slides that nobody has started, one at a time.
- You can't see the slides. The reply warns when a slide probably holds too much, and `artifact_read` says so when somebody's browser found that it does. Then split the slide.

## A good one

- The heading of each slide is what it proves: "March costs us the oven", not "Timeline". Read only the headings: they should tell the whole story.
- One idea for each slide. Four points at most, each on one line. What you would say aloud goes into `notes`.
- Numbers that are compared go in a table, or alone on a `quote` slide when there is only one that matters.
- Vary the layouts by what the slide says. Twelve bullet lists in a row put people to sleep.
