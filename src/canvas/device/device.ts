// Which kind of device the page is on (spec 3.15, rules/devices.json): a phone shows one window at
// a time filling the screen and keeps agents tucked; a tablet and a computer have free windows.

import { createSignal } from "solid-js";

const narrow = matchMedia("(max-width: 640px)");
const coarse = matchMedia("(pointer: coarse)");

const [isPhone, setPhone] = createSignal(narrow.matches);
const [isTouch, setTouch] = createSignal(coarse.matches);
narrow.addEventListener("change", () => setPhone(narrow.matches));
coarse.addEventListener("change", () => setTouch(coarse.matches));

/** True on a screen as narrow as a phone's. */
export const phone = isPhone;
/** True when the main pointer is a finger. */
export const touch = isTouch;
