/**
 * Which formats this browser can make, asked of an animate worker once while
 * the page is open — not per video, nor per dialog.
 */
import { workerFormats, type FormatSupport } from './client';

let formats: Promise<FormatSupport> | undefined;

export function knownFormats(): Promise<FormatSupport> {
	formats ??= workerFormats().catch((e: Error) => {
		// Asked again next time: a worker that failed once may not fail twice.
		formats = undefined;
		throw e;
	});
	return formats;
}
