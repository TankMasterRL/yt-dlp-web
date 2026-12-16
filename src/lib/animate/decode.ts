/**
 * The frames of an animated image, as the browser shows them, read by its own
 * decoder (WebCodecs' ImageDecoder): to join animated images, each is played
 * through frame by frame and made again. Each frame comes whole — the
 * format's disposal and blending done — at the size the image is shown, with
 * how long it is shown. Where the browser has no ImageDecoder, or none for an
 * image's type, its frames can't be read, and the page says so.
 */
import { FORMATS } from './formats';
import { SIGNATURE_BYTES, imageFormat } from './read';

/** A frame to draw, until closed. */
export interface DrawnFrame {
	readonly image: CanvasImageSource;
	close(): void;
}

/** An animated image's frames, read one at a time. */
export interface ImageFrames {
	/** As shown. */
	readonly width: number;
	readonly height: number;
	/** Seconds each frame is shown, as browsers show it. */
	readonly durations: readonly number[];
	/** Frame `index`, decoded again: drawn, then closed. */
	frame(index: number): Promise<DrawnFrame>;
	/** Lets go of the decoder. */
	close(): void;
}

/** What this needs of WebCodecs' ImageDecoder. */
export interface FrameDecoder {
	isTypeSupported(type: string): Promise<boolean>;
	new (init: { data: ArrayBuffer; type: string }): {
		readonly tracks: {
			readonly ready: Promise<void>;
			readonly selectedTrack: { readonly frameCount: number } | null;
		};
		readonly completed: Promise<void>;
		decode(options: { frameIndex: number }): Promise<{
			image: {
				readonly displayWidth: number;
				readonly displayHeight: number;
				/** Microseconds. */
				readonly duration: number | null;
				close(): void;
			};
		}>;
		close(): void;
	};
}

/** How long a still is shown, joined with animations. */
export const STILL_SECONDS = 1;
/**
 * Frames shown for this long or less, or untimed, are shown for 100 ms: so
 * browsers show animated images (GIFs of 0 or 1 cs, mostly), as Firefox began.
 */
const QUICKEST_SHOWN_US = 10_000;
const QUICK_SHOWN_SECONDS = 0.1;

/** The browser's ImageDecoder, where it has one. */
export const browserDecoder = (): FrameDecoder | undefined =>
	typeof ImageDecoder === 'function' ? (ImageDecoder as unknown as FrameDecoder) : undefined;

/** Whether this browser can read animated images' frames at all (some types it may not). */
export const canReadFrames = (): boolean => browserDecoder() !== undefined;

/** A format's name before its file is read: a PNG may or may not play. */
const named = (format: keyof typeof FORMATS) => (format === 'apng' ? 'PNG' : FORMATS[format].label);

/**
 * Reads `file`'s frames with `Decoder`: its size and how long each frame is
 * shown, each frame decoded once to learn it. Its type is what its first bytes
 * say, never what it claims. Fails, with the reason, for anything but the five
 * formats the app makes, or a type or file the browser's decoder can't read.
 */
export async function readFrames(
	file: Blob,
	Decoder: FrameDecoder | undefined = browserDecoder()
): Promise<ImageFrames> {
	const start = new Uint8Array(await file.slice(0, SIGNATURE_BYTES).arrayBuffer());
	const format = imageFormat(start);
	if (!format) throw new Error("it isn't a GIF, PNG, WebP, AVIF or JPEG XL image");
	if (!Decoder) throw new Error("this browser can't read the frames of animated images");
	const type = FORMATS[format].mime;
	if (!(await Decoder.isTypeSupported(type)))
		throw new Error(`this browser can't read the frames of ${named(format)} images`);
	const decoder = new Decoder({ data: await file.arrayBuffer(), type });
	try {
		await decoder.tracks.ready;
		await decoder.completed;
		const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
		if (!count) throw new Error('it has no frames');
		let [width, height] = [0, 0];
		const durations: number[] = [];
		for (let i = 0; i < count; i++) {
			const { image } = await decoder.decode({ frameIndex: i });
			if (i === 0) [width, height] = [image.displayWidth, image.displayHeight];
			const us = image.duration;
			image.close();
			durations.push(
				count === 1
					? STILL_SECONDS
					: us === null || us <= QUICKEST_SHOWN_US
						? QUICK_SHOWN_SECONDS
						: us / 1e6
			);
		}
		return {
			width,
			height,
			durations,
			async frame(index) {
				const { image } = await decoder.decode({ frameIndex: index });
				return { image: image as unknown as CanvasImageSource, close: () => image.close() };
			},
			close: () => decoder.close()
		};
	} catch (e) {
		decoder.close();
		throw e;
	}
}
