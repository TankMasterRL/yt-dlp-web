/**
 * The animated image editor: which stretches of a video — one, or several
 * played one after another (its segments) — which part of its picture, how
 * many frames a second, how wide and in which format, and the making of the
 * file from those choices (maker.svelte.ts). Reactive state for the dialog;
 * the frames and the encoder are injected (the dialog's <video> and the
 * animate worker; tests pass fakes).
 */
import {
	DEFAULT_FPS,
	DEFAULT_SPAN,
	MAX_FRAMES,
	defaultRange,
	evenRates,
	frameCount,
	frameTimes,
	fullFrame,
	moveRange,
	outputSize,
	spanOf,
	suggestedFps,
	type Rect,
	type TimeRange
} from './clip';
import type { FrameSource, VideoMetadata } from './frames';
import { AnimationMaker, type Animation, type SpawnEncoder } from './maker.svelte';

/** An animation of a video: the stretches of it that it shows, in order. */
export interface VideoAnimation extends Animation {
	/** As they were made, whatever the editor shows now. */
	segments: TimeRange[];
}

export const DEFAULT_WIDTH = 480;

export class AnimationEditor extends AnimationMaker<VideoAnimation> {
	/** The video's size and length; null until its metadata is in. */
	media = $state<VideoMetadata | null>(null);
	/** The video's own frame rate, when the browser has shown enough of it to tell. */
	sourceFps = $state<number | null>(null);
	/** Replaced, never changed in place: each edit is a new list. */
	#segments = $state.raw<TimeRange[]>([{ start: 0, end: DEFAULT_SPAN }]);
	#selected = $state(0);
	crop = $state<Rect>({ x: 0, y: 0, width: 0, height: 0 });
	#fps = $state(DEFAULT_FPS);
	width = $state(DEFAULT_WIDTH);

	readonly frameCount = $derived(
		this.#segments.reduce((sum, segment) => sum + frameCount(segment, this.fps), 0)
	);
	readonly size = $derived(outputSize(this.crop, this.width));
	readonly tooLong = $derived(this.frameCount > MAX_FRAMES);
	/** Whether every frame steps the same number of the video's pictures (or nobody knows). */
	readonly even = $derived(this.sourceFps === null || evenRates(this.sourceFps).includes(this.fps));

	/**
	 * Whether the frame rate is settled — chosen, or taken by a render — so that
	 * the video's own rate, learned after the editor opened, leaves it be.
	 */
	#fpsSettled = false;

	constructor(spawn: SpawnEncoder) {
		super(spawn);
	}

	/** Frames a second in the animation. */
	get fps(): number {
		return this.#fps;
	}

	set fps(fps: number) {
		this.#fps = fps;
		this.#fpsSettled = true;
	}

	/** The stretches of the video the animation shows, in order: at least one. */
	get segments(): readonly TimeRange[] {
		return this.#segments;
	}

	/** Which of them is being edited. */
	get selected(): number {
		return this.#selected;
	}

	/** The segment being edited. */
	get range(): TimeRange {
		return this.#segments[this.#selected];
	}

	set range(range: TimeRange) {
		this.#segments = this.#segments.with(this.#selected, { start: range.start, end: range.end });
	}

	/** Edits segment `index`. */
	select(index: number): void {
		if (index >= 0 && index < this.#segments.length) this.#selected = index;
	}

	/**
	 * Adds a segment after the one being edited, and edits it: as long as that
	 * one, from where it ends — or as near as the video's end allows.
	 */
	addSegment(): void {
		const { start, end } = this.range;
		const next = moveRange(
			{ start: end, end: end + (end - start) },
			0,
			this.media?.duration ?? end
		);
		const at = this.#selected + 1;
		this.#segments = this.#segments.toSpliced(at, 0, next);
		this.#selected = at;
	}

	/** Takes segment `index` out, unless it is the only one; the one in its place is edited. */
	removeSegment(index: number): void {
		if (this.#segments.length < 2 || !this.#segments[index]) return;
		const segments = this.#segments.toSpliced(index, 1);
		let selected = this.#selected;
		if (index < selected || selected >= segments.length) selected--;
		this.#segments = segments;
		this.#selected = selected;
	}

	/** Moves segment `index` `by` places along (−1: earlier), if there is room. */
	moveSegment(index: number, by: number): void {
		const to = index + by;
		const segments = [...this.#segments];
		if (!segments[index] || !segments[to]) return;
		const editing = segments[this.#selected];
		[segments[index], segments[to]] = [segments[to], segments[index]];
		this.#segments = segments;
		this.#selected = segments.indexOf(editing);
	}

	/**
	 * A video to work on: the first seconds of all of its picture, at a rate that
	 * suits its own — known now, or learned later (`learnSourceFps`).
	 */
	setMedia(media: VideoMetadata, sourceFps: number | null = null): void {
		this.media = media;
		this.sourceFps = sourceFps;
		this.#fps = suggestedFps(sourceFps);
		this.#fpsSettled = false;
		this.#segments = [defaultRange(media.duration)];
		this.#selected = 0;
		this.crop = fullFrame(media);
		this.result = null;
		this.error = null;
	}

	/**
	 * The video's own rate, learned once the editor is open (null: it could not
	 * be told). The animation's rate becomes one that suits it, unless a rate
	 * was chosen or rendered meanwhile.
	 */
	learnSourceFps(sourceFps: number | null): void {
		this.sourceFps = sourceFps;
		if (!this.#fpsSettled) this.#fps = suggestedFps(sourceFps);
	}

	/**
	 * Makes the animation from frames out of `source`: every segment's in
	 * turn, once the source has got ready over the stretch spanning them all.
	 * Resolves with what it made, or null when it made nothing (cancelled,
	 * failed — `error` says why — or not begun).
	 */
	async render(source: FrameSource): Promise<VideoAnimation | null> {
		if (this.rendering || !this.media || this.tooLong) return null;
		const segments = this.#segments.map(({ start, end }) => ({ start, end }));
		const crop = { ...this.crop };
		const size = { ...this.size };
		const { format, fps, quality } = this;
		this.#fpsSettled = true;
		const stretches = segments.map((segment) => frameTimes(segment, fps));
		const times = stretches.flat();
		return this.make({
			options: { format, ...size, fps, quality },
			count: times.length,
			stretches: stretches.map((stretch) => stretch.length),
			prepare: async (signal) => source.prepare?.(spanOf(segments), signal),
			take: (i, signal) => source.frameAt(times[i], crop, size, signal),
			made: (blob) => ({
				format,
				blob,
				...size,
				frames: times.length,
				duration: times.length / fps,
				fps,
				segments
			})
		});
	}
}
