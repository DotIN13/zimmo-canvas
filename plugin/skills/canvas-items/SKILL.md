---
name: canvas-items
description: Every canvas item type and every field the engine draws (frames and layout, text, shapes, notes, icons, cards, links, refs, fills, strokes, shadows, arrows), with a worked example. Read before drawing anything beyond a note; a field not listed draws nothing.
---

# Canvas items

Generated from `api/canvas.schema.json` by `tools/gen-api.mjs`. Do not edit: change the schema and run the tool.

The items a canvas is made of: pen.dev's document format, as ZimmoCanvas's engine draws it. Every field here is one the engine reads; a field it does not read is drawn as nothing and nobody is told, so names matter. tools/gen-api.mjs writes the canvas-items skill (plugin/skills/canvas-items) from this file and checks that every field named here is read somewhere in crates/zimmo-engine.

A canvas is a tree of these items. canvas_insert takes one (with everything inside it), canvas_update sets its fields, canvas_read gives them back.

## Every item

| Field | Value | What it does |
|---|---|---|
| `type` | string | What the item is: one of the types below. |
| `id` | string | Unique on its canvas, no slash; made from name or type when left out. Other items point at it as #item/<canvas>/<id>. |
| `name` | string | What the person reads in the layers and links. |
| `x` | number | Left edge, in canvas units: from the canvas's origin, or from the parent frame's corner. Ignored inside a frame with a layout, unless layoutPosition is absolute. |
| `y` | number | Top edge, as x. |
| `width` | number \| "fit_content" \| "fill_container" | A number, fit_content (hug what it holds; a frame's default) or fill_container (the room its parent's layout gives it). Either word may carry a number in brackets: "fit_content(200)" is at least 200, "fill_container(300)" is 300 outside a layout. |
| `height` | number \| "fit_content" \| "fill_container" | As width. |
| `rotation` | number | Degrees, counter-clockwise. |
| `opacity` | number | 0 to 1. |
| `flipX` | boolean | Mirrored left to right. |
| `flipY` | boolean | Mirrored top to bottom. |
| `fill` | Fill \| Fill[] | What paints its inside; on text, the colour of its words. |
| `stroke` | Fill \| Fill[] | What paints its outline. |
| `strokeWidth` | number \| { top, right, bottom, left } | Outline width; 1 when a stroke is given without one. |
| `strokeAlignment` | "inner" \| "center" \| "outer" | Where the outline sits on the edge; center by default. |
| `strokeDash` | "dashed" \| "dotted" | A dashed or dotted outline; solid when left out. |
| `strokeLinecap` | "butt" \| "round" \| "square" | The ends of an open line. |
| `strokeLinejoin` | "miter" \| "round" \| "bevel" | The corners of an outline. |
| `effect` | Effect \| Effect[] | Shadows and blur. |
| `layoutPosition` | "absolute" | Leaves its parent's layout and sits at its own x, y. |
| `links` | Link[] | Where it points: chips that open things. An arrow between two items is an item of its own (a path whose metadata says what it joins), not a link. |
| `reusable` | boolean | A component other items copy with a ref. |

## frame

A box that holds other items and lays them out. With no layout it is a row; this is the most common surprise.

| Field | Value | What it does |
|---|---|---|
| `children` | Item[] | What it holds, in order, back to front. |
| `layout` | "horizontal" \| "vertical" \| "none" | A row (the default), a column, or none: each child at its own x, y. |
| `gap` | number | Space between children in a row or column. |
| `padding` | number \| [vertical, horizontal] \| [top, right, bottom, left] | Space inside its edge. |
| `justifyContent` | "start" \| "center" \| "end" \| "space_between" \| "space_around" | Where the children go along the row or column. |
| `alignItems` | "start" \| "center" \| "end" | Where the children go across it. |
| `cornerRadius` | number \| [tl, tr, br, bl] | Rounded corners. |
| `clip` | boolean | Cuts off what pokes out of it. |

## group

Items moved together; its box is the box round its children, and it has no fill or layout of its own.

| Field | Value | What it does |
|---|---|---|
| `children` | Item[] | Its items, at their own x, y. |

## rectangle

A box. It draws no words: for a box with a label, use a frame holding a text.

| Field | Value | What it does |
|---|---|---|
| `cornerRadius` | number \| [tl, tr, br, bl] | Rounded corners. |

## ellipse

An ellipse, a ring or an arc in its box.

| Field | Value | What it does |
|---|---|---|
| `innerRadius` | number | 0 to 1: a hole, making a ring. |
| `startAngle` | number | Degrees where an arc starts. |
| `sweepAngle` | number | Degrees an arc runs; 360 is whole. |

## polygon

A regular polygon in its box.

| Field | Value | What it does |
|---|---|---|
| `polygonCount` | number | Sides, 3 or more. |
| `cornerRadius` | number | Rounded corners. |

## path

A shape from SVG path data, scaled to its box. A path whose metadata is { type: "arrow", start, end } is an arrow: write its ends alone and the core draws its line into geometry, x, y, width and height, and keeps it following what it joins.

| Field | Value | What it does |
|---|---|---|
| `geometry` | string | SVG path data, "M0 0L100 0". |
| `viewBox` | [x, y, width, height] | The coordinates geometry is written in; its own bounds when left out. |
| `fillRule` | "nonzero" \| "evenodd" | How overlaps fill. |
| `metadata` | { type: "arrow", start: End, end: End, route?: "straight" \| "curved" \| "elbow", bend?: [dx, dy] \| number, heads?: "end" \| "both" \| "none", label?: string } | An arrow. End is { item, side?: "top" \| "right" \| "bottom" \| "left", along?: 0 to 1 } or a point { x, y }. An end with an item and no side leaves the side facing the other end. bend pulls a curve's middle by [dx, dy], or slides an elbow's turn (0 to 1). Its colour, width and dashes are stroke, strokeWidth and strokeDash. |

## line

A straight line across its box, from the top-left corner to the bottom-right. For an arrow between two items use an arrow (a path with metadata type arrow): it follows them.


## text

Words. Its words are content, never text or label.

| Field | Value | What it does |
|---|---|---|
| `content` | string | The words. [words](href) makes a link; \n a new line. |
| `fontFamily` | string | Inter by default. |
| `fontSize` | number | 14 by default. |
| `fontWeight` | string | "400", "600", "700" and so on, as a string. |
| `fontStyle` | "normal" \| "italic" | Slanted or not. |
| `lineHeight` | number | A multiple of the font size, 1.4 say. |
| `letterSpacing` | number | In canvas units. |
| `textAlign` | "left" \| "center" \| "right" \| "justify" | Across its width. |
| `textAlignVertical` | "top" \| "middle" \| "bottom" | Down its height, when it has one. |
| `textGrowth` | "auto" \| "fixed-width" \| "fixed-width-height" | auto: one line as wide as its words. fixed-width: wraps at its width and grows down; give it this whenever you give it a width. fixed-width-height: the box it is given. |
| `underline` | boolean | Underlined. |
| `strikethrough` | boolean | Struck through. |

## note

A square sticky note: its words on paper in the note colour, wrapped inside 16 of padding, as tall as it is wide unless its words need more.

| Field | Value | What it does |
|---|---|---|
| `content` | string | The words. |

## prompt

A slip of paper holding words meant for a model.

| Field | Value | What it does |
|---|---|---|
| `content` | string | The words. |
| `model` | string | The model it is for, shown small in its corner. |

## context

A slip of paper holding background words.

| Field | Value | What it does |
|---|---|---|
| `content` | string | The words. |

## icon

An icon from a library, fitted in its box and drawn in its fill colour.

| Field | Value | What it does |
|---|---|---|
| `icon` | string | The icon's name: "activity", "arrow-right". |
| `library` | string | lucide by default. |
| `weight` | number | Stroke weight, 400 by default. |

## icon_font

pen.dev's own spelling of an icon.

| Field | Value | What it does |
|---|---|---|
| `iconFontName` | string | The icon's name. |
| `iconFontFamily` | string | The library, lucide by default. |

## image

A picture in a box: give its fill as an image Fill. PNG, JPEG, WebP, GIF and SVG are drawn; an SVG is drawn sharp at any zoom up to 1024 px along its longer side. cornerRadius rounds it.

| Field | Value | What it does |
|---|---|---|
| `cornerRadius` | number \| [tl, tr, br, bl] | Rounded corners, clipping the picture. |

## card

A card placed on the canvas: its own page, running live in this box.

| Field | Value | What it does |
|---|---|---|
| `url` | string | #card/<name>. |
| `grow` | boolean | True: this box is always as tall as the card's contents. False: it keeps its height and the contents scroll. Left out, what card.json says. |
| `cornerRadius` | number \| [tl, tr, br, bl] | Its box's corners, which clip the live page; 12 when left out. A card rounded in its own HTML for when it stands alone gives the same radius here. |

## browser

An app or a web page in a box.

| Field | Value | What it does |
|---|---|---|
| `url` | string | #app/<name>, or an address. |
| `cornerRadius` | number \| [tl, tr, br, bl] | Its box's corners, which clip the live page; 12 when left out. A card rounded in its own HTML for when it stands alone gives the same radius here. |

## link

A chip on its own that opens what it points at.

| Field | Value | What it does |
|---|---|---|
| `href` | string | Where it goes: #canvas/<name>, #card/<name>, #item/<canvas>/<id>, an address. |
| `label` | string | Its words; made from where it goes when left out. |

## ref

A copy of a reusable item, changed where it says.

| Field | Value | What it does |
|---|---|---|
| `ref` | string | The id of the reusable item. |
| `descendants` | { "<id path>": { fields } } | Changes to items inside the copy, by id path from its root: { "label": { "content": "Go" } }. |

## script

pen.dev's script item; kept, not run.


## connection

pen.dev's connector; kept. Use links for arrows.


## Fill

A colour as a string ("#2563eb", "#2563eb80", "rgba(37,99,235,0.5)", or a variable "$name"), or an object:

- `{ "type": "color", "color": "#2563eb", "opacity"?: 0.5, "enabled"?: true }`
- `{ "type": "gradient", "gradientType": "linear" | "radial" | "angular", "colors": [{ "color": "#fff", "position": 0 }, { "color": "#000", "position": 1 }], "rotation"?: degrees, 0 is up, "center"?: { x, y } in 0 to 1, "size"?: { width, height } in 0 to 1 }`
- `{ "type": "image", "url": "#asset/<project>/<file>" (PNG, JPEG, WebP, GIF or SVG) or an address, "mode"?: "fill" (cover the box, the default) | "fit" (all of it, inside) | "stretch" }`

## Effect

A shadow or a blur:

- `{ "type": "shadow", "offset": { "x": 0, "y": 6 }, "blur": 16, "spread"?: 0, "color": "#00000030", "shadowType"?: "inner" }`
- `{ "type": "blur", "radius": 8 }`

## Link

Where an item points. An arrow follows both items when either moves.

- `{ "href": "<id on this canvas>" or "#item/<canvas>/<id>", "show": "arrow", "label"?: "reads" }`
- `{ "href": "#card/<name>" or "#canvas/<name>" or an address, "show": "chip", "label"?: "Pricing" }`

## Example

A diagram of two labelled boxes joined by an arrow, laid out by frames so nothing needs x or y inside it.

```json
{
  "type": "frame",
  "id": "flow",
  "name": "Flow",
  "x": 0,
  "y": 0,
  "layout": "vertical",
  "gap": 24,
  "padding": 32,
  "fill": "#ffffff",
  "cornerRadius": 16,
  "stroke": "#e5e7eb",
  "children": [
    {
      "type": "text",
      "id": "flow-title",
      "content": "How a change travels",
      "fontSize": 28,
      "fontWeight": "700",
      "fill": "#111827"
    },
    {
      "type": "frame",
      "id": "flow-row",
      "layout": "horizontal",
      "gap": 80,
      "alignItems": "center",
      "children": [
        {
          "type": "frame",
          "id": "page",
          "layout": "vertical",
          "gap": 4,
          "padding": [
            12,
            16
          ],
          "fill": "#eef2ff",
          "cornerRadius": 10,
          "children": [
            {
              "type": "text",
              "content": "Page",
              "fontSize": 18,
              "fontWeight": "600",
              "fill": "#3730a3"
            },
            {
              "type": "text",
              "content": "takes the person's edit",
              "fontSize": 14,
              "fill": "#4b5563"
            }
          ]
        },
        {
          "type": "frame",
          "id": "core",
          "layout": "vertical",
          "gap": 4,
          "padding": [
            12,
            16
          ],
          "fill": "#ecfdf5",
          "cornerRadius": 10,
          "children": [
            {
              "type": "text",
              "content": "Core",
              "fontSize": 18,
              "fontWeight": "600",
              "fill": "#065f46"
            },
            {
              "type": "text",
              "content": "keeps the history",
              "fontSize": 14,
              "fill": "#4b5563"
            }
          ]
        }
      ]
    },
    {
      "type": "path",
      "id": "page-to-core",
      "layoutPosition": "absolute",
      "stroke": "#64748b",
      "metadata": {
        "type": "arrow",
        "start": {
          "item": "page"
        },
        "end": {
          "item": "core"
        },
        "label": "Loro update"
      }
    }
  ]
}
```
