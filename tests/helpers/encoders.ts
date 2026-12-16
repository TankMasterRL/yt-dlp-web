/** The animate worker's real encoders, run in the test's own thread. */
import { vi } from 'vitest';
import { ENCODERS, type FrameEncoder } from '../../src/lib/animate/encoder';
import type { AnimationEncoder } from '../../src/lib/animate/maker.svelte';

/** The worker's real encoders, in this thread, recording what they were asked. */
export function inThreadEncoder() {
	let encoder: FrameEncoder | null = null;
	const calls: string[] = [];
	const spy: AnimationEncoder & { calls: string[] } = {
		calls,
		async begin(options, samples) {
			const { format, width, height, fps, quality } = options;
			calls.push(
				`begin ${format} ${width}x${height} ${fps} fps q${quality} from ${samples.length}`
			);
			encoder = await ENCODERS[format](options, samples);
		},
		async frame(pixels) {
			calls.push('frame');
			await encoder!.add(pixels);
		},
		async finish() {
			calls.push('finish');
			return encoder!.finish();
		},
		close: vi.fn(() => void calls.push('close'))
	};
	return spy;
}
