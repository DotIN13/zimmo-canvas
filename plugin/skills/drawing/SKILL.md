---
name: drawing
description: How to draw on a ZimmoCanvas canvas so it comes out right the first time and costs few steps - diagrams, maps, plans, labelled boxes and arrows, notes. Read before any canvas_insert of more than a note.
---

# Drawing on a canvas

A canvas is a tree of items (frames, texts, shapes, notes, cards). You draw by inserting items with
`canvas_insert`, change them with `canvas_update`, and look at what you made with `picture_get`.
Every item type and field is in the **canvas-items** skill (`.zc/skills/canvas-items/SKILL.md`): a
field not listed there draws nothing.

## Lay out with frames, not coordinates

A frame with `layout: "vertical"` or `"horizontal"`, `gap` and `padding` places its children, so
they need no `x` or `y`. Nest frames for rows inside columns. `width: "fill_container"` stretches a
child across its row.

A frame with no layout puts its children **in a row**. Give `layout: "none"` only when you place
every child yourself with `x` and `y`.

## Words go in texts

Words are a text item's `content`: `{ "type": "text", "content": "…" }`. Give a text a width with
`textGrowth: "fixed-width"` so it wraps. Rectangles and ellipses draw no words, so a labelled box is
a frame (layout, padding, fill, cornerRadius) with a text inside.

## Arrows are links

Join boxes with links, not drawn lines: put `"links": [{ "href": "<id of the other box>", "show": "arrow", "label": "…" }]`
on the box the arrow starts from. It follows both boxes when either moves.

## One insert, then look

1. Read the canvas once (`canvas_read` with `depth: 1`) to find empty room beside what is there.
2. Put the whole drawing in one `canvas_insert`: one frame holding everything, at an empty place.
   A card is made as tall as its contents, whatever `height` you give: place what goes under it by the height answered.
3. `picture_get` on `#item/<canvas>/<id>` gives you the picture itself. Look at it, and fix what
   overlaps, is cut off or crowded with `canvas_update` on the item that is wrong.
4. Show the person: `workspace_update { set: { camera: { canvas, x, y, zoom } } }`, where `x`, `y`
   is the canvas point at the screen's top-left corner.

## Example

```json
{ "type": "frame", "id": "flow", "name": "Flow", "x": 0, "y": 0,
  "layout": "vertical", "gap": 24, "padding": 32, "fill": "#ffffff", "cornerRadius": 16, "stroke": "#e5e7eb",
  "children": [
    { "type": "text", "content": "How a change travels", "fontSize": 28, "fontWeight": "700" },
    { "type": "frame", "layout": "horizontal", "gap": 80, "alignItems": "center", "children": [
      { "type": "frame", "id": "page", "layout": "vertical", "padding": [12, 16], "fill": "#eef2ff", "cornerRadius": 10,
        "links": [{ "href": "core", "show": "arrow", "label": "update" }],
        "children": [{ "type": "text", "content": "Page", "fontSize": 18, "fontWeight": "600" }] },
      { "type": "frame", "id": "core", "layout": "vertical", "padding": [12, 16], "fill": "#ecfdf5", "cornerRadius": 10,
        "children": [{ "type": "text", "content": "Core", "fontSize": 18, "fontWeight": "600" }] }
    ] }
  ] }
```
