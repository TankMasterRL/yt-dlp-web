// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
	MAX_FRAMES,
	MIN_CROP,
	MIN_MARK_GAP,
	MIN_SPAN,
	MIN_VIEW,
	animationFileName,
	defaultRange,
	delayAt,
	dragCrop,
	evenRates,
	formatFps,
	frameCount,
	formatClipTime,
	frameDelays,
	frameMarks,
	frameTimes,
	fullFrame,
	moveRange,
	outputSize,
	revealTime,
	sampleIndices,
	sampleStretches,
	setRangeEdge,
	spanOf,
	stretches,
	suggestedFps,
	type Rect
} from './clip';

const bounds = { width: 640, height: 360 };
const crop: Rect = { x: 100, y: 50, width: 200, height: 100 };

describe('dragCrop', () => {
	it('moves the whole box, kept inside the frame', () => {
		expect(dragCrop(crop, 'move', 10, -20, bounds)).toEqual({ ...crop, x: 110, y: 30 });
		expect(dragCrop(crop, 'move', -500, 900, bounds)).toEqual({ ...crop, x: 0, y: 260 });
		expect(dragCrop(crop, 'move', 900, -900, bounds)).toEqual({ ...crop, x: 440, y: 0 });
	});

	it('resizes from an edge, moving only that edge', () => {
		expect(dragCrop(crop, 'n', 5, 10, bounds)).toEqual({ x: 100, y: 60, width: 200, height: 90 });
		expect(dragCrop(crop, 's', 5, 10, bounds)).toEqual({ x: 100, y: 50, width: 200, height: 110 });
		expect(dragCrop(crop, 'w', -30, 7, bounds)).toEqual({ x: 70, y: 50, width: 230, height: 100 });
		expect(dragCrop(crop, 'e', -30, 7, bounds)).toEqual({ x: 100, y: 50, width: 170, height: 100 });
	});

	it('resizes from a corner, moving both of its edges', () => {
		expect(dragCrop(crop, 'nw', -10, -10, bounds)).toEqual({
			x: 90,
			y: 40,
			width: 210,
			height: 110
		});
		expect(dragCrop(crop, 'ne', 10, -10, bounds)).toEqual({
			x: 100,
			y: 40,
			width: 210,
			height: 110
		});
		expect(dragCrop(crop, 'sw', -10, 10, bounds)).toEqual({
			x: 90,
			y: 50,
			width: 210,
			height: 110
		});
		expect(dragCrop(crop, 'se', 10, 10, bounds)).toEqual({
			x: 100,
			y: 50,
			width: 210,
			height: 110
		});
	});

	it('never leaves the frame', () => {
		expect(dragCrop(crop, 'nw', -999, -999, bounds)).toEqual({
			x: 0,
			y: 0,
			width: 300,
			height: 150
		});
		expect(dragCrop(crop, 'se', 999, 999, bounds)).toEqual({
			x: 100,
			y: 50,
			width: 540,
			height: 310
		});
	});

	it('never shrinks below the minimum, nor turns inside out', () => {
		expect(dragCrop(crop, 'e', -999, 0, bounds)).toEqual({ ...crop, width: MIN_CROP });
		expect(dragCrop(crop, 'w', 999, 0, bounds)).toEqual({
			...crop,
			x: 300 - MIN_CROP,
			width: MIN_CROP
		});
		expect(dragCrop(crop, 'n', 0, 999, bounds)).toEqual({
			...crop,
			y: 150 - MIN_CROP,
			height: MIN_CROP
		});
	});

	it('works in whole source pixels', () => {
		expect(dragCrop(crop, 'se', 10.4, 9.6, bounds)).toEqual({ ...crop, width: 210, height: 110 });
	});

	it('copes with a video smaller than the minimum crop', () => {
		const tiny = { width: 8, height: 6 };
		expect(dragCrop(fullFrame(tiny), 'se', -5, -5, tiny)).toEqual({ x: 0, y: 0, ...tiny });
	});
});

describe('time ranges', () => {
	it('defaults to the first five seconds, or all of a shorter video', () => {
		expect(defaultRange(60)).toEqual({ start: 0, end: 5 });
		expect(defaultRange(2)).toEqual({ start: 0, end: 2 });
	});

	it('moves one edge, kept inside the video and apart from the other', () => {
		const range = { start: 1, end: 3 };
		expect(setRangeEdge(range, 'start', 2, 10)).toEqual({ start: 2, end: 3 });
		expect(setRangeEdge(range, 'start', -1, 10)).toEqual({ start: 0, end: 3 });
		expect(setRangeEdge(range, 'start', 5, 10)).toEqual({ start: 3 - MIN_SPAN, end: 3 });
		expect(setRangeEdge(range, 'end', 12, 10)).toEqual({ start: 1, end: 10 });
		expect(setRangeEdge(range, 'end', 0, 10)).toEqual({ start: 1, end: 1 + MIN_SPAN });
	});

	it('keeps times to the millisecond, whatever the arithmetic', () => {
		expect(setRangeEdge({ start: 0.5, end: 2 }, 'start', 0.5 + 0.1, 2)).toEqual({
			start: 0.6,
			end: 2
		});
	});

	it('moves the whole range without changing its length', () => {
		const range = { start: 1, end: 3 };
		expect(moveRange(range, 2.5, 10)).toEqual({ start: 3.5, end: 5.5 });
		expect(moveRange(range, -5, 10)).toEqual({ start: 0, end: 2 });
		expect(moveRange(range, 20, 10)).toEqual({ start: 8, end: 10 });
	});

	it('keeps edges as far apart as asked: the zoomed timeline shows at least MIN_VIEW', () => {
		const view = { start: 1, end: 3 };
		expect(setRangeEdge(view, 'end', 1.2, 10, MIN_VIEW)).toEqual({ start: 1, end: 1 + MIN_VIEW });
		expect(setRangeEdge(view, 'start', 5, 10, MIN_VIEW)).toEqual({ start: 3 - MIN_VIEW, end: 3 });
		// A video shorter than that is shown whole.
		expect(setRangeEdge({ start: 0, end: 0.3 }, 'end', 0.1, 0.3, MIN_VIEW)).toEqual({
			start: 0,
			end: 0.3
		});
	});
});

describe('the zoomed timeline', () => {
	it('moves as little as it takes to show a time, its length kept', () => {
		const view = { start: 2, end: 3 };
		// Already shown: the same view, not a copy.
		expect(revealTime(view, 2.5, 10)).toBe(view);
		expect(revealTime(view, 2, 10)).toBe(view);
		expect(revealTime(view, 3, 10)).toBe(view);
		expect(revealTime(view, 1.2, 10)).toEqual({ start: 1.2, end: 2.2 });
		expect(revealTime(view, 4.5, 10)).toEqual({ start: 3.5, end: 4.5 });
		// Never past the video's ends.
		expect(revealTime(view, -1, 10)).toEqual({ start: 0, end: 1 });
		expect(revealTime(view, 12, 10)).toEqual({ start: 9, end: 10 });
	});
});

describe('frames', () => {
	it('samples the range at the frame rate, starting at its start', () => {
		expect(frameTimes({ start: 0.5, end: 1.5 }, 10)).toEqual([
			0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4
		]);
		expect(frameTimes({ start: 0, end: 0.05 }, 10)).toEqual([0]);
		expect(frameCount({ start: 0.5, end: 1.5 }, 10)).toBe(10);
		expect(frameCount({ start: 0, end: 0.05 }, 10)).toBe(1);
	});

	it('spreads centisecond delays so the animation keeps time', () => {
		expect(frameDelays(6, 30)).toEqual([3, 4, 3, 3, 4, 3]);
		expect(frameDelays(3, 12)).toEqual([8, 9, 8]);
		const delays = frameDelays(45, 15);
		expect(delays.reduce((a, b) => a + b)).toBe(300);
		// Browsers slow down anything under 2 cs to 10 cs.
		expect(Math.min(...frameDelays(100, 30))).toBeGreaterThanOrEqual(2);
	});

	it('gives each frame its delay in any unit, by its index alone', () => {
		// Milliseconds at 30 fps: 33, 34, 33 …
		expect([0, 1, 2, 3].map((i) => delayAt(i, 30, 1000))).toEqual([33, 34, 33, 33]);
		expect([0, 1, 2].map((i) => delayAt(i, 12, 100))).toEqual(frameDelays(3, 12));
	});

	it('picks evenly spread frames to build the palette from', () => {
		expect(sampleIndices(4, 16)).toEqual([0, 1, 2, 3]);
		expect(sampleIndices(100, 5)).toEqual([0, 25, 50, 74, 99]);
		// One alone is the middle one.
		expect(sampleIndices(9, 1)).toEqual([4]);
	});

	it('picks palette frames from every stretch played in turn, a short one whole first', () => {
		// All of them, when they fit.
		expect(sampleStretches([3, 2], 16)).toEqual([0, 1, 2, 3, 4]);
		// One stretch is spread over as ever.
		expect(sampleStretches([100], 5)).toEqual(sampleIndices(100, 5));
		// A share each, in turn: 6 frames are all taken, and the 12 before them give the rest.
		expect(sampleStretches([12, 6], 16)).toEqual([
			...[0, 1, 2, 4, 5, 6, 7, 9, 10, 11],
			...[12, 13, 14, 15, 16, 17]
		]);
		// A short stretch after a long one is not left out (spread evenly, it had one frame).
		expect(sampleStretches([300, 10], 16)).toEqual([
			...sampleIndices(300, 8),
			...sampleIndices(10, 8).map((i) => 300 + i)
		]);
		// More stretches than frames to take: one each from stretches spread across them.
		expect(sampleStretches([1, 1, 1, 1, 1], 3)).toEqual([0, 2, 4]);
		expect(sampleStretches([0, 4], 16)).toEqual([0, 1, 2, 3]);
		expect(sampleStretches([], 16)).toEqual([]);
	});

	it('has a ceiling', () => {
		expect(MAX_FRAMES).toBeGreaterThanOrEqual(300);
	});

	it('are marked on the time range where each is taken, while the marks stand apart', () => {
		// 2 s on 800 px, 10 fps: a mark every 40 px, from 0.5 s for 10 frames.
		expect(frameMarks({ start: 0.5, end: 1.5 }, 10, 2, 800)).toEqual({
			start: 0.5,
			length: 1,
			count: 10
		});
		// As many marks as frames, the last one's time included: 12.48 frames' worth make 12.
		expect(frameMarks({ start: 0, end: 1.04 }, 12, 4, 800)).toEqual({
			start: 0,
			length: 1,
			count: 12
		});
		// A minute of video on 800 px at 12 fps: marks 1.1 px apart would be one bar.
		expect(frameMarks({ start: 0, end: 5 }, 12, 60, 800)).toBeNull();
		expect(frameMarks({ start: 0, end: 1 }, 10, 10, 10 * 10 * MIN_MARK_GAP)).not.toBeNull();
		expect(frameMarks({ start: 0, end: 1 }, 10, 10, 10 * 10 * MIN_MARK_GAP - 1)).toBeNull();
		// Not laid out (yet).
		expect(frameMarks({ start: 0, end: 1 }, 10, 2, 0)).toBeNull();
	});
});

describe("frame rates against the video's", () => {
	it("are even when each frame steps the same number of the video's pictures", () => {
		expect(evenRates(30)).toEqual([5, 10, 15, 30]);
		expect(evenRates(30000 / 1001)).toEqual([5, 10, 15, 30]);
		expect(evenRates(60)).toEqual([5, 10, 12, 15, 20, 30]);
		expect(evenRates(24000 / 1001)).toEqual([12]);
		expect(evenRates(25)).toEqual([5, 25]);
		// Never faster than the video: a picture shown twice is no smoother.
		expect(evenRates(12)).toEqual([12]);
		expect(evenRates(7.5)).toEqual([]);
	});

	it('suggest the even rate of 10 to 15 fps that is smoothest, or 12 fps when none is', () => {
		expect(suggestedFps(30)).toBe(15);
		expect(suggestedFps(60)).toBe(15);
		expect(suggestedFps(24000 / 1001)).toBe(12);
		expect(suggestedFps(50)).toBe(10);
		expect(suggestedFps(25)).toBe(12);
		expect(suggestedFps(null)).toBe(12);
	});

	it('are written as people know them', () => {
		expect([30, 30000 / 1001, 24000 / 1001, 12, 7.5].map(formatFps)).toEqual([
			'30',
			'29.97',
			'23.98',
			'12',
			'7.5'
		]);
	});
});

describe('output size', () => {
	it('scales the crop to the chosen width, keeping its shape', () => {
		expect(outputSize({ x: 0, y: 0, width: 640, height: 360 }, 480)).toEqual({
			width: 480,
			height: 270
		});
		expect(outputSize({ x: 0, y: 0, width: 333, height: 1000 }, 100)).toEqual({
			width: 100,
			height: 300
		});
	});

	it('never scales up', () => {
		expect(outputSize({ x: 10, y: 10, width: 200, height: 100 }, 480)).toEqual({
			width: 200,
			height: 100
		});
	});

	it('is at least one pixel tall', () => {
		expect(outputSize({ x: 0, y: 0, width: 1000, height: 1 }, 240)).toEqual({
			width: 240,
			height: 1
		});
	});
});

describe('labels', () => {
	it('shows clip times to the tenth of a second', () => {
		expect(formatClipTime(0)).toBe('0:00.0');
		expect(formatClipTime(1.54)).toBe('0:01.5');
		expect(formatClipTime(59.96)).toBe('1:00.0');
		expect(formatClipTime(3725.25)).toBe('1:02:05.3');
	});

	it('names the exported file after the video, the range and the format', () => {
		expect(
			animationFileName(
				{ title: 'Big Buck: Fixture', formatId: '0' },
				[{ start: 0.5, end: 1.5 }],
				'gif'
			)
		).toBe('Big Buck_ Fixture (0.5s-1.5s) [0].gif');
		const long = animationFileName(
			{ title: 'x'.repeat(300), formatId: '1' },
			[{ start: 0, end: 2 }],
			'jxl'
		);
		expect(long).toMatch(/ \(0\.0s-2\.0s\) \[1\]\.jxl$/);
		// APNG files are PNG files: every viewer opens them, animated or not.
		expect(animationFileName({ title: 't', formatId: '2' }, [{ start: 0, end: 1 }], 'apng')).toBe(
			't (0.0s-1.0s) [2].png'
		);
		// A video from this device has no format to name.
		expect(animationFileName({ title: 'Holiday' }, [{ start: 1, end: 2 }], 'webp')).toBe(
			'Holiday (1.0s-2.0s).webp'
		);
	});

	it('names every segment of an animation of several, and counts those past the third', () => {
		const two = [
			{ start: 0.5, end: 1 },
			{ start: 1.5, end: 2 }
		];
		expect(animationFileName({ title: 'bbf-360' }, two, 'gif')).toBe(
			'bbf-360 (0.5s-1.0s, 1.5s-2.0s).gif'
		);
		const five = [0, 2, 4, 6, 8].map((start) => ({ start, end: start + 1 }));
		expect(animationFileName({ title: 'Clip', formatId: '0' }, five, 'apng')).toBe(
			'Clip (0.0s-1.0s, 2.0s-3.0s, 4.0s-5.0s + 2 more) [0].png'
		);
		const long = animationFileName({ title: 'x'.repeat(300) }, five, 'gif');
		expect(long).toMatch(/ \(0\.0s-1\.0s, 2\.0s-3\.0s, 4\.0s-5\.0s \+ 2 more\)\.gif$/);
	});
});

describe('stretches', () => {
	it('names each stretch, listed as a sentence would', () => {
		expect(stretches([{ start: 0.5, end: 61.5 }])).toBe('0:00.5 to 1:01.5');
		expect(
			stretches([
				{ start: 0.5, end: 1 },
				{ start: 1.5, end: 2 }
			])
		).toBe('0:00.5 to 0:01.0 and 0:01.5 to 0:02.0');
		expect(stretches([0, 2, 4].map((start) => ({ start, end: start + 1 })))).toBe(
			'0:00.0 to 0:01.0, 0:02.0 to 0:03.0 and 0:04.0 to 0:05.0'
		);
	});
});

describe('spanOf', () => {
	it('spans every range, in whatever order they come', () => {
		expect(spanOf([{ start: 2, end: 3 }])).toEqual({ start: 2, end: 3 });
		expect(
			spanOf([
				{ start: 3, end: 3.3 },
				{ start: 0.5, end: 0.7 },
				{ start: 1, end: 2 }
			])
		).toEqual({ start: 0.5, end: 3.3 });
	});
});
