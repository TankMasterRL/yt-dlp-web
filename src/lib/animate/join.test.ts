// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { fakeCanvas, fakeFrames } from '../../../tests/helpers/frames';
import { evenAt, fitInto, joinFps, joinedFrames, locateFrame, partFps } from './join';

describe('fitInto', () => {
	it('fits a picture whole into a box, centred, to the pixel', () => {
		expect(fitInto({ width: 480, height: 270 }, { width: 480, height: 270 })).toEqual({
			x: 0,
			y: 0,
			width: 480,
			height: 270
		});
		expect(fitInto({ width: 160, height: 90 }, { width: 480, height: 270 })).toEqual({
			x: 0,
			y: 0,
			width: 480,
			height: 270
		});
		// Narrower: bars at the sides. Wider: above and below.
		expect(fitInto({ width: 320, height: 240 }, { width: 480, height: 270 })).toEqual({
			x: 60,
			y: 0,
			width: 360,
			height: 270
		});
		expect(fitInto({ width: 400, height: 100 }, { width: 480, height: 270 })).toEqual({
			x: 0,
			y: 75,
			width: 480,
			height: 120
		});
	});
});

describe('partFps', () => {
	it('is its frames over its length: 12 for a GIF at 12 fps, whatever its rounding', () => {
		expect(partFps([0.08, 0.09, 0.08, 0.08, 0.09, 0.08])).toBeCloseTo(12, 10);
		expect(partFps([0.1, 0.1])).toBeCloseTo(10, 10);
		expect(partFps([1])).toBe(1);
	});
});

describe('evenAt', () => {
	it('is whether every frame of a part is shown as many of the rate’s frames, or steps as many', () => {
		expect(evenAt(12, 12)).toBe(true);
		expect(evenAt(30, 10)).toBe(true);
		expect(evenAt(15, 30)).toBe(true);
		expect(evenAt(12, 10)).toBe(false);
		expect(evenAt(30, 12)).toBe(false);
		// To within 1 %: 29.97 fps is 30.
		expect(evenAt(15, 29.97)).toBe(true);
	});
});

describe('joinFps', () => {
	it('shows every frame of every part, evenly, where a rate can', () => {
		expect(joinFps([12, 12])).toBe(12);
		expect(joinFps([10, 15])).toBe(30);
		expect(joinFps([5, 10])).toBe(10);
		expect(joinFps([60])).toBe(30);
	});

	it('else, every frame: the slowest rate as fast as the fastest part', () => {
		expect(joinFps([12, 10])).toBe(12);
		expect(joinFps([24])).toBe(25);
		expect(joinFps([1])).toBe(5);
	});

	it('else the fastest there is, or the default with nothing yet', () => {
		expect(joinFps([45])).toBe(30);
		expect(joinFps([])).toBe(12);
	});
});

describe('locateFrame', () => {
	const parts = [{ durations: [0.1, 0.1] }, { durations: [0.5] }, { durations: [0.05, 0.05] }];

	it('finds the part and its frame shown at a time of the joined timeline', () => {
		expect(locateFrame(parts, 0)).toEqual({ part: 0, frame: 0 });
		expect(locateFrame(parts, 0.15)).toEqual({ part: 0, frame: 1 });
		expect(locateFrame(parts, 0.25)).toEqual({ part: 1, frame: 0 });
		expect(locateFrame(parts, 0.72)).toEqual({ part: 2, frame: 0 });
		expect(locateFrame(parts, 0.78)).toEqual({ part: 2, frame: 1 });
	});

	it('holds the last frame past the end', () => {
		expect(locateFrame(parts, 5)).toEqual({ part: 2, frame: 1 });
	});
});

describe('joinedFrames', () => {
	it('draws the frame at each time fitted into the size, on black', async () => {
		const wide = fakeFrames(1, 320, 180, [0.1, 0.1]);
		const narrow = fakeFrames(2, 320, 240, [0.2]);
		const canvas = fakeCanvas();
		const frames = joinedFrames([wide, narrow], canvas);
		const size = { width: 480, height: 270 };

		const first = await frames.frameAt(0.05, size);
		expect([...first.subarray(0, 4)]).toEqual([10, 0, 1, 255]);
		expect(first).toHaveLength(480 * 270 * 4);
		const second = await frames.frameAt(0.15, size);
		expect([...second.subarray(-4)]).toEqual([11, 0, 1, 255]);
		const third = await frames.frameAt(0.25, size);
		expect([...third.subarray(0, 4)]).toEqual([20, 60, 1, 255]);
		expect(canvas).toMatchObject({ width: 480, height: 270 });
		expect(canvas.draws).toEqual([
			['1:0', 0, 0, 320, 180, 0, 0, 480, 270],
			['1:1', 0, 0, 320, 180, 0, 0, 480, 270],
			['2:0', 0, 0, 320, 240, 60, 0, 360, 270]
		]);
	});

	it('draws a frame held for several of the rate’s frames once, and hands each its own pixels', async () => {
		const slow = fakeFrames(1, 16, 9, [0.5]);
		const canvas = fakeCanvas();
		const frames = joinedFrames([slow], canvas);
		const size = { width: 16, height: 9 };
		const a = await frames.frameAt(0.05, size);
		const b = await frames.frameAt(0.15, size);
		expect(b).toEqual(a);
		expect(b).not.toBe(a);
		// Handed over to the encoder: what the next one is copied from is not.
		structuredClone(a.buffer, { transfer: [a.buffer] });
		expect(await frames.frameAt(0.25, size)).toEqual(b);
		expect(slow.decoded).toEqual([0]);
		expect(canvas.draws).toHaveLength(1);
	});

	it('draws again at another size', async () => {
		const image = fakeFrames(1, 16, 9, [0.5]);
		const canvas = fakeCanvas();
		const frames = joinedFrames([image], canvas);
		await frames.frameAt(0.05, { width: 16, height: 9 });
		await frames.frameAt(0.05, { width: 32, height: 18 });
		expect(canvas.draws).toHaveLength(2);
		expect(canvas).toMatchObject({ width: 32, height: 18 });
	});
});
