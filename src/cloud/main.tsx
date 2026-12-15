// The cloud's viewer (spec 3.24, C.9): one page for every canvas Zimmo Cloud keeps. At the
// cloud's front door it opens the person's own deck (deck-view.tsx); at a share's link, /s/<id>,
// it opens that shared canvas (shared-view.tsx). Either way a canvas is drawn by the same stage
// and the same engine as on a machine. Each is loaded only where it is shown: a person looking at
// a shared canvas opens no deck, and need not be signed in.

import "../look/tokens.css";
import "../look/kit.css";
import "../stage/stage.css";
import "./cloud.css";
import { guardPinch } from "../bridge/pinch.ts";
import { shareIn } from "./place.ts";

const root = document.getElementById("root")!;
// a pinch over the bars zooms nothing; over the canvas the stage zooms the canvas
guardPinch(window);
const share = shareIn(location.pathname);
if (share) void import("./shared-view.tsx").then((view) => view.openShare(root, share));
else void import("./deck-view.tsx").then((view) => view.openDeck(root));
