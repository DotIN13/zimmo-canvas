// CodeMirror 6 and KaTeX, as the editor's other files take them: each package as one namespace,
// so the files carried from the Documents mockup (3.18, D.11) read as they did there. The packages
// are pinned in package.json; one copy each of @codemirror/state and view, or CodeMirror breaks.
import * as state from "@codemirror/state";
import * as view from "@codemirror/view";
import * as language from "@codemirror/language";
import * as commands from "@codemirror/commands";
import * as markdown from "@codemirror/lang-markdown";
import * as highlight from "@lezer/highlight";
import * as search from "@codemirror/search";

export { state, view, language, commands, markdown, highlight, search };
export const loadJavascript = () => import("@codemirror/lang-javascript").then((m) => m.javascript());
export const loadKatex = () => import("katex").then((m) => m.default || m);
