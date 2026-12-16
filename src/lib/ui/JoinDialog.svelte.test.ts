import { flushSync } from 'svelte';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormatSupport } from '#lib/animate/client.ts';
import type { ImageFrames } from '#lib/animate/decode.ts';
import type { VideoAnimation } from '#lib/animate/editor.svelte.ts';
import { AnimationGallery } from '#lib/animate/gallery.svelte.ts';
import { installDialog } from '../../../tests/helpers/dialog';
import { inThreadEncoder } from '../../../tests/helpers/encoders';
import { fakeCanvas, fakeFrames } from '../../../tests/helpers/frames';
import { installObjectUrls } from '../../../tests/helpers/object-urls';
import JoinDialog from './JoinDialog.svelte';

let urls: ReturnType<typeof installObjectUrls>;
let restoreDialog: () => void;
beforeEach(() => {
	urls = installObjectUrls();
	restoreDialog = installDialog();
	// jsdom scrolls nothing: the result brings itself into view.
	Element.prototype.scrollIntoView = vi.fn();
	// jsdom has no 2D canvas: the joiner draws on one that says what it was given.
	const canvas = fakeCanvas();
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
		() => canvas.getContext('2d', { willReadFrequently: true }) as never
	);
});
afterEach(() => {
	urls.restore();
	restoreDialog();
	vi.restoreAllMocks();
	delete (Element.prototype as Partial<Element>).scrollIntoView;
});

function animation(overrides: Partial<VideoAnimation> = {}): VideoAnimation {
	return {
		format: 'gif',
		blob: new Blob([new Uint8Array(1000)], { type: 'image/gif' }),
		width: 320,
		height: 180,
		frames: 12,
		duration: 1,
		fps: 12,
		segments: [{ start: 0.5, end: 1.5 }],
		...overrides
	};
}

const ALL: FormatSupport = { gif: true, webp: true, apng: true, avif: true, jxl: true };

/**
 * A gallery of two animations (an APNG, then a GIF: newest first), and the
 * joiner open on the GIF. Images read as their bytes say: 'wide' 320 × 180 at
 * 12 fps, 'tall' 320 × 240 at 10 fps; anything else fails.
 */
function setup({ first = true } = {}) {
	const gallery = new AnimationGallery();
	const gif = gallery.add(animation(), { title: 'bbf-360' });
	const apng = gallery.add(
		animation({ format: 'apng', blob: new Blob(['apng'], { type: 'image/png' }) }),
		{ title: 'Big Buck Fixture', formatId: '0' }
	);
	const frames = new Map<Blob, ImageFrames>();
	const read = vi.fn(async (blob: Blob): Promise<ImageFrames> => {
		const text = blob === gif.blob ? 'wide' : blob === apng.blob ? 'wide' : await blob.text();
		const made =
			text === 'wide'
				? fakeFrames(1, 320, 180, Array(12).fill(1 / 12))
				: text === 'tall'
					? fakeFrames(2, 320, 240, Array(5).fill(0.1))
					: null;
		if (!made) throw new Error("it isn't a GIF, PNG, WebP, AVIF or JPEG XL image");
		frames.set(blob, made);
		return made;
	});
	const save = vi.fn(async (_file: Blob, _name: string) => {});
	const onmade = vi.fn();
	const onclose = vi.fn();
	const view = render(JoinDialog, {
		gallery,
		first: first ? gif : null,
		read,
		spawn: () => inThreadEncoder(),
		formats: async () => ALL,
		save,
		onmade,
		onclose
	});
	return { gallery, gif, apng, read, frames, save, onmade, onclose, ...view };
}

const dialog = () => screen.getByRole('dialog', { name: 'Join animated images' });
const parts = () =>
	within(screen.getByRole('list', { name: 'Parts, in the order they play' }))
		.getAllByRole('listitem')
		.map((item) => item.textContent!.replace(/\s+/g, ' ').trim());
const joinButton = () => screen.getByRole('button', { name: /^Join as / });

function pickFiles(files: File[]) {
	const input = screen.getByLabelText<HTMLInputElement>('Animated images to join');
	Object.defineProperty(input, 'files', { value: files, configurable: true });
	return fireEvent.change(input);
}

describe('JoinDialog', () => {
	it('opens on the animation it was asked to join, in its format, and waits for another', async () => {
		setup();
		expect(dialog()).toHaveAttribute('open');
		await waitFor(() => expect(parts()).toHaveLength(1));
		expect(parts()[0]).toContain('1GIF of bbf-360, 0:00.5 to 0:01.5');
		expect(parts()[0]).toContain('320 × 180 px · 12 frames · 1.0 s');
		expect(screen.getByLabelText('Format')).toHaveValue('gif');
		expect(joinButton()).toHaveTextContent('Join as GIF');
		expect(joinButton()).toBeDisabled();
		expect(dialog()).toHaveTextContent('Add another to join with it.');
	});

	it('adds animations made here and images from the device, in the order added', async () => {
		const { apng, read } = setup();
		await waitFor(() => expect(parts()).toHaveLength(1));
		// The newest is offered first; any can be chosen.
		const made = screen.getByLabelText<HTMLSelectElement>('Made in this tab');
		expect([...made.options].map((o) => o.textContent)).toEqual([
			'APNG of Big Buck Fixture, 0:00.5 to 0:01.5',
			'GIF of bbf-360, 0:00.5 to 0:01.5'
		]);
		await fireEvent.click(screen.getByRole('button', { name: 'Add animation' }));
		await pickFiles([
			new File(['tall'], 'tall.gif'),
			new File(['a video'], 'clip.webm'),
			new File(['wide'], 'wide.webp')
		]);
		await waitFor(() => expect(parts()).toHaveLength(4));
		expect(read.mock.calls[1][0]).toBe(apng.blob);
		expect(parts().map((p) => p.split(' ')[0])).toEqual([
			'1GIF',
			'2APNG',
			'3tall.gif',
			'4wide.webp'
		]);
		expect(screen.getByRole('alert')).toHaveTextContent(
			"clip.webm can't be joined: it isn't a GIF, PNG, WebP, AVIF or JPEG XL image"
		);
		expect(joinButton()).toBeEnabled();
		// The tall one is fitted into the first one's shape; its 10 fps judders at 12.
		expect(dialog()).toHaveTextContent(
			'The first part sets the shape: part 3 is fitted into 320 × 180 px, on black.'
		);
		expect(dialog()).toHaveTextContent(
			"At 12 fps, the frames of part 3 (10 fps) aren't all shown as long, so motion judders."
		);
		expect(dialog()).toHaveTextContent('GIF: 320 × 180 px · 42 frames · 3.5 s');
	});

	it('moves and removes parts', async () => {
		const { frames } = setup();
		await waitFor(() => expect(parts()).toHaveLength(1));
		await pickFiles([new File(['tall'], 'tall.gif')]);
		await waitFor(() => expect(parts()).toHaveLength(2));
		expect(screen.getByRole('button', { name: 'Move part 1 earlier' })).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Move part 2 later' })).toBeDisabled();
		await fireEvent.click(screen.getByRole('button', { name: 'Move part 2 earlier' }));
		expect(parts()[0]).toContain('tall.gif');
		// The first part sets the shape.
		expect(dialog()).toHaveTextContent('GIF: 320 × 240 px');
		await fireEvent.click(screen.getByRole('button', { name: 'Remove part 1' }));
		expect(parts()).toHaveLength(1);
		const [tall] = [...frames].find(([blob]) => blob instanceof File)!.slice(1) as ImageFrames[];
		expect(tall.close).toHaveBeenCalled();
		expect(joinButton()).toBeDisabled();
	});

	it('joins them into one, keeps it and saves it under the names of what it joins', async () => {
		const { gif, onmade, save } = setup();
		await waitFor(() => expect(parts()).toHaveLength(1));
		await pickFiles([new File(['tall'], 'tall.gif')]);
		await waitFor(() => expect(joinButton()).toBeEnabled());
		await fireEvent.click(joinButton());
		const result = await screen.findByRole('region', { name: 'Your joined GIF' });
		expect(result).toHaveTextContent('320 × 180 px · 18 frames · 1.5 s');
		expect(within(result).getByRole('img')).toHaveAccessibleName(
			'The animated GIF: 0:00.5 to 0:01.5 of bbf-360, then tall.gif'
		);
		expect(onmade).toHaveBeenCalledTimes(1);
		expect(onmade.mock.calls[0][0]).toMatchObject({
			format: 'gif',
			frames: 18,
			fps: 12,
			shows: [...gif.parts, { kind: 'image', name: 'tall.gif' }]
		});
		await fireEvent.click(within(result).getByRole('button', { name: 'Save GIF' }));
		expect(save).toHaveBeenCalledWith(onmade.mock.calls[0][0].blob, 'bbf-360 + tall.gif');
	});

	it('starts with nothing when asked to, and closes, letting every part go', async () => {
		const { onclose, read, frames } = setup({ first: false });
		expect(read).not.toHaveBeenCalled();
		expect(dialog()).toHaveTextContent('Add animations made in this tab');
		expect(dialog()).toHaveTextContent('Nothing to join yet');
		await pickFiles([new File(['wide'], 'wide.gif')]);
		await waitFor(() => expect(frames.size).toBe(1));
		await fireEvent.click(screen.getByRole('button', { name: 'Close the joiner' }));
		flushSync();
		expect(onclose).toHaveBeenCalled();
	});
});
