// Whether a card or an app is playing something the person hears.

/** True when a video or a sound under `root` plays aloud. A muted one is decoration and does not count. */
export const playsAloud = (root: ParentNode | null | undefined): boolean =>
	[...(root?.querySelectorAll<HTMLMediaElement>("video, audio") ?? [])].some((media) => !media.paused && !media.ended && !media.muted && media.volume > 0);
