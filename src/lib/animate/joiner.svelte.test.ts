// @vitest-environment node
// Node's Blob, which reads back its bytes; nothing here touches the DOM.
import { describe, expect, it } from 'vitest';
import { inThreadEncoder } from '../../../tests/helpers/encoders';
import { fakeCanvas, fakeFrames } from '../../../tests/helpers/frames';
import { decodeGif } from '../../../tests/helpers/gif';
import { MAX_FRAMES } from './clip';
import type { AnimationPart } from './gallery.svelte';
import { AnimationJoiner, type JoinPart } from './joiner.svelte';

let made = 0;

/** A part: an image `id` of `count` frames at `fps`, showing a stretch of a video, or a file. */
function part(id: number, width: number, height: number, count: number, fps: number): JoinPart {
	const shows: AnimationPart[] =
		id % 2
			? [{ kind: 'video', source: { title: `video ${id}` }, range: { start: id, end: id + 1 } }]
			: [{ kind: 'image', name: `image ${id}.gif` }];
	return {
		id: `part-${++made}`,
		name: `part ${id}`,
		blob: new Blob([`image ${id}`]),
		frames: fakeFrames(id, width, height, Array(count).fill(1 / fps)),
		shows
	};
}

function setup() {
	const encoders: ReturnType<typeof inThreadEncoder>[] = [];
	const joiner = new AnimationJoiner(() => {
		const encoder = inThreadEncoder();
		encoders.push(encoder);
		return encoder;
	});
	return { joiner, encoders };
}

describe('AnimationJoiner', () => {
	it('starts with nothing to join', async () => {
		const { joiner, encoders } = setup();
		expect(joiner).toMatchObject({
			parts: [],
			frameCount: 0,
			size: { width: 0, height: 0 },
			fps: 12,
			ready: false
		});
		expect(await joiner.render(fakeCanvas())).toBeNull();
		expect(encoders).toHaveLength(0);
	});

	it("takes the first part's size, and a rate that shows every frame of every part", () => {
		const { joiner } = setup();
		joiner.add(part(1, 320, 180, 3, 12));
		expect(joiner).toMatchObject({ width: 320, size: { width: 320, height: 180 }, fps: 12 });
		expect(joiner.ready).toBe(false);
		joiner.add(part(2, 160, 90, 2, 10));
		expect(joiner).toMatchObject({ size: { width: 320, height: 180 }, fps: 12, ready: true });
		expect(joiner.duration).toBeCloseTo(0.45, 10);
		expect(joiner.frameCount).toBe(5);
		// The second part's 10 fps steps unevenly at 12.
		expect(joiner.uneven).toEqual([2]);

		// 10 and 15 fps both step evenly at 30.
		const even = setup().joiner;
		even.add(part(1, 320, 180, 3, 10));
		even.add(part(2, 320, 180, 3, 15));
		expect(even.fps).toBe(30);
		expect(even.uneven).toEqual([]);
	});

	it('joins the parts in turn, each frame taken from the middle of its time', async () => {
		const { joiner, encoders } = setup();
		const first = part(1, 320, 180, 3, 12);
		const second = part(2, 320, 180, 2, 12);
		joiner.add(first);
		joiner.add(second);
		const joined = await joiner.render(fakeCanvas());
		expect(encoders[0].calls).toEqual([
			'begin gif 320x180 12 fps q75 from 5',
			...Array(5).fill('frame'),
			'finish',
			'close'
		]);
		expect(joined).toMatchObject({
			format: 'gif',
			width: 320,
			height: 180,
			frames: 5,
			fps: 12,
			shows: [...first.shows, ...second.shows]
		});
		expect(joined!.duration).toBeCloseTo(5 / 12, 10);
		expect(joiner.result).toBe(joined);
		const gif = decodeGif(new Uint8Array(await joined!.blob.arrayBuffer()));
		expect(gif.frames.map((f) => f.canvas[0])).toEqual([10, 11, 12, 20, 21]);
	});

	it("takes a GIF's palette from every part, a short one whole", async () => {
		const { joiner, encoders } = setup();
		joiner.add(part(1, 16, 9, 30, 10));
		joiner.add(part(2, 16, 9, 2, 10));
		joiner.fps = 10;
		const canvas = fakeCanvas();
		await joiner.render(canvas);
		expect(encoders[0].calls[0]).toBe('begin gif 16x9 10 fps q75 from 16');
		// Taken first, for the palette: 14 of the first part's 30 frames, and both of the
		// second's (spread over all 32, its first was left out).
		const samples = canvas.draws.slice(0, 16).map(([drawn]) => drawn as string);
		expect(samples.filter((d) => d.startsWith('2:'))).toEqual(['2:0', '2:1']);
		expect(samples.filter((d) => d.startsWith('1:'))).toHaveLength(14);
	});

	it("holds a slower part's frames for as long as each is shown, drawing each once", async () => {
		const { joiner } = setup();
		const slow = part(1, 16, 9, 2, 10);
		const still = part(2, 16, 9, 1, 10);
		joiner.add(slow);
		joiner.add(still);
		joiner.fps = 20;
		const joined = await joiner.render(fakeCanvas());
		expect(joined).toMatchObject({ frames: 6, duration: 0.3, fps: 20 });
		// Frames that change nothing fold into the one before: three frames of 10 cs.
		const gif = decodeGif(new Uint8Array(await joined!.blob.arrayBuffer()));
		expect(gif.frames.map((f) => [f.canvas[0], f.delay])).toEqual([
			[10, 10],
			[11, 10],
			[20, 10]
		]);
		expect((slow.frames as ReturnType<typeof fakeFrames>).decoded).toEqual([0, 1]);
	});

	it('fits a part of another shape into the size, and says which', () => {
		const { joiner } = setup();
		joiner.add(part(1, 320, 180, 3, 12));
		joiner.add(part(2, 160, 90, 3, 12));
		expect(joiner.fitted).toEqual([]);
		joiner.add(part(3, 320, 240, 3, 12));
		expect(joiner.fitted).toEqual([3]);
	});

	it('moves and removes parts, letting go of the frames of one removed', () => {
		const { joiner } = setup();
		const [a, b, c] = [part(1, 320, 180, 3, 12), part(2, 160, 90, 3, 12), part(3, 64, 64, 3, 12)];
		for (const p of [a, b, c]) joiner.add(p);
		joiner.move(c.id, -1);
		expect(joiner.parts).toEqual([a, c, b]);
		joiner.move(a.id, -1);
		joiner.move(b.id, 1);
		expect(joiner.parts).toEqual([a, c, b]);
		joiner.move(a.id, 1);
		expect(joiner.parts).toEqual([c, a, b]);
		// The first part sets the size.
		expect(joiner.size).toEqual({ width: 64, height: 64 });
		joiner.remove(c.id);
		expect(joiner.parts).toEqual([a, b]);
		expect(c.frames.close).toHaveBeenCalled();
		expect(joiner.size).toEqual({ width: 320, height: 180 });
	});

	it('follows the parts with its rate and width until either is chosen', () => {
		const { joiner } = setup();
		joiner.add(part(1, 320, 180, 3, 12));
		joiner.add(part(2, 320, 180, 3, 10));
		expect(joiner.fps).toBe(12);
		joiner.fps = 30;
		joiner.add(part(3, 320, 180, 3, 15));
		expect(joiner.fps).toBe(30);

		joiner.width = 160;
		expect(joiner.size).toEqual({ width: 160, height: 90 });
		joiner.add(part(4, 640, 480, 3, 12));
		expect(joiner.width).toBe(160);
	});

	it("offers the usual widths and the first part's own, no wider than the widest", () => {
		const { joiner } = setup();
		joiner.add(part(1, 300, 200, 3, 12));
		expect(joiner.widths).toEqual([160, 240, 300, 320, 480, 640, 800]);
		expect(joiner.width).toBe(300);
		const wide = setup().joiner;
		wide.add(part(1, 1920, 1080, 3, 12));
		expect(wide.widths).toEqual([160, 240, 320, 480, 640, 800]);
		expect(wide.width).toBe(800);
		expect(wide.size).toEqual({ width: 800, height: 450 });
	});

	it('refuses a lone part, and too many frames', async () => {
		const { joiner, encoders } = setup();
		joiner.add(part(1, 32, 18, 3, 12));
		expect(await joiner.render(fakeCanvas())).toBeNull();
		joiner.add(part(2, 32, 18, MAX_FRAMES, 12));
		expect(joiner.tooLong).toBe(true);
		expect(joiner.ready).toBe(false);
		expect(await joiner.render(fakeCanvas())).toBeNull();
		expect(encoders).toHaveLength(0);
	});

	it('says why when it fails, and lets every part go when closed', async () => {
		const { joiner } = setup();
		const [a, b] = [part(1, 32, 18, 3, 12), part(2, 32, 18, 3, 12)];
		joiner.add(a);
		joiner.add(b);
		b.frames.frame = async () => {
			throw new Error('The image could not be decoded');
		};
		expect(await joiner.render(fakeCanvas())).toBeNull();
		expect(joiner.error).toBe('The image could not be decoded');
		joiner.close();
		expect(a.frames.close).toHaveBeenCalled();
		expect(b.frames.close).toHaveBeenCalled();
		expect(joiner.parts).toEqual([]);
	});
});
