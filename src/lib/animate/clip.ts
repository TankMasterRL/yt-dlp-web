/**
 * The geometry and timing of an animated image cut from a video: which part
 * of the frame (the crop, in the video's own pixels), which stretch of time
 * (the range, in seconds), how many frames at which delays, and how big.
 * Pure, so the editor, the crop handles and the time slider share one set of
 * rules.
 */
import { MAX_TITLE, exportFileName } from '#lib/storage/present.ts';
import { FORMATS, type AnimationFormat } from './formats';

/** A region of the video frame, in whole source pixels. */
export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface Size {
	width: number;
	height: number;
}

/** Seconds into the video; frames are taken from `start` up to, not including, `end`. */
export interface TimeRange {
	start: number;
	end: number;
}

/** What a crop drag holds: the box itself, or one of its edges or corners. */
export type CropHandle = 'move' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

/** The smallest crop, per side, in source pixels (or the whole side of a smaller video). */
export const MIN_CROP = 16;
/** The shortest range, in seconds. */
export const MIN_SPAN = 0.1;
/**
 * The shortest stretch the frame timeline zooms in to, in seconds: a handful
 * of a video's pictures across the whole track, each as wide as a thumb.
 */
export const MIN_VIEW = 0.5;
/** A new editor starts with this much of the video. */
export const DEFAULT_SPAN = 5;
/**
 * Frames are grabbed one seek at a time, and a GIF of more is rarely wanted:
 * 20 s at 30 fps, a minute at 10.
 */
export const MAX_FRAMES = 600;
/**
 * At most 30: GIF delays are whole centiseconds, and browsers slow anything
 * under 2 cs down to 10.
 */
export const FPS_CHOICES = [5, 10, 12, 15, 20, 25, 30] as const;
/** What a new editor makes, unless the video's own rate suggests better. */
export const DEFAULT_FPS = 12;
export const WIDTH_CHOICES = [160, 240, 320, 480, 640, 800] as const;
/** Frames the palette is built from, spread over the range. */
export const PALETTE_SAMPLES = 16;

export function fullFrame({ width, height }: Size): Rect {
	return { x: 0, y: 0, width, height };
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const ms = (seconds: number) => Math.round(seconds * 1000) / 1000;

/**
 * `crop` with `handle` dragged by (dx, dy) source pixels: an edge moves only
 * itself, a corner its two edges, `move` the whole box. The result stays inside
 * `bounds` and never gets smaller than MIN_CROP a side.
 */
export function dragCrop(
	crop: Rect,
	handle: CropHandle,
	dx: number,
	dy: number,
	bounds: Size
): Rect {
	const [x, y] = [Math.round(dx), Math.round(dy)];
	if (handle === 'move') {
		return {
			...crop,
			x: clamp(crop.x + x, 0, bounds.width - crop.width),
			y: clamp(crop.y + y, 0, bounds.height - crop.height)
		};
	}
	const minWidth = Math.min(MIN_CROP, bounds.width);
	const minHeight = Math.min(MIN_CROP, bounds.height);
	let [left, top] = [crop.x, crop.y];
	let [right, bottom] = [crop.x + crop.width, crop.y + crop.height];
	if (handle.includes('w')) left = clamp(left + x, 0, right - minWidth);
	if (handle.includes('e')) right = clamp(right + x, left + minWidth, bounds.width);
	if (handle.includes('n')) top = clamp(top + y, 0, bottom - minHeight);
	if (handle.includes('s')) bottom = clamp(bottom + y, top + minHeight, bounds.height);
	return { x: left, y: top, width: right - left, height: bottom - top };
}

export function defaultRange(duration: number): TimeRange {
	return { start: 0, end: ms(Math.min(duration, DEFAULT_SPAN)) };
}

/**
 * `range` with one edge moved to `time`, inside the video and at least
 * `minSpan` long (MIN_SPAN for the animation's range, MIN_VIEW for the
 * stretch the timeline shows) — or all of a shorter video.
 */
export function setRangeEdge(
	range: TimeRange,
	edge: 'start' | 'end',
	time: number,
	duration: number,
	minSpan = MIN_SPAN
): TimeRange {
	const span = Math.min(minSpan, duration);
	return edge === 'start'
		? { start: ms(clamp(time, 0, range.end - span)), end: range.end }
		: { start: range.start, end: ms(clamp(time, range.start + span, duration)) };
}

/** The stretch from the earliest start of `ranges` to their latest end. */
export function spanOf(ranges: readonly TimeRange[]): TimeRange {
	return {
		start: Math.min(...ranges.map((r) => r.start)),
		end: Math.max(...ranges.map((r) => r.end))
	};
}

/** `range` shifted by `delta` seconds, as far as the video allows, its length kept. */
export function moveRange(range: TimeRange, delta: number, duration: number): TimeRange {
	const length = range.end - range.start;
	const start = ms(clamp(range.start + delta, 0, duration - length));
	return { start, end: ms(start + length) };
}

/**
 * The stretch the timeline shows, moved as little as it takes to show `time`
 * (its length kept, inside the video); `view` itself when it already does.
 */
export function revealTime(view: TimeRange, time: number, duration: number): TimeRange {
	if (time < view.start) return moveRange(view, time - view.start, duration);
	if (time > view.end) return moveRange(view, time - view.end, duration);
	return view;
}

/** How many frames `range` makes at `fps`: at least one. */
export function frameCount({ start, end }: TimeRange, fps: number): number {
	return Math.max(1, Math.round((end - start) * fps));
}

/** When each frame is taken: every 1/fps seconds from the range's start. */
export function frameTimes(range: TimeRange, fps: number): number[] {
	// Microseconds, as media elements count: no 0.30000000000000004 s seeks.
	return Array.from(
		{ length: frameCount(range, fps) },
		(_, i) => Math.round((range.start + i / fps) * 1e6) / 1e6
	);
}

/** Frame marks closer than this, in CSS pixels, would run together into a bar. */
export const MIN_MARK_GAP = 4;

/** Where the time range marks the animation's frames. */
export interface FrameMarks {
	/** Seconds: where the first frame is taken, the range's start. */
	start: number;
	/** Seconds: `count` frames' worth, a mark at the start of each. */
	length: number;
	count: number;
}

/**
 * The marks of the frames `range` makes at `fps`, on a track `trackWidth`
 * pixels wide showing `duration` seconds — or null where they would stand
 * closer than MIN_MARK_GAP.
 */
export function frameMarks(
	range: TimeRange,
	fps: number,
	duration: number,
	trackWidth: number
): FrameMarks | null {
	if (!(duration > 0 && fps > 0) || trackWidth / duration / fps < MIN_MARK_GAP) return null;
	const count = frameCount(range, fps);
	return { start: range.start, length: count / fps, count };
}

/**
 * Frame `index`'s delay in units of 1/`perSecond` s (GIF counts centiseconds,
 * WebP milliseconds). 1/fps is rarely a whole number of them, so the rounding
 * error is carried along (30 fps in centiseconds: 3, 4, 3 …) and the
 * animation runs as long as the range.
 */
export function delayAt(index: number, fps: number, perSecond: number): number {
	const at = (i: number) => Math.round((i * perSecond) / fps);
	return at(index + 1) - at(index);
}

/** The first `count` frames' delays in centiseconds, GIF's unit. */
export function frameDelays(count: number, fps: number): number[] {
	return Array.from({ length: count }, (_, i) => delayAt(i, fps, 100));
}

/** Up to `max` indices into `count` frames, evenly spread, first and last included (one: the middle). */
export function sampleIndices(count: number, max: number): number[] {
	if (count <= max) return Array.from({ length: count }, (_, i) => i);
	if (max === 1) return [Math.floor((count - 1) / 2)];
	return Array.from({ length: max }, (_, i) => Math.round((i * (count - 1)) / (max - 1)));
}

/**
 * Up to `max` indices into frames that play in stretches of `lengths` frames,
 * one after another (an animation's segments, or the images it joins): a
 * share from each, handed out a frame at a time in turn, so a short stretch
 * is taken whole before a long one gets more — spread evenly over them all,
 * a stretch much shorter than the rest got one frame or none, and its colors
 * went missing from the palette. With more stretches than `max`, one each
 * from stretches spread across them. Each share is spread over its stretch.
 */
export function sampleStretches(lengths: readonly number[], max: number): number[] {
	const shares = lengths.map(() => 0);
	let left = Math.min(
		max,
		lengths.reduce((sum, length) => sum + length, 0)
	);
	while (left > 0) {
		const open = lengths.flatMap((length, i) => (shares[i] < length ? [i] : []));
		const turn = open.length > left ? sampleIndices(open.length, left).map((k) => open[k]) : open;
		for (const i of turn) shares[i]++;
		left -= turn.length;
	}
	let offset = 0;
	return lengths.flatMap((length, i) => {
		const from = offset;
		offset += length;
		return sampleIndices(length, shares[i]).map((k) => from + k);
	});
}

/**
 * The frame rates that take a video's pictures evenly, at `sourceFps`: every
 * frame steps the same whole number of pictures on (to within 1 %, so 15 fps
 * of a 29.97 fps video counts). Any other rate steps some pictures further
 * than others — 12 fps of a 30 fps video goes 2, 3, 2, 3 — and motion judders.
 */
export function evenRates(sourceFps: number): number[] {
	return FPS_CHOICES.filter((fps) => {
		const step = sourceFps / fps;
		const whole = Math.round(step);
		return whole >= 1 && Math.abs(step - whole) <= step / 100;
	});
}

/** A new editor's rate: the even one of 10 to 15 fps that is smoothest, else the default. */
export function suggestedFps(sourceFps: number | null): number {
	const fitting = sourceFps ? evenRates(sourceFps).filter((fps) => fps >= 10 && fps <= 15) : [];
	return fitting.at(-1) ?? DEFAULT_FPS;
}

/** 30 → '30'; 30000/1001 → '29.97'. */
export function formatFps(fps: number): string {
	return String(Number(fps.toFixed(2)));
}

/** The crop scaled to `width` (never up), its shape kept. */
export function outputSize(crop: Rect, width: number): Size {
	const w = Math.min(width, crop.width);
	return { width: w, height: Math.max(1, Math.round((crop.height * w) / crop.width)) };
}

/** 1.54 → '0:01.5'; 3725.25 → '1:02:05.3'. */
export function formatClipTime(seconds: number): string {
	const tenths = Math.round(seconds * 10);
	const h = Math.floor(tenths / 36000);
	const m = Math.floor((tenths % 36000) / 600);
	const s = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** 'a', 'a and b', 'a, b and c'. */
function listed(items: string[]): string {
	return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** The stretches of a video, in words: '0:00.5 to 0:01.0 and 0:01.5 to 0:02.0'. */
export function stretches(ranges: readonly TimeRange[]): string {
	return listed(
		ranges.map(({ start, end }) => `${formatClipTime(start)} to ${formatClipTime(end)}`)
	);
}

/** Segments named in a file's name; the rest are counted. */
const NAMED_SEGMENTS = 3;

/**
 * 'Title (0.5s-1.5s) [formatId].gif' ('Title (0.5s-1.5s).gif' for a video from
 * this device; 'Title (0.5s-1.0s, 1.5s-2.0s).gif' for one of two segments),
 * the segments kept even for the longest titles.
 */
export function animationFileName(
	item: { title: string; formatId?: string },
	segments: readonly TimeRange[],
	format: AnimationFormat
): string {
	const named = segments.slice(0, NAMED_SEGMENTS).map(({ start, end }) => {
		return `${start.toFixed(1)}s-${end.toFixed(1)}s`;
	});
	const more = segments.length - named.length;
	const stretches = named.join(', ') + (more ? ` + ${more} more` : '');
	// The title gives way to the segments: a file name keeps MAX_TITLE characters in all.
	const title = `${item.title.slice(0, MAX_TITLE - stretches.length - 3)} (${stretches})`;
	return exportFileName({ title, formatId: item.formatId, ext: FORMATS[format].ext });
}
