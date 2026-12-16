/**
 * The animated images made in this page, to look at again: held in memory as
 * the page holds them, never stored. A reload or a closed tab lets every one
 * go; saving one is how to keep it. One per page (`getGallery`), like the
 * library: moving between the app's pages keeps them.
 *
 * Each says what it shows, in order (its parts): stretches of a video — one,
 * or the segments of one animation — and, once animations are joined,
 * whatever each of them showed, animated images from the device included.
 */
import { formatBytes } from '#lib/formats.ts';
import { exportFileName } from '#lib/storage/present.ts';
import { importedTitle } from '#lib/storage/imported.ts';
import { animationFileName, formatClipTime, stretches, type TimeRange } from './clip';
import type { VideoAnimation } from './editor.svelte';
import { FORMATS } from './formats';
import type { Animation } from './maker.svelte';
import { frameCount, seconds, type ViewedImage } from './viewed';

/** The video an animation was made of: what its file is named after. */
export interface AnimationSource {
	title: string;
	formatId?: string;
}

/** One stretch of what an animation shows: of a video, or an animated image from the device. */
export type AnimationPart =
	| { readonly kind: 'video'; readonly source: AnimationSource; readonly range: TimeRange }
	| { readonly kind: 'image'; readonly name: string };

export interface MadeAnimation extends Animation {
	/** Unique in this page, and never given again. */
	readonly id: string;
	/** What it shows, in order. */
	readonly parts: readonly AnimationPart[];
	/** When it was made (ms since the epoch). */
	readonly madeAt: number;
}

const copySource = ({ title, formatId }: AnimationSource): AnimationSource =>
	formatId === undefined ? { title } : { title, formatId };

const copyPart = (part: AnimationPart): AnimationPart =>
	part.kind === 'video'
		? {
				kind: 'video',
				source: copySource(part.source),
				range: { start: part.range.start, end: part.range.end }
			}
		: { kind: 'image', name: part.name };

export class AnimationGallery {
	/** Replaced, never changed in place: the Blobs and their details need no deep proxies. */
	#items = $state.raw<MadeAnimation[]>([]);
	/** What they hold together, in bytes. */
	readonly bytes = $derived(this.#items.reduce((sum, a) => sum + a.blob.size, 0));
	#made = 0;
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	/** Newest first. */
	get items(): readonly MadeAnimation[] {
		return this.#items;
	}

	/** Keeps an animation made of `source`, a part for each segment; what is kept is a copy. */
	add({ segments, ...animation }: VideoAnimation, source: AnimationSource): MadeAnimation {
		return this.#keep(
			animation,
			segments.map((range) => ({ kind: 'video', source, range }))
		);
	}

	/** Keeps an animation joined of others, showing their `parts` in turn; what is kept is a copy. */
	addJoined(animation: Animation, parts: readonly AnimationPart[]): MadeAnimation {
		return this.#keep(animation, parts);
	}

	#keep(
		{ format, blob, width, height, frames, duration, fps }: Animation,
		parts: readonly AnimationPart[]
	): MadeAnimation {
		const made: MadeAnimation = {
			format,
			blob,
			width,
			height,
			frames,
			duration,
			fps,
			parts: parts.map(copyPart),
			id: `animation-${++this.#made}`,
			madeAt: this.#now()
		};
		this.#items = [made, ...this.#items];
		return made;
	}

	get(id: string): MadeAnimation | undefined {
		return this.#items.find((a) => a.id === id);
	}

	/** Lets one go: once nothing shows it any more, the browser can free its bytes. */
	remove(id: string): void {
		this.#items = this.#items.filter((a) => a.id !== id);
	}
}

let gallery: AnimationGallery | undefined;

/** The page's one gallery. */
export function getGallery(): AnimationGallery {
	return (gallery ??= new AnimationGallery());
}

/** Parts one after another of the same video, or one image from the device. */
type Group =
	{ kind: 'video'; source: AnimationSource; ranges: TimeRange[] } | { kind: 'image'; name: string };

const sameSource = (a: AnimationSource, b: AnimationSource) =>
	a.title === b.title && a.formatId === b.formatId;

function groupsOf(parts: readonly AnimationPart[]): Group[] {
	const groups: Group[] = [];
	for (const part of parts) {
		const last = groups.at(-1);
		if (part.kind === 'image') groups.push({ kind: 'image', name: part.name });
		else if (last?.kind === 'video' && sameSource(last.source, part.source))
			last.ranges.push(part.range);
		else groups.push({ kind: 'video', source: part.source, ranges: [part.range] });
	}
	return groups;
}

/** The one video an animation shows stretches of, or null when it joins more. */
function onlyVideo(parts: readonly AnimationPart[]) {
	const groups = groupsOf(parts);
	return groups.length === 1 && groups[0].kind === 'video' ? groups[0] : null;
}

/** Each name once, in order: a video shown twice, apart, is still one video. */
const names = (groups: Group[], name: (group: Group) => string) => [...new Set(groups.map(name))];

/** What a kept animation is called: its video, or what it joins, each once: 'bbf-360 + colors.gif'. */
export function animationTitle({ parts }: MadeAnimation): string {
	return names(groupsOf(parts), (g) => (g.kind === 'video' ? g.source.title : g.name)).join(' + ');
}

/** What an animation is saved as: the name the animation maker gives it, or what it joins. */
export function madeFileName({ parts, format }: Pick<MadeAnimation, 'parts' | 'format'>): string {
	const video = onlyVideo(parts);
	if (video) return animationFileName(video.source, video.ranges, format);
	const title = names(groupsOf(parts), (g) =>
		g.kind === 'video' ? g.source.title : importedTitle(g.name)
	).join(' + ');
	return exportFileName({ title, ext: FORMATS[format].ext });
}

/**
 * What a kept animation is called on the page: 'GIF of <video>, 0:00.5 to
 * 0:01.5', every segment named, and what it joins in turn ('…, then clip.gif').
 */
export function describeAnimation({ format, parts }: MadeAnimation): string {
	const shows = groupsOf(parts).map((g) =>
		g.kind === 'video' ? `${g.source.title}, ${stretches(g.ranges)}` : g.name
	);
	return `${FORMATS[format].label} of ${shows.join(', then ')}`;
}

/** Segments a card names; the rest are counted. */
const BRIEF_SEGMENTS = 2;

/** What a card says it shows: '0:00.5–0:01.5', the first few of several, or '3 joined'. */
export function briefParts({ parts }: MadeAnimation): string {
	const video = onlyVideo(parts);
	if (!video) return `${groupsOf(parts).length} joined`;
	const shown = video.ranges.length > BRIEF_SEGMENTS + 1 ? BRIEF_SEGMENTS : video.ranges.length;
	const brief = video.ranges
		.slice(0, shown)
		.map(({ start, end }) => `${formatClipTime(start)}–${formatClipTime(end)}`)
		.join(', ');
	const more = video.ranges.length - shown;
	return more ? `${brief} + ${more} more` : brief;
}

/** What parts show, in words: '0:00.5 to 0:01.0 of bbf-360, then colors.gif'. */
export function describeParts(parts: readonly AnimationPart[]): string {
	return groupsOf(parts)
		.map((g) => (g.kind === 'video' ? `${stretches(g.ranges)} of ${g.source.title}` : g.name))
		.join(', then ');
}

/** What the viewer shows of a kept animation: the video and the stretches of it, or what it joins. */
export function viewMade(animation: MadeAnimation): ViewedImage {
	const { id, blob, width, height, parts, frames, duration } = animation;
	const label = FORMATS[animation.format].label;
	const video = onlyVideo(parts);
	const shows = describeParts(parts);
	return {
		id,
		blob,
		width,
		height,
		title: animationTitle(animation),
		what: video ? `${label} of ${stretches(video.ranges)} of the video` : `${label} of ${shows}`,
		alt: `The animated ${label}: ${shows}`,
		details: [
			`${width} × ${height} px`,
			frameCount(frames),
			seconds(duration),
			formatBytes(blob.size)
		].join(' · '),
		label,
		unshowable: `This browser can't show ${label} images. The file is fine: save it, and open it with a browser or viewer that can.`,
		fileName: madeFileName(animation)
	};
}
