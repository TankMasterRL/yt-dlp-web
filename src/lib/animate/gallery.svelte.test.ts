// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { VideoAnimation } from './editor.svelte';
import {
	AnimationGallery,
	animationTitle,
	briefParts,
	describeAnimation,
	getGallery,
	madeFileName,
	viewMade
} from './gallery.svelte';

function animation(overrides: Partial<VideoAnimation> = {}): VideoAnimation {
	return {
		format: 'gif',
		blob: new Blob([new Uint8Array(100)], { type: 'image/gif' }),
		width: 480,
		height: 270,
		frames: 24,
		duration: 2,
		fps: 12,
		segments: [{ start: 0, end: 2 }],
		...overrides
	};
}

const twoSegments = [
	{ start: 0.5, end: 1 },
	{ start: 1.5, end: 2 }
];

function setup() {
	let now = 1_000;
	const gallery = new AnimationGallery(() => now);
	return { gallery, tick: (ms: number) => (now += ms) };
}

describe('AnimationGallery', () => {
	it('starts empty', () => {
		const { gallery } = setup();
		expect(gallery.items).toEqual([]);
		expect(gallery.bytes).toBe(0);
	});

	it('keeps each animation made, newest first, with the video it was made of', () => {
		const { gallery, tick } = setup();
		const gif = gallery.add(animation(), { title: 'Big Buck Fixture', formatId: '0' });
		tick(5_000);
		const apng = gallery.add(
			animation({ format: 'apng', blob: new Blob([new Uint8Array(300)], { type: 'image/png' }) }),
			{ title: 'bbf-360' }
		);
		expect(gallery.items).toEqual([apng, gif]);
		expect(gif).toMatchObject({
			format: 'gif',
			width: 480,
			fps: 12,
			parts: [
				{
					kind: 'video',
					source: { title: 'Big Buck Fixture', formatId: '0' },
					range: { start: 0, end: 2 }
				}
			],
			madeAt: 1_000
		});
		expect(gif).not.toHaveProperty('segments');
		expect(apng).toMatchObject({
			format: 'apng',
			parts: [{ kind: 'video', source: { title: 'bbf-360' } }],
			madeAt: 6_000
		});
		expect(gif.id).not.toBe(apng.id);
		expect(gallery.get(gif.id)).toBe(gif);
		// What they hold, together.
		expect(gallery.bytes).toBe(400);
	});

	it('keeps every segment of a video, in order, as a part of what it shows', () => {
		const { gallery } = setup();
		const kept = gallery.add(animation({ segments: twoSegments }), { title: 'bbf-360' });
		expect(kept.parts).toEqual([
			{ kind: 'video', source: { title: 'bbf-360' }, range: { start: 0.5, end: 1 } },
			{ kind: 'video', source: { title: 'bbf-360' }, range: { start: 1.5, end: 2 } }
		]);
	});

	it('copies what it is given: changing the source or the segments later changes nothing kept', () => {
		const { gallery } = setup();
		const source = { title: 'Big Buck Fixture', formatId: '0', thumbnail: new Blob(['a still']) };
		const range = { start: 0.5, end: 1.5 };
		const kept = gallery.add(animation({ segments: [range] }), source);
		source.title = 'Renamed';
		range.end = 9;
		expect(kept.parts).toEqual([
			{
				kind: 'video',
				source: { title: 'Big Buck Fixture', formatId: '0' },
				range: { start: 0.5, end: 1.5 }
			}
		]);
	});

	it('keeps an animation joined of others, with the parts of each, copied', () => {
		const { gallery } = setup();
		const made = gallery.add(animation({ segments: twoSegments }), { title: 'bbf-360' });
		const parts = [...made.parts, { kind: 'image' as const, name: 'colors.gif' }];
		const { segments: _, ...joined } = animation({ frames: 18, duration: 1.5 });
		const kept = gallery.addJoined(joined, parts);
		parts.pop();
		expect(gallery.items).toEqual([kept, made]);
		expect(kept).toMatchObject({ frames: 18, duration: 1.5, madeAt: 1_000 });
		expect(kept.parts).toEqual([...made.parts, { kind: 'image', name: 'colors.gif' }]);
		expect(kept.parts[0]).not.toBe(made.parts[0]);
	});

	it('removes one, keeping the others in order; an unknown one is no matter', () => {
		const { gallery } = setup();
		const first = gallery.add(animation(), { title: 'one' });
		const second = gallery.add(animation(), { title: 'two' });
		const third = gallery.add(animation(), { title: 'three' });
		gallery.remove(second.id);
		expect(gallery.items).toEqual([third, first]);
		expect(gallery.get(second.id)).toBeUndefined();
		expect(gallery.bytes).toBe(200);
		gallery.remove('nothing');
		expect(gallery.items).toEqual([third, first]);
		// Ids are never given twice, even after a removal.
		expect(gallery.add(animation(), { title: 'four' }).id).not.toBe(second.id);
	});

	it('is one per page: what a page makes stays while it is open, never stored', () => {
		expect(getGallery()).toBe(getGallery());
		// A page loaded afresh starts with a gallery of its own, empty.
		expect(new AnimationGallery().items).toEqual([]);
	});
});

/** A GIF of two segments of bbf-360 joined with an image from the device, and one of another video. */
function joined() {
	const { gallery } = setup();
	const made = gallery.add(animation({ segments: twoSegments }), { title: 'bbf-360' });
	const { segments: _, ...rest } = animation({ frames: 30, duration: 2.5 });
	return gallery.addJoined(rest, [
		...made.parts,
		{ kind: 'image', name: 'colors.gif' },
		{
			kind: 'video',
			source: { title: 'Big Buck Fixture', formatId: '0' },
			range: { start: 0, end: 1 }
		}
	]);
}

describe('madeFileName', () => {
	it('names the file after the video, the stretch it was made of and its format', () => {
		const { gallery } = setup();
		const kept = gallery.add(animation({ format: 'apng', segments: [{ start: 0.5, end: 1.5 }] }), {
			title: 'Big Buck Fixture',
			formatId: '0'
		});
		expect(madeFileName(kept)).toBe('Big Buck Fixture (0.5s-1.5s) [0].png');
		const fromDisk = gallery.add(animation(), { title: 'bbf-360' });
		expect(madeFileName(fromDisk)).toBe('bbf-360 (0.0s-2.0s).gif');
	});

	it('names every segment of the video', () => {
		const { gallery } = setup();
		const kept = gallery.add(animation({ segments: twoSegments }), { title: 'bbf-360' });
		expect(madeFileName(kept)).toBe('bbf-360 (0.5s-1.0s, 1.5s-2.0s).gif');
	});

	it('names a joined one after what it joins, each once, image names without their extension', () => {
		expect(madeFileName(joined())).toBe('bbf-360 + colors + Big Buck Fixture.gif');
	});
});

describe('animationTitle', () => {
	it('is the video, or what is joined, each once in order', () => {
		const { gallery } = setup();
		expect(animationTitle(gallery.add(animation(), { title: 'bbf-360' }))).toBe('bbf-360');
		expect(animationTitle(joined())).toBe('bbf-360 + colors.gif + Big Buck Fixture');
	});
});

describe('describeAnimation', () => {
	it('names an animation by its format, its video and the stretch of it', () => {
		const { gallery } = setup();
		const kept = gallery.add(animation({ format: 'jxl', segments: [{ start: 0.5, end: 61.5 }] }), {
			title: 'Big Buck Fixture',
			formatId: '0'
		});
		expect(describeAnimation(kept)).toBe('JPEG XL of Big Buck Fixture, 0:00.5 to 1:01.5');
	});

	it('names every segment, and everything joined in turn', () => {
		const { gallery } = setup();
		const three = [...twoSegments, { start: 3, end: 4 }];
		const kept = gallery.add(animation({ segments: three }), { title: 'bbf-360' });
		expect(describeAnimation(kept)).toBe(
			'GIF of bbf-360, 0:00.5 to 0:01.0, 0:01.5 to 0:02.0 and 0:03.0 to 0:04.0'
		);
		expect(describeAnimation(joined())).toBe(
			'GIF of bbf-360, 0:00.5 to 0:01.0 and 0:01.5 to 0:02.0, then colors.gif, then Big Buck Fixture, 0:00.0 to 0:01.0'
		);
	});
});

describe('briefParts', () => {
	it('gives the stretches of a video, the first few, or how many were joined', () => {
		const { gallery } = setup();
		expect(briefParts(gallery.add(animation(), { title: 'bbf-360' }))).toBe('0:00.0–0:02.0');
		const two = gallery.add(animation({ segments: twoSegments }), { title: 'bbf-360' });
		expect(briefParts(two)).toBe('0:00.5–0:01.0, 0:01.5–0:02.0');
		const four = [0, 2, 4, 6].map((start) => ({ start, end: start + 1 }));
		const many = gallery.add(animation({ segments: four }), { title: 'bbf-360' });
		expect(briefParts(many)).toBe('0:00.0–0:01.0, 0:02.0–0:03.0 + 2 more');
		expect(briefParts(joined())).toBe('3 joined');
	});
});

describe('viewMade', () => {
	it('shows a kept animation by the video and the stretch it was made of, to save under its name', () => {
		const { gallery } = setup();
		const kept = gallery.add(animation({ format: 'apng', segments: [{ start: 0.5, end: 1.5 }] }), {
			title: 'Big Buck Fixture',
			formatId: '0'
		});
		expect(viewMade(kept)).toEqual({
			id: kept.id,
			blob: kept.blob,
			width: 480,
			height: 270,
			title: 'Big Buck Fixture',
			what: 'APNG of 0:00.5 to 0:01.5 of the video',
			alt: 'The animated APNG: 0:00.5 to 0:01.5 of Big Buck Fixture',
			details: '480 × 270 px · 24 frames · 2.0 s · 100 B',
			label: 'APNG',
			unshowable:
				"This browser can't show APNG images. The file is fine: save it, and open it with a browser or viewer that can.",
			fileName: 'Big Buck Fixture (0.5s-1.5s) [0].png'
		});
	});

	it('shows a joined one by what it joins, in turn', () => {
		const kept = joined();
		expect(viewMade(kept)).toMatchObject({
			title: 'bbf-360 + colors.gif + Big Buck Fixture',
			what: 'GIF of 0:00.5 to 0:01.0 and 0:01.5 to 0:02.0 of bbf-360, then colors.gif, then 0:00.0 to 0:01.0 of Big Buck Fixture',
			alt: 'The animated GIF: 0:00.5 to 0:01.0 and 0:01.5 to 0:02.0 of bbf-360, then colors.gif, then 0:00.0 to 0:01.0 of Big Buck Fixture',
			details: '480 × 270 px · 30 frames · 2.5 s · 100 B',
			fileName: 'bbf-360 + colors + Big Buck Fixture.gif'
		});
	});

	it('counts a lone frame as one', () => {
		const { gallery } = setup();
		const kept = gallery.add(animation({ frames: 1, duration: 0.1 }), { title: 'bbf-360' });
		expect(viewMade(kept).details).toBe('480 × 270 px · 1 frame · 0.1 s · 100 B');
	});
});
