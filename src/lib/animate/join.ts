/**
 * Animated images joined end to end, as one animation: the timing and the
 * geometry of it. Each image (a part) plays whole, one after another, at the
 * joined animation's own rate; a part of another shape is fitted in whole,
 * centred, on black — every format the app makes shows black the same, and
 * GIF, JPEG XL and AVIF have no use for transparent pixels from elsewhere.
 * The frames come from the browser's decoder (decode.ts).
 */
import { DEFAULT_FPS, FPS_CHOICES, type Rect, type Size } from './clip';
import type { ImageFrames } from './decode';

/** Where `picture` stands fitted whole into `box`, centred, in whole pixels. */
export function fitInto(picture: Size, box: Size): Rect {
	const scale = Math.min(box.width / picture.width, box.height / picture.height);
	const width = Math.min(box.width, Math.max(1, Math.round(picture.width * scale)));
	const height = Math.min(box.height, Math.max(1, Math.round(picture.height * scale)));
	return {
		x: Math.round((box.width - width) / 2),
		y: Math.round((box.height - height) / 2),
		width,
		height
	};
}

const sum = (values: readonly number[]) => values.reduce((total, v) => total + v, 0);

/** How long a part plays, in seconds. */
export const partDuration = (part: Pick<ImageFrames, 'durations'>): number => sum(part.durations);

/** A part's frame rate: its frames over its length (a GIF's rounded delays even out). */
export function partFps(durations: readonly number[]): number {
	return durations.length / sum(durations);
}

/**
 * Whether a part at `rate` plays evenly at `fps`: each of its frames shown for
 * the same number of the animation's frames, or each step skipping the same
 * number of its own — to within 1 %, so 29.97 fps counts as 30.
 */
export function evenAt(fps: number, rate: number): boolean {
	const whole = (ratio: number) => {
		const nearest = Math.round(ratio);
		return nearest >= 1 && Math.abs(ratio - nearest) <= ratio / 100;
	};
	return whole(fps / rate) || whole(rate / fps);
}

/**
 * The rate to join parts at: the slowest that shows every frame of every part
 * evenly; else the slowest that shows every frame; else the fastest there is.
 */
export function joinFps(rates: readonly number[]): number {
	if (!rates.length) return DEFAULT_FPS;
	const fastest = Math.max(...rates);
	const everyFrame = FPS_CHOICES.filter((fps) => fps >= fastest * 0.99);
	return (
		everyFrame.find((fps) => rates.every((rate) => evenAt(fps, rate))) ??
		everyFrame[0] ??
		FPS_CHOICES[FPS_CHOICES.length - 1]
	);
}

/** Which part, and which of its frames, is shown `time` seconds into the parts played in turn. */
export function locateFrame(
	parts: readonly Pick<ImageFrames, 'durations'>[],
	time: number
): { part: number; frame: number } {
	let left = time;
	for (const [part, { durations }] of parts.entries()) {
		const length = sum(durations);
		if (left < length || part === parts.length - 1) {
			let frame = 0;
			for (let at = durations[0]; frame < durations.length - 1 && at <= left;) {
				frame++;
				at += durations[frame];
			}
			return { part, frame };
		}
		left -= length;
	}
	return { part: 0, frame: 0 };
}

/** What this needs of a canvas and its 2D context. */
export interface JoinCanvas {
	width: number;
	height: number;
	getContext(
		type: '2d',
		options: { willReadFrequently: boolean }
	): {
		fillStyle: string | CanvasGradient | CanvasPattern;
		imageSmoothingEnabled: boolean;
		imageSmoothingQuality: ImageSmoothingQuality;
		fillRect(x: number, y: number, width: number, height: number): void;
		drawImage(
			image: CanvasImageSource,
			sx: number,
			sy: number,
			sw: number,
			sh: number,
			dx: number,
			dy: number,
			dw: number,
			dh: number
		): void;
		getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
	} | null;
}

/** The frames of parts played in turn, each picture fitted into the animation's size on black. */
export interface JoinedFrames {
	/** The picture `time` seconds in, as RGBA pixels of `size`: the caller's to hand over. */
	frameAt(time: number, size: Size, signal?: AbortSignal): Promise<Uint8ClampedArray>;
}

export function joinedFrames(
	parts: readonly ImageFrames[],
	canvas: JoinCanvas = document.createElement('canvas')
): JoinedFrames {
	const context = canvas.getContext('2d', { willReadFrequently: true });
	if (!context) throw new Error('This browser gives the page no 2D canvas');
	/** The last picture drawn: a frame shown for several of the animation's is drawn once. */
	let last: { part: number; frame: number; size: Size; pixels: Uint8ClampedArray } | null = null;
	return {
		async frameAt(time, size, signal) {
			signal?.throwIfAborted();
			const { part, frame } = locateFrame(parts, time);
			if (
				last?.part === part &&
				last.frame === frame &&
				last.size.width === size.width &&
				last.size.height === size.height
			) {
				return last.pixels.slice();
			}
			const image = parts[part];
			const drawn = await image.frame(frame);
			try {
				signal?.throwIfAborted();
				if (canvas.width !== size.width || canvas.height !== size.height) {
					canvas.width = size.width;
					canvas.height = size.height;
				}
				// Resizing a canvas resets its context's state.
				context.fillStyle = '#000';
				context.fillRect(0, 0, size.width, size.height);
				context.imageSmoothingEnabled = true;
				context.imageSmoothingQuality = 'high';
				const box = fitInto(image, size);
				context.drawImage(
					drawn.image,
					0,
					0,
					image.width,
					image.height,
					box.x,
					box.y,
					box.width,
					box.height
				);
			} finally {
				drawn.close();
			}
			const pixels = context.getImageData(0, 0, size.width, size.height).data;
			last = { part, frame, size: { ...size }, pixels: pixels.slice() };
			return pixels;
		}
	};
}
