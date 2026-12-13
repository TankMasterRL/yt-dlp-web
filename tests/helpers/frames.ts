/**
 * Fakes for the joiner: animated images whose frames say which they are, and
 * a canvas whose pixels say what was drawn on it last.
 */
import { vi, type Mock } from 'vitest';
import type { ImageFrames } from '../../src/lib/animate/decode';
import type { JoinCanvas } from '../../src/lib/animate/join';

/** An image `id` of frames shown for `durations`; each frame drawn says which it is. */
export function fakeFrames(id: number, width: number, height: number, durations: number[]) {
	const decoded: number[] = [];
	const frames: ImageFrames & { decoded: number[]; close: Mock<() => void> } = {
		width,
		height,
		durations,
		decoded,
		async frame(index) {
			decoded.push(index);
			return { image: { id, index } as unknown as CanvasImageSource, close: () => {} };
		},
		close: vi.fn<() => void>()
	};
	return frames;
}

/**
 * A canvas whose pixels say what was drawn last: red, the image's id and frame
 * (id × 10 + frame); green, where it was drawn across; blue, whether black was
 * filled first.
 */
export function fakeCanvas() {
	const draws: unknown[][] = [];
	let drawn = [0, 0, 0];
	const canvas: JoinCanvas & { draws: unknown[][] } = {
		width: 0,
		height: 0,
		draws,
		getContext: () => ({
			fillStyle: '',
			imageSmoothingEnabled: false,
			imageSmoothingQuality: 'low',
			fillRect() {
				drawn = [0, 0, this.fillStyle === '#000' ? 1 : 0];
			},
			drawImage(image: CanvasImageSource, ...at: number[]) {
				const { id, index } = image as unknown as { id: number; index: number };
				draws.push([`${id}:${index}`, ...at]);
				drawn = [id * 10 + index, at[4], drawn[2]];
			},
			getImageData: (_x: number, _y: number, width: number, height: number) => {
				const data = new Uint8ClampedArray(width * height * 4);
				for (let i = 0; i < data.length; i += 4) data.set([...drawn, 255], i);
				return { data };
			}
		})
	};
	return canvas;
}
