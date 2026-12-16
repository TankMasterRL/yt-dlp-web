// @vitest-environment node
// Node's Blob, which reads back its bytes; nothing here touches the DOM.
import { describe, expect, it } from 'vitest';
import { decodeGif } from '../../../tests/helpers/gif';
import { decodeJxl } from '../../../tests/helpers/jxl';
import { MAX_FRAMES, type Rect, type Size } from './clip';
import { inThreadEncoder } from '../../../tests/helpers/encoders';
import { AnimationEditor } from './editor.svelte';
import type { FrameSource } from './frames';

/** Frames whose red says when they were taken (tenths of a second) and green where. */
function fakeSource(options: { fail?: Error; hold?: Promise<void> } = {}) {
	const requests: { time: number; crop: Rect; size: Size }[] = [];
	const source: FrameSource & { requests: typeof requests } = {
		requests,
		async frameAt(time, crop, size, signal) {
			requests.push({ time, crop: { ...crop }, size: { ...size } });
			if (options.hold) await options.hold;
			signal?.throwIfAborted();
			if (options.fail) throw options.fail;
			const out = new Uint8ClampedArray(size.width * size.height * 4);
			for (let i = 0; i < out.length; i += 4) out.set([Math.round(time * 10), crop.x, 0, 255], i);
			return out;
		}
	};
	return source;
}

const media = { width: 640, height: 360, duration: 12 };

function setup() {
	const encoders: ReturnType<typeof inThreadEncoder>[] = [];
	const editor = new AnimationEditor(() => {
		const encoder = inThreadEncoder();
		encoders.push(encoder);
		return encoder;
	});
	editor.setMedia(media);
	return { editor, encoders };
}

describe('AnimationEditor', () => {
	it('starts with the first seconds of the whole picture, at a sensible size', () => {
		const { editor } = setup();
		expect(editor.range).toEqual({ start: 0, end: 5 });
		expect(editor.crop).toEqual({ x: 0, y: 0, width: 640, height: 360 });
		expect(editor.size).toEqual({ width: 480, height: 270 });
		expect(editor.frameCount).toBe(5 * editor.fps);
		expect(editor.tooLong).toBe(false);
	});

	it('makes a GIF of the chosen range and crop, at the chosen rate and width', async () => {
		const { editor, encoders } = setup();
		editor.range = { start: 0.5, end: 1.5 };
		editor.crop = { x: 100, y: 40, width: 320, height: 160 };
		editor.fps = 10;
		editor.width = 160;
		const source = fakeSource();
		const done = editor.render(source);
		expect(editor.rendering).toBe(true);
		await done;

		// Each frame was taken once, in order, cropped and scaled.
		expect(source.requests.map((r) => r.time).sort()).toEqual([
			0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4
		]);
		expect(new Set(source.requests.map((r) => JSON.stringify([r.crop, r.size])))).toEqual(
			new Set([JSON.stringify([editor.crop, { width: 160, height: 80 }])])
		);
		expect(encoders[0].calls).toEqual([
			'begin gif 160x80 10 fps q75 from 10',
			...Array(10).fill('frame'),
			'finish',
			'close'
		]);

		const result = editor.result!;
		expect(result).toMatchObject({
			width: 160,
			height: 80,
			frames: 10,
			duration: 1,
			format: 'gif'
		});
		expect(result.blob.type).toBe('image/gif');
		const gif = decodeGif(new Uint8Array(await result.blob.arrayBuffer()));
		expect(gif.frames.map((f) => f.delay)).toEqual(Array(10).fill(10));
		expect(gif.frames.map((f) => [f.canvas[0], f.canvas[1]])).toEqual(
			[5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((tenths) => [tenths, 100])
		);
		expect(editor.rendering).toBe(false);
		expect(editor.progress).toBeNull();
	});

	it('builds the palette from frames spread over the range, and does not take them twice', async () => {
		const { editor, encoders } = setup();
		editor.range = { start: 0, end: 10 };
		editor.fps = 10;
		const source = fakeSource();
		await editor.render(source);
		expect(encoders[0].calls[0]).toBe('begin gif 480x270 10 fps q75 from 16');
		expect(source.requests).toHaveLength(100);
		expect(new Set(source.requests.map((r) => r.time)).size).toBe(100);
	});

	it('takes frames in order, with no palette, for formats of more colors', async () => {
		const { editor, encoders } = setup();
		editor.format = 'apng';
		editor.quality = 90;
		editor.range = { start: 0, end: 3 };
		editor.fps = 10;
		const source = fakeSource();
		await editor.render(source);
		expect(encoders[0].calls[0]).toBe('begin apng 480x270 10 fps q90 from 0');
		expect(source.requests.map((r) => r.time)).toEqual(
			Array.from({ length: 30 }, (_, i) => i / 10)
		);
		expect(editor.result).toMatchObject({ format: 'apng', frames: 30, duration: 3 });
		expect(editor.result!.blob.type).toBe('image/png');
	});

	it('makes a lossless JPEG XL of the range, frame for frame', async () => {
		const { editor } = setup();
		editor.format = 'jxl';
		editor.range = { start: 0.5, end: 1 };
		editor.fps = 10;
		editor.width = 64;
		await editor.render(fakeSource());
		const jxl = decodeJxl(new Uint8Array(await editor.result!.blob.arrayBuffer()));
		expect(jxl).toMatchObject({ width: 64, height: 36, animated: true });
		expect(jxl.frames.map((f) => [f.pixels[0], f.pixels[1], f.pixels[2]])).toEqual(
			[5, 6, 7, 8, 9].map((tenths) => [tenths, 0, 0])
		);
	});

	it('reports progress frame by frame', async () => {
		const { editor } = setup();
		editor.range = { start: 0, end: 0.5 };
		editor.fps = 10;
		let release!: () => void;
		const hold = new Promise<void>((resolve) => (release = resolve));
		const rendering = editor.render(fakeSource({ hold }));
		expect(editor.progress).toEqual({ done: 0, total: 5 });
		release();
		await rendering;
		expect(editor.progress).toBeNull();
		expect(editor.result?.frames).toBe(5);
	});

	it('resolves with the animation it made, whatever is made after it', async () => {
		const { editor } = setup();
		editor.range = { start: 0, end: 0.5 };
		editor.fps = 10;
		const made = await editor.render(fakeSource());
		expect(made).toMatchObject({
			format: 'gif',
			frames: 5,
			fps: 10,
			segments: [{ start: 0, end: 0.5 }]
		});
		expect(made!.blob).toBe(editor.result!.blob);

		editor.format = 'apng';
		const next = await editor.render(fakeSource());
		expect(next).toMatchObject({ format: 'apng', frames: 5 });
		// The first is as it was made: another render replaces the editor's result, not it.
		expect(made).toMatchObject({ format: 'gif', frames: 5 });
		expect(made!.blob.type).toBe('image/gif');
	});

	it('can be cancelled: no result, no error, the encoder stopped', async () => {
		const { editor, encoders } = setup();
		let release!: () => void;
		const hold = new Promise<void>((resolve) => (release = resolve));
		const rendering = editor.render(fakeSource({ hold }));
		editor.cancel();
		release();
		expect(await rendering).toBeNull();
		expect(editor).toMatchObject({ result: null, error: null, rendering: false });
		expect(encoders[0].close).toHaveBeenCalled();
	});

	it('says why when it fails', async () => {
		const { editor } = setup();
		const made = await editor.render(
			fakeSource({ fail: new Error("This browser can't play this video's format") })
		);
		expect(made).toBeNull();
		expect(editor.error).toBe("This browser can't play this video's format");
		expect(editor.result).toBeNull();
	});

	it('refuses ranges of too many frames', async () => {
		const { editor, encoders } = setup();
		editor.setMedia({ ...media, duration: 600 });
		editor.range = { start: 0, end: 100 };
		editor.fps = 30;
		expect(editor.frameCount).toBeGreaterThan(MAX_FRAMES);
		expect(editor.tooLong).toBe(true);
		expect(await editor.render(fakeSource())).toBeNull();
		expect(encoders).toHaveLength(0);
	});

	it("starts at an even step of the video's rate, when it is known", () => {
		const { editor } = setup();
		editor.setMedia(media, 30);
		expect(editor.sourceFps).toBe(30);
		expect(editor.fps).toBe(15);
		expect(editor.even).toBe(true);
		editor.fps = 12;
		expect(editor.even).toBe(false);
		editor.setMedia(media);
		expect(editor).toMatchObject({ sourceFps: null, fps: 12, even: true });
	});

	it("takes up the video's rate learned after it opened, unless one was chosen meanwhile", () => {
		// The editor opens on the video's metadata alone; its rate is learned later, alongside.
		const { editor } = setup();
		expect(editor).toMatchObject({ sourceFps: null, fps: 12 });
		editor.learnSourceFps(30);
		expect(editor).toMatchObject({ sourceFps: 30, fps: 15, even: true });

		editor.setMedia(media);
		editor.fps = 12;
		editor.learnSourceFps(30);
		expect(editor).toMatchObject({ sourceFps: 30, fps: 12, even: false });

		// The same rate chosen again is still chosen.
		editor.setMedia(media);
		editor.fps = 12;
		editor.learnSourceFps(25);
		expect(editor.fps).toBe(12);

		// A rate that could not be learned changes nothing.
		editor.setMedia(media);
		editor.learnSourceFps(null);
		expect(editor).toMatchObject({ sourceFps: null, fps: 12, even: true });
	});

	it('leaves the rate a render took as it is when the video’s rate comes in', async () => {
		const { editor } = setup();
		editor.range = { start: 0, end: 0.5 };
		let release = () => {};
		const hold = new Promise<void>((resolve) => (release = resolve));
		const rendering = editor.render(fakeSource({ hold }));
		editor.learnSourceFps(30);
		expect(editor).toMatchObject({ sourceFps: 30, fps: 12 });
		release();
		await rendering;
		expect(editor.result?.frames).toBe(6);
		editor.learnSourceFps(30);
		expect(editor.fps).toBe(12);
	});

	it("learns where the video's pictures are before taking any", async () => {
		const { editor } = setup();
		editor.range = { start: 0.5, end: 1 };
		const calls: string[] = [];
		const source = fakeSource();
		await editor.render({
			async prepare(range) {
				calls.push(`prepare ${range.start}-${range.end}`);
			},
			async frameAt(...args) {
				calls.push('frame');
				return source.frameAt(...args);
			}
		});
		expect(calls[0]).toBe('prepare 0.5-1');
		expect(calls.slice(1)).toEqual(Array(editor.frameCount).fill('frame'));
	});

	it('starts afresh for another video', () => {
		const { editor } = setup();
		editor.range = { start: 3, end: 4 };
		editor.addSegment();
		editor.crop = { x: 1, y: 1, width: 20, height: 20 };
		editor.setMedia({ width: 320, height: 240, duration: 3 });
		expect(editor.segments).toEqual([{ start: 0, end: 3 }]);
		expect(editor.selected).toBe(0);
		expect(editor.range).toEqual({ start: 0, end: 3 });
		expect(editor.crop).toEqual({ x: 0, y: 0, width: 320, height: 240 });
	});
});

describe('AnimationEditor segments', () => {
	it('starts with one, the range being edited', () => {
		const { editor } = setup();
		expect(editor.segments).toEqual([{ start: 0, end: 5 }]);
		expect(editor.selected).toBe(0);
		editor.range = { start: 1, end: 2 };
		expect(editor.segments).toEqual([{ start: 1, end: 2 }]);
	});

	it('adds one after the one being edited, as long, from where it ends, and edits it', () => {
		const { editor } = setup();
		editor.range = { start: 1, end: 2.5 };
		editor.addSegment();
		expect(editor.segments).toEqual([
			{ start: 1, end: 2.5 },
			{ start: 2.5, end: 4 }
		]);
		expect(editor.selected).toBe(1);
		editor.range = { start: 6, end: 7 };
		expect(editor.segments).toEqual([
			{ start: 1, end: 2.5 },
			{ start: 6, end: 7 }
		]);

		// Between the two, when the first is chosen again.
		editor.select(0);
		expect(editor.range).toEqual({ start: 1, end: 2.5 });
		editor.addSegment();
		expect(editor.segments).toEqual([
			{ start: 1, end: 2.5 },
			{ start: 2.5, end: 4 },
			{ start: 6, end: 7 }
		]);
		expect(editor.selected).toBe(1);
	});

	it('keeps a new one inside the video: at its end, as long as the one before', () => {
		const { editor } = setup();
		editor.range = { start: 10, end: 12 };
		editor.addSegment();
		expect(editor.segments[1]).toEqual({ start: 10, end: 12 });
	});

	it('removes one, never the last one left, and edits the one in its place', () => {
		const { editor } = setup();
		editor.range = { start: 0, end: 1 };
		editor.addSegment();
		editor.addSegment();
		expect(editor.segments).toHaveLength(3);
		editor.select(1);
		editor.removeSegment(1);
		expect(editor.segments).toEqual([
			{ start: 0, end: 1 },
			{ start: 2, end: 3 }
		]);
		expect(editor.range).toEqual({ start: 2, end: 3 });
		// The last one going: the one before is edited.
		editor.removeSegment(1);
		expect(editor.segments).toEqual([{ start: 0, end: 1 }]);
		expect(editor.selected).toBe(0);
		editor.removeSegment(0);
		expect(editor.segments).toEqual([{ start: 0, end: 1 }]);
	});

	it('removing one before the one being edited keeps editing it', () => {
		const { editor } = setup();
		editor.range = { start: 0, end: 1 };
		editor.addSegment();
		editor.addSegment();
		editor.removeSegment(0);
		expect(editor.selected).toBe(1);
		expect(editor.range).toEqual({ start: 2, end: 3 });
	});

	it('moves one earlier or later, the one being edited still edited', () => {
		const { editor } = setup();
		editor.range = { start: 0, end: 1 };
		editor.addSegment();
		editor.addSegment();
		editor.moveSegment(2, -1);
		expect(editor.segments).toEqual([
			{ start: 0, end: 1 },
			{ start: 2, end: 3 },
			{ start: 1, end: 2 }
		]);
		expect(editor.range).toEqual({ start: 2, end: 3 });
		editor.moveSegment(0, 1);
		expect(editor.segments.map((s) => s.start)).toEqual([2, 0, 1]);
		expect(editor.range).toEqual({ start: 2, end: 3 });
		// Nowhere to go: nothing moves.
		editor.moveSegment(0, -1);
		editor.moveSegment(2, 1);
		expect(editor.segments.map((s) => s.start)).toEqual([2, 0, 1]);
	});

	it('counts the frames of every one, and refuses too many in all', () => {
		const { editor } = setup();
		editor.fps = 10;
		editor.range = { start: 0, end: 1 };
		editor.addSegment();
		editor.range = { start: 5, end: 5.5 };
		expect(editor.frameCount).toBe(15);
		editor.setMedia({ ...media, duration: 600 });
		editor.fps = 30;
		editor.range = { start: 0, end: 15 };
		editor.addSegment();
		expect(editor.frameCount).toBe(900);
		expect(editor.tooLong).toBe(true);
	});

	it('makes one animation of every segment in turn, from the stretch that spans them', async () => {
		const { editor, encoders } = setup();
		editor.fps = 10;
		editor.width = 160;
		editor.range = { start: 3, end: 3.3 };
		editor.addSegment();
		editor.range = { start: 0.5, end: 0.7 };
		const calls: string[] = [];
		const source = fakeSource();
		const made = await editor.render({
			async prepare(range) {
				calls.push(`prepare ${range.start}-${range.end}`);
			},
			frameAt: source.frameAt
		});
		expect(calls).toEqual(['prepare 0.5-3.3']);
		expect(source.requests.map((r) => r.time).sort((a, b) => a - b)).toEqual([
			0.5, 0.6, 3, 3.1, 3.2
		]);
		expect(encoders[0].calls[0]).toBe('begin gif 160x90 10 fps q75 from 5');
		expect(made).toMatchObject({
			frames: 5,
			duration: 0.5,
			fps: 10,
			segments: [
				{ start: 3, end: 3.3 },
				{ start: 0.5, end: 0.7 }
			]
		});
		const gif = decodeGif(new Uint8Array(await made!.blob.arrayBuffer()));
		expect(gif.frames.map((f) => f.canvas[0])).toEqual([30, 31, 32, 5, 6]);

		// What was made stays as it was, whatever is edited next.
		editor.range = { start: 1, end: 2 };
		expect(made!.segments[1]).toEqual({ start: 0.5, end: 0.7 });
	});

	it("takes a GIF's palette from every segment, a short one whole", async () => {
		const { editor, encoders } = setup();
		editor.fps = 10;
		editor.width = 160;
		editor.range = { start: 0, end: 3 };
		editor.addSegment();
		editor.range = { start: 5, end: 5.2 };
		const source = fakeSource();
		await editor.render(source);
		expect(encoders[0].calls[0]).toBe('begin gif 160x90 10 fps q75 from 16');
		// Taken first, for the palette: 14 of the first segment's 30 frames, and both of the
		// second's (spread over all 32, its first was left out).
		const samples = source.requests.slice(0, 16).map((r) => r.time);
		expect(samples.filter((t) => t >= 5)).toEqual([5, 5.1]);
		expect(samples.filter((t) => t < 5)).toHaveLength(14);
		// And none taken twice.
		expect(source.requests).toHaveLength(32);
	});
});
