/**
 * The making of an animated image, whatever its frames are taken from — the
 * stretches of a video (the editor), or animated images joined end to end
 * (the joiner): a format and quality, the frames encoded one by one while the
 * next is taken, progress, cancelling, and the file made or the reason there
 * is none. Reactive state for the dialogs; the encoder is injected (the
 * animate worker; tests pass the encoders in-thread).
 */
import { PALETTE_SAMPLES, sampleStretches } from './clip';
import type { EncodeOptions } from './client';
import { DEFAULT_QUALITY, FORMATS, type AnimationFormat } from './formats';

/** Encodes frames into an animated image (the animate worker, in the app). */
export interface AnimationEncoder {
	/**
	 * Starts an animation. `samples` (RGBA frames spread over it) are for
	 * formats whose colors come from a palette, and empty for the others.
	 */
	begin(options: EncodeOptions, samples: Uint8ClampedArray[]): Promise<void>;
	/** Appends the next frame. Its pixels are handed over. */
	frame(pixels: Uint8ClampedArray): Promise<void>;
	finish(): Promise<Blob>;
	/** Stops at any point: calls still waiting fail with an AbortError. */
	close(): void;
}

export type SpawnEncoder = () => AnimationEncoder;

/** An animated image made here. */
export interface Animation {
	format: AnimationFormat;
	blob: Blob;
	width: number;
	height: number;
	frames: number;
	/** Seconds. */
	duration: number;
	/** Frames a second it was made at. */
	fps: number;
}

/** One making: what to make, how many frames, and how each is taken. */
export interface Making<Made extends Animation> {
	options: EncodeOptions;
	count: number;
	/**
	 * The frames of each stretch it plays in turn (segments, joined images),
	 * adding up to `count`: a palette is taken from every one. One, if left out.
	 */
	stretches?: readonly number[];
	/** Gets ready to take frames (learns where a video's pictures start). */
	prepare?: (signal: AbortSignal) => Promise<void>;
	/** Frame `index`, as RGBA pixels of the options' size. */
	take: (index: number, signal: AbortSignal) => Promise<Uint8ClampedArray>;
	/** What was made, from its file. */
	made: (blob: Blob) => Made;
}

export class AnimationMaker<Made extends Animation> {
	format = $state<AnimationFormat>('gif');
	/** For lossy formats. */
	quality = $state(DEFAULT_QUALITY);
	rendering = $state(false);
	/** Frames taken so far, while rendering. */
	progress = $state<{ done: number; total: number } | null>(null);
	result = $state<Made | null>(null);
	error = $state<string | null>(null);

	#spawn: SpawnEncoder;
	#controller: AbortController | null = null;
	#encoder: AnimationEncoder | null = null;

	constructor(spawn: SpawnEncoder) {
		this.#spawn = spawn;
	}

	/**
	 * Makes the animation. A palette's colors come from frames spread across
	 * every stretch of it, taken first; those are kept and sent again in their turn, so no frame
	 * is taken twice. One frame is in the encoder while the next is taken.
	 * Resolves with what it made, or null when it made nothing (cancelled, or
	 * failed — `error` says why).
	 */
	protected async make({
		options,
		count,
		stretches = [count],
		prepare,
		take,
		made
	}: Making<Made>): Promise<Made | null> {
		const controller = new AbortController();
		const { signal } = controller;
		const encoder = this.#spawn();
		this.#controller = controller;
		this.#encoder = encoder;
		this.result = null;
		this.error = null;
		this.rendering = true;
		this.progress = { done: 0, total: count };

		const taken = async (i: number) => {
			const pixels = await take(i, signal);
			this.progress!.done++;
			return pixels;
		};
		try {
			await prepare?.(signal);
			const samples = new Map<number, Uint8ClampedArray>();
			if (FORMATS[options.format].palette) {
				for (const i of sampleStretches(stretches, PALETTE_SAMPLES)) {
					samples.set(i, await taken(i));
				}
			}
			await encoder.begin(options, [...samples.values()]);
			let pending: Promise<void> = Promise.resolve();
			for (let i = 0; i < count; i++) {
				const pixels = samples.get(i) ?? (await taken(i));
				samples.delete(i);
				await pending;
				pending = encoder.frame(pixels);
				// Awaited in turn; until then, a failure is not "unhandled".
				pending.catch(() => {});
			}
			await pending;
			const result = made(await encoder.finish());
			this.result = result;
			return result;
		} catch (e) {
			if ((e as Error).name !== 'AbortError') this.error = (e as Error).message;
			return null;
		} finally {
			encoder.close();
			if (this.#encoder === encoder) {
				this.#encoder = null;
				this.#controller = null;
			}
			this.rendering = false;
			this.progress = null;
		}
	}

	/** Stops a render under way; it ends with neither a result nor an error. */
	cancel(): void {
		this.#controller?.abort(new DOMException('The animation was cancelled', 'AbortError'));
		this.#encoder?.close();
	}
}
