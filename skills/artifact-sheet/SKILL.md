---
name: artifact-sheet
description: How to build a good sheet artifact, a shared spreadsheet with formulas. Use before creating or editing an artifact of type sheet.
---

# sheet artifacts

## Names, not positions

Column letters and row numbers are permanent names. `B5` is the same cell forever.

- A new row gets the next unused number, wherever you put it. After adding a row between 3 and 4, the sheet reads 1, 2, 3, 9, 4. That is right.
- A reference to a cell never changes.
- A range follows the order on screen. `SUM(D2:D9)` covers everything shown from row 2 to row 9, new rows in between included.
- The server rewrites the ends of a range when that is needed to keep it right: when rows move, a total keeps covering the same rows, and when you add a row right after the last one it covers, it takes that row in. The reply says so.

## Create

`artifact_create` with `type: "sheet"` and a `title`. It starts empty. Then fill it with one call:

```json
{"artifact": "office-move", 
 "columns": [{"title": "Item"}, {"title": "Each", "format": "$"}, {"title": "Count"}, {"title": "Cost", "format": "$"}],
 "rows": [
   {"values": ["Desks", 240, 12, "=B{row}*C{row}"]},
   {"values": ["Chairs", 95, 12, "=B{row}*C{row}"]},
   {"values": {"A": "Total", "D": "=SUM(D1:D2)"}}]}
```

New columns are named A, B, C in order and new rows 1, 2, 3. Column titles are not a row. `{row}` is the new row's own number.

## Schema

- A value is text, a number or a formula. Write numbers plain (`1200`, `0.15`) and let the column's format show them: `text`, `number`, `0.00`, `$`, `%`.
- Formulas: `+ - * / ^ & = <> < > <= >=`, `%`, and SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, COUNTIF, SUMIF, IF, IFERROR, AND, OR, NOT, ROUND, ABS.
- `D:D` is a whole column. Don't put that formula in column D itself.
- There is one sheet per artifact, and no dates as numbers: write them as text such as `2027-03-14`.

## Change

- `artifact_sheet_edit` sets cells, adds and removes rows and columns. Put what belongs together in one call.
- New line in a list with a total: put it `after` the last item of the list, not at the end of the sheet.
- `sort` puts a stretch of rows in order in one go. Leave the total out of it. For one row or column, use `artifact_move` with its number or letter as the id.
- The reply shows what each new formula comes to. Check it against what you expect.

## A good one

- One kind of thing per row, one fact per column. Totals at the bottom.
- Compute what can be computed. Put an assumption such as a tax rate in its own cell and refer to it.
