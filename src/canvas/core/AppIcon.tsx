// How each kind of thing is shown wherever it is listed: the launcher, a window's top row, the
// minimized row. An app goes by its own icon on a rounded tile of its own colour (app.list answers
// both; a person's app may give them in its app.json). Cards, canvases, items and files keep quiet
// neutral icons. An agent is always its own face, never a stand-in picture.

import { Activity, AppWindow, AudioLines, BookOpen, Bookmark, Bug, Calculator, Calendar, Camera, ChartColumn, Clock, Code, Database, FileText, Folder, Gamepad2, Globe, Heart, History, Image, Kanban, LayoutGrid, ListChecks, Mail, Map, MessageCircle, MessagesSquare, Mic, Music, NotebookPen, Palette, PanelTop, Rocket, Search, Settings, ShoppingCart, SlidersHorizontal, SquareTerminal, Star, StickyNote, Table, Type, Users, Video, Wallet, WandSparkles } from "lucide";
import type { IconNode } from "lucide";
import { KINDS, kindOf } from "../../look/kinds.ts";
import { deck, type App } from "./deck.ts";
import { Icon } from "../../look/Icon.tsx";

/** The lucide icons an app may name. Only these are carried in the page: the whole set is far too big to bring for a name. */
const BY_NAME: Record<string, IconNode> = {
	activity: Activity,
	"app-window": AppWindow,
	"audio-lines": AudioLines,
	"book-open": BookOpen,
	bookmark: Bookmark,
	bug: Bug,
	calculator: Calculator,
	calendar: Calendar,
	camera: Camera,
	"chart-column": ChartColumn,
	clock: Clock,
	code: Code,
	database: Database,
	"file-text": FileText,
	folder: Folder,
	"gamepad-2": Gamepad2,
	globe: Globe,
	heart: Heart,
	history: History,
	image: Image,
	kanban: Kanban,
	"layout-grid": LayoutGrid,
	"list-checks": ListChecks,
	mail: Mail,
	map: Map,
	"message-circle": MessageCircle,
	mic: Mic,
	music: Music,
	"notebook-pen": NotebookPen,
	palette: Palette,
	"panel-top": PanelTop,
	rocket: Rocket,
	search: Search,
	settings: Settings,
	"shopping-cart": ShoppingCart,
	"sliders-horizontal": SlidersHorizontal,
	"square-terminal": SquareTerminal,
	star: Star,
	table: Table,
	users: Users,
	video: Video,
	wallet: Wallet,
	"wand-sparkles": WandSparkles,
};

/** The icon an app names, or the plain app icon for a name this page does not carry. */
const appIconOf = (app: Pick<App, "icon"> | undefined): IconNode => BY_NAME[app?.icon ?? ""] ?? AppWindow;

/** The quiet icon of each kind that is not an app. */
const KIND_ICONS: Record<string, IconNode> = { note: StickyNote, text: Type, conversation: MessagesSquare };

/** The icon of something found, by the kind it was found as; what its URL points at decides the rest, a file by what it is. */
export const iconOfKind = (kind: string, url: string): IconNode => KIND_ICONS[kind] ?? KINDS[kindOf(url)].icon;

/** The app a URL names, as the deck knows it. */
export function appOf(url: string): App | undefined {
	const name = /^#app\/([^/?]+)/.exec(url)?.[1];
	return name ? deck.apps.find((app) => app.name === decodeURIComponent(name)) : undefined;
}

/** An app's icon on a rounded tile of its colour. */
export function AppIcon(props: { app: Pick<App, "icon" | "color"> | undefined; size?: number }) {
	const size = () => props.size ?? 22;
	return (
		<span class="z-app-icon" style={{ width: `${size()}px`, height: `${size()}px`, "border-radius": `${Math.round(size() * 0.28)}px`, ...(props.app?.color ? { background: props.app.color } : {}) }}>
			<Icon icon={appIconOf(props.app)} size={Math.round(size() * 0.6)} />
		</span>
	);
}
