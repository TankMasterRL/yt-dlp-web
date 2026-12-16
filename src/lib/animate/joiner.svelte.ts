/**
 * Animated images joined end to end into one: which (the parts, in order —
 * animations made in this tab, or images from the device), at which rate, how
 * wide and in which format, and the making of it (maker.svelte.ts) from the
 * parts' frames played in turn (join.ts). Reactive state for the join dialog;
 * the frames and the encoder are injected (the browser's decoder and the
 * animate worker; tests pass fakes).
 */
import { MAX_FRAMES, WIDTH_CHOICES, type Size } from './clip';
import type { ImageFrames } from './decode';
import type { AnimationPart } from './gallery.svelte';
import {
	evenAt,
	fitInto,
	joinFps,
	joinedFrames,
	locateFrame,
	partDuration,
	partFps,
	type JoinCanvas,
	type JoinedFrames
} from './join';
import { AnimationMaker, type Animation, type SpawnEncoder } from './maker.svelte';

/** An animated image to join. */
export interface JoinPart {
	/** Unique in its joiner: the same image may be joined twice. */
	readonly id: string;
	/** What the dialog calls it: an animation made here, or the file's name. */
	readonly name: string;
	/** Its file, to show. */
	readonly blob: Blob;
	readonly frames: ImageFrames;
	/** What it shows, carried into the joined animation's description. */
	readonly shows: readonly AnimationPart[];
}

/** Animated images joined into one. */
export interface JoinedAnimation extends Animation {
	/** What its parts show, in turn. */
	shows: AnimationPart[];
}

/** Fewer than two parts is nothing to join. */
export const MIN_PARTS = 2;
/** The widest a joined animation starts out: the widest the editor makes. */
const WIDEST = Math.max(...WIDTH_CHOICES);

export class AnimationJoiner extends AnimationMaker<JoinedAnimation> {
	/** Replaced, never changed in place. */
	#parts = $state.raw<JoinPart[]>([]);
	#fps = $state(joinFps([]));
	/** Whether the rate was chosen: until then, it follows the parts (`joinFps`). */
	#fpsChosen = false;
	/** The width chosen; null for the first part's own (no wider than WIDEST). */
	#width = $state<number | null>(null);

	/** Seconds the parts play, one after another. */
	readonly duration = $derived(this.#parts.reduce((sum, p) => sum + partDuration(p.frames), 0));
	/** Each part's own frame rate, in order. */
	readonly rates = $derived(this.#parts.map((p) => partFps(p.frames.durations)));
	/** The first part's shape, as wide as chosen. */
	readonly size: Size = $derived.by(() => {
		const first = this.#parts[0]?.frames;
		if (!first) return { width: 0, height: 0 };
		const width = this.width;
		return { width, height: Math.max(1, Math.round((first.height * width) / first.width)) };
	});
	readonly frameCount = $derived(
		this.#parts.length ? Math.max(1, Math.round(this.duration * this.#fps)) : 0
	);
	readonly tooLong = $derived(this.frameCount > MAX_FRAMES);
	/** Whether there is something to join: two parts or more, and not too many frames. */
	readonly ready = $derived(this.#parts.length >= MIN_PARTS && !this.tooLong);
	/** The parts (numbered from 1) whose frames the rate shows unevenly: their motion judders. */
	readonly uneven = $derived(
		this.rates.flatMap((rate, i) => (evenAt(this.#fps, rate) ? [] : [i + 1]))
	);
	/** The parts (numbered from 1) of another shape than the first: fitted in, on black. */
	readonly fitted = $derived.by(() => {
		const { width, height } = this.size;
		return this.#parts.flatMap(({ frames }, i) => {
			const box = fitInto(frames, this.size);
			return box.width === width && box.height === height ? [] : [i + 1];
		});
	});
	/** The widths to choose from: the editor's, and the first part's own. */
	readonly widths = $derived.by(() => {
		const own = this.#parts[0]?.frames.width;
		const widths = new Set<number>(WIDTH_CHOICES);
		if (own && own < WIDEST) widths.add(own);
		return [...widths].sort((a, b) => a - b);
	});

	constructor(spawn: SpawnEncoder) {
		super(spawn);
	}

	/** In the order they play. */
	get parts(): readonly JoinPart[] {
		return this.#parts;
	}

	/** Frames a second in the joined animation. */
	get fps(): number {
		return this.#fps;
	}

	set fps(fps: number) {
		this.#fps = fps;
		this.#fpsChosen = true;
	}

	/** How wide the joined animation is: as chosen, or the first part's width. */
	get width(): number {
		return this.#width ?? Math.min(this.#parts[0]?.frames.width ?? WIDEST, WIDEST);
	}

	set width(width: number) {
		this.#width = width;
	}

	/** Adds a part at the end. */
	add(part: JoinPart): void {
		this.#parts = [...this.#parts, part];
		this.#follow();
	}

	/** Takes a part out, and lets go of its frames; never while joining (they are in use). */
	remove(id: string): void {
		const part = this.#parts.find((p) => p.id === id);
		if (!part || this.rendering) return;
		this.#parts = this.#parts.filter((p) => p !== part);
		part.frames.close();
		this.#follow();
	}

	/** Moves a part `by` places along (−1: earlier), if there is room; never while joining. */
	move(id: string, by: number): void {
		const parts = [...this.#parts];
		const at = parts.findIndex((p) => p.id === id);
		const to = at + by;
		if (at < 0 || !parts[to] || this.rendering) return;
		[parts[at], parts[to]] = [parts[to], parts[at]];
		this.#parts = parts;
	}

	/** Lets go of every part, stopping a join under way. */
	close(): void {
		this.cancel();
		for (const part of this.#parts) part.frames.close();
		this.#parts = [];
	}

	/** The rate follows the parts until one is chosen. */
	#follow(): void {
		if (!this.#fpsChosen) this.#fps = joinFps(this.rates);
	}

	/**
	 * Makes the joined animation: its frames are taken every 1/fps s, each from
	 * the middle of its time, so that a part at the same rate, its delays
	 * rounded (a GIF's centiseconds), still gives each frame once. Resolves
	 * with what it made, or null when it made nothing (cancelled, failed —
	 * `error` says why — or not ready).
	 */
	async render(canvas?: JoinCanvas): Promise<JoinedAnimation | null> {
		if (this.rendering || !this.ready) return null;
		const parts = this.#parts;
		const size = { ...this.size };
		const { format, fps, quality, frameCount: count } = this;
		const shows = parts.flatMap((p) => p.shows);
		const time = (i: number) => (i + 0.5) / fps;
		const images = parts.map((p) => p.frames);
		// How many of the animation's frames each part is shown for.
		const stretches = parts.map(() => 0);
		for (let i = 0; i < count; i++) stretches[locateFrame(images, time(i)).part]++;
		let frames: JoinedFrames;
		return this.make({
			options: { format, ...size, fps, quality },
			count,
			stretches,
			prepare: async () => {
				frames = joinedFrames(images, canvas);
			},
			take: (i, signal) => frames.frameAt(time(i), size, signal),
			made: (blob) => ({
				format,
				blob,
				...size,
				frames: count,
				duration: count / fps,
				fps,
				shows
			})
		});
	}
}
