// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { GifEncoder } from './gif';
import { buildPalette } from './quantize';
import { STILL_SECONDS, readFrames, type FrameDecoder } from './decode';

/** A real GIF's bytes: what the reader sniffs before asking the decoder. */
function gifBytes(): Uint8Array {
	const gif = new GifEncoder({ width: 2, height: 2, palette: buildPalette([]) });
	gif.addFrame(new Uint8ClampedArray(16).fill(255), 10);
	return new Uint8Array(gif.finish().flatMap((part) => [...part]));
}

interface FakeFrame {
	displayWidth: number;
	displayHeight: number;
	/** Microseconds, or null. */
	duration: number | null;
}

/** An ImageDecoder over the frames given, recording what it was asked. */
function fakeDecoder(frames: FakeFrame[], supported = ['image/gif']) {
	const made: { type: string; bytes: number; closed: boolean; decoded: number[] }[] = [];
	const closes = vi.fn();
	class Decoder {
		static isTypeSupported = vi.fn(async (type: string) => supported.includes(type));
		#record: (typeof made)[number];
		tracks = {
			ready: Promise.resolve(),
			selectedTrack: { frameCount: frames.length }
		};
		completed = Promise.resolve();
		constructor({ data, type }: { data: ArrayBuffer; type: string }) {
			this.#record = { type, bytes: data.byteLength, closed: false, decoded: [] };
			made.push(this.#record);
		}
		async decode({ frameIndex }: { frameIndex: number }) {
			this.#record.decoded.push(frameIndex);
			return { image: { ...frames[frameIndex], index: frameIndex, close: closes }, complete: true };
		}
		close() {
			this.#record.closed = true;
		}
	}
	return { Decoder: Decoder as unknown as FrameDecoder, made, closes };
}

const gif = () => new Blob([gifBytes() as BlobPart], { type: '' });

describe('readFrames', () => {
	it('reads the size and how long each frame is shown, by the type the bytes say', async () => {
		const { Decoder, made, closes } = fakeDecoder([
			{ displayWidth: 320, displayHeight: 180, duration: 80_000 },
			{ displayWidth: 320, displayHeight: 180, duration: 90_000 },
			{ displayWidth: 320, displayHeight: 180, duration: 80_000 }
		]);
		const frames = await readFrames(gif(), Decoder);
		expect(frames).toMatchObject({ width: 320, height: 180, durations: [0.08, 0.09, 0.08] });
		// Typed by its bytes, whatever the file says; every frame decoded once, and let go.
		expect(made).toMatchObject([{ type: 'image/gif', closed: false, decoded: [0, 1, 2] }]);
		expect(closes).toHaveBeenCalledTimes(3);

		const second = await frames.frame(1);
		expect(second.image).toMatchObject({ index: 1 });
		second.close();
		frames.close();
		expect(made[0].closed).toBe(true);
	});

	it('shows frames as browsers do: under 11 ms (or untimed) for 100 ms, a still for a second', async () => {
		const quick = fakeDecoder([
			{ displayWidth: 4, displayHeight: 4, duration: 0 },
			{ displayWidth: 4, displayHeight: 4, duration: 10_000 },
			{ displayWidth: 4, displayHeight: 4, duration: null },
			{ displayWidth: 4, displayHeight: 4, duration: 20_000 }
		]);
		expect((await readFrames(gif(), quick.Decoder)).durations).toEqual([0.1, 0.1, 0.1, 0.02]);
		const still = fakeDecoder([{ displayWidth: 4, displayHeight: 4, duration: null }]);
		expect((await readFrames(gif(), still.Decoder)).durations).toEqual([STILL_SECONDS]);
	});

	it('says why it cannot: no decoder, none for the type, or not an image at all', async () => {
		await expect(readFrames(gif(), undefined)).rejects.toThrow(
			"this browser can't read the frames of animated images"
		);
		const { Decoder } = fakeDecoder([], []);
		await expect(readFrames(gif(), Decoder)).rejects.toThrow(
			"this browser can't read the frames of GIF images"
		);
		await expect(readFrames(new Blob(['not an image']), Decoder)).rejects.toThrow(
			"it isn't a GIF, PNG, WebP, AVIF or JPEG XL image"
		);
	});

	it('lets the decoder go when the frames cannot be read', async () => {
		const { Decoder, made } = fakeDecoder([]);
		await expect(readFrames(gif(), Decoder)).rejects.toThrow('it has no frames');
		expect(made[0].closed).toBe(true);
	});
});
