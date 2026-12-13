<script lang="ts">
	import {
		FPS_CHOICES,
		MAX_FRAMES,
		WIDTH_CHOICES,
		animationFileName,
		evenRates,
		formatClipTime,
		formatFps,
		fullFrame,
		revealTime,
		stretches,
		type TimeRange
	} from '#lib/animate/clip.ts';
	import { workerEncoder, type FormatSupport } from '#lib/animate/client.ts';
	import { AnimationEditor, type VideoAnimation } from '#lib/animate/editor.svelte.ts';
	import type { AnimationSource, MadeAnimation } from '#lib/animate/gallery.svelte.ts';
	import { FORMATS, FORMAT_ORDER, QUALITY_CHOICES } from '#lib/animate/formats.ts';
	import {
		learnGrid,
		mediaMetadata,
		openVideo,
		videoFrames,
		videoMetadata
	} from '#lib/animate/frames.ts';
	import { frameRate, pictureMiddle, stepGrid, type FrameGrid } from '#lib/animate/grid.ts';
	import { knownFormats } from '#lib/animate/support.ts';
	import { formatBytes } from '#lib/formats.ts';
	import CropBox from './CropBox.svelte';
	import Filmstrip from './Filmstrip.svelte';
	import RangeSlider from './RangeSlider.svelte';
	import { saveFile } from './save';
	import Spinner from './Spinner.svelte';
	import ZoomBar from './ZoomBar.svelte';

	interface Props {
		/** The video: from the library's private storage, or a file opened straight from disk. */
		file: File;
		/** What the saved file is named after; a file from disk has no format. */
		item: AnimationSource;
		/** Each animation made, to keep for viewing again once the dialog is closed: what is kept. */
		onmade?: (animation: VideoAnimation, source: AnimationSource) => MadeAnimation | void;
		/** Joins an animation made here, as kept, with other animated images. */
		onjoin?: (animation: MadeAnimation) => void;
		onclose: () => void;
	}

	let { file, item, onmade, onjoin, onclose }: Props = $props();

	const editor = new AnimationEditor(() => workerEncoder());
	let dialog: HTMLDialogElement;
	let video: HTMLVideoElement;
	let loadError = $state<string | null>(null);
	/** Whether the stage shows the video's picture yet (until then it says the video is opening). */
	let pictured = $state(false);
	/** Whether the video's own frame rate is being learned: the editor works meanwhile. */
	let measuring = $state(false);
	/** Where the video is, shown on the time range. */
	let playhead = $state(0);
	/** The stretch of the video the frame timeline is zoomed in on (null: all of it). */
	let view = $state<TimeRange | null>(null);
	/** Where the video's pictures start, as measured with its frame rate (null: not known). */
	let sourceGrid = $state.raw<FrameGrid | null>(null);
	/** Once the video's frame rate is known, the arrow keys step the range a picture at a time. */
	const pictures = $derived(
		sourceGrid && editor.sourceFps ? stepGrid(sourceGrid, editor.sourceFps) : null
	);
	let previewing = $state(false);
	/** The animation last made, as kept once the dialog is closed (null: not kept). */
	let kept = $state.raw<MadeAnimation | null>(null);
	/** The segments not being edited, marked fainter on the whole video. */
	const others = $derived(editor.segments.filter((_, i) => i !== editor.selected));
	let resultUrl = $state<string | null>(null);
	/** Whether the browser failed to show the result (most cannot show JPEG XL yet). */
	let unshowable = $state(false);
	/** Which formats this browser can make; null until its worker has said. */
	let support = $state<FormatSupport | null>(null);
	let frameRequest = 0;
	const spec = $derived(FORMATS[editor.format]);
	/** The rates that step evenly through the video's pictures, as a phrase: '5, 10, 15 or 30'. */
	const smoothRates = $derived.by(() => {
		const rates = editor.sourceFps ? evenRates(editor.sourceFps) : [];
		return rates.length > 1
			? `${rates.slice(0, -1).join(', ')} or ${rates.at(-1)}`
			: rates.join('');
	});

	/** Whether the worker has said which formats it can make (for tests, as data-formats). */
	let asked = $state<'asking' | 'known' | 'unknown'>('asking');

	knownFormats().then(
		(formats) => {
			support = formats;
			asked = 'known';
			if (!formats[editor.format]) editor.format = 'gif';
		},
		// Without an answer every format stays on offer; making one says what is wrong.
		() => (asked = 'unknown')
	);

	// The video plays from a blob: URL over the file (CSP media-src blob:). The editor opens
	// as soon as the video's size and length are known; its frame rate is learned alongside.
	$effect(() => {
		const url = URL.createObjectURL(file);
		const opening = new AbortController();
		video.src = url;
		dialog.showModal();
		videoMetadata(video)
			.then((media) => {
				if (opening.signal.aborted) return;
				editor.setMedia(media);
				view = null;
				measuring = true;
				void pictureGrid(media.duration, opening.signal).then((grid) => {
					if (opening.signal.aborted) return;
					sourceGrid = grid;
					editor.learnSourceFps(grid && frameRate(grid));
					measuring = false;
				});
			})
			.catch((e: Error) => {
				if (!opening.signal.aborted) loadError = e.message;
			});
		return () => {
			opening.abort();
			stopPreview();
			editor.cancel();
			URL.revokeObjectURL(url);
		};
	});

	/** How long the dialog waits to learn the video's frame rate before going on without it. */
	const RATE_TIMEOUT_MS = 4000;

	/**
	 * Where the video's own pictures start, and so its frame rate, from moments of its
	 * first seconds playing (enough to tell 29.97 fps from 30); null when the browser
	 * can't tell, or not soon. Played in a <video> of its own, never the dialog's:
	 * meanwhile that one shows the range's edges as they are scrubbed, previews, and
	 * takes the animation's frames.
	 */
	async function pictureGrid(duration: number, signal: AbortSignal): Promise<FrameGrid | null> {
		const opened = openVideo(file);
		const looking = new AbortController();
		const stop = () => looking.abort(signal.reason);
		signal.addEventListener('abort', stop);
		const timer = setTimeout(
			() => looking.abort(new DOMException('', 'TimeoutError')),
			RATE_TIMEOUT_MS
		);
		try {
			await mediaMetadata(opened.video, looking.signal);
			const range = { start: 0, end: Math.min(duration, 4) };
			return await learnGrid(opened.video, range, looking.signal);
		} catch {
			return null;
		} finally {
			clearTimeout(timer);
			signal.removeEventListener('abort', stop);
			opened.close();
		}
	}

	// The finished file, shown from a blob: URL (CSP img-src blob:).
	$effect(() => {
		const result = editor.result;
		if (!result) return;
		const url = URL.createObjectURL(result.blob);
		resultUrl = url;
		unshowable = false;
		return () => {
			URL.revokeObjectURL(url);
			resultUrl = null;
		};
	});

	/**
	 * Show the frame an edge of the range lands on: the first one, or the last one taken —
	 * from the middle of its picture, once they are known (an edge stepped from picture to
	 * picture sits where one starts, and a seek there may show the one before).
	 */
	function show(edge: 'start' | 'end', time: number) {
		stopPreview();
		const at = edge === 'end' ? Math.max(editor.range.start, time - 1 / editor.fps) : time;
		video.currentTime = pictures ? pictureMiddle(pictures, at) : at;
	}

	/** Plays the animation's segments in turn, round and round, as the animation will. */
	function startPreview() {
		previewing = true;
		let playing = 0;
		const play = (index: number) => {
			playing = index;
			video.currentTime = editor.segments[index].start;
			if (video.paused) video.play().catch(() => stopPreview());
		};
		play(0);
		// Check every frame, not every timeupdate (four a second).
		const loop = () => {
			if (!previewing) return;
			const segment = editor.segments[playing] ?? editor.segments[0];
			if (video.currentTime >= segment.end || video.ended) {
				play((playing + 1) % editor.segments.length);
			}
			playhead = video.currentTime;
			frameRequest = requestAnimationFrame(loop);
		};
		frameRequest = requestAnimationFrame(loop);
	}

	function stopPreview() {
		if (!previewing) return;
		previewing = false;
		cancelAnimationFrame(frameRequest);
		video.pause();
	}

	async function create() {
		stopPreview();
		kept = null;
		const made = await editor.render(videoFrames(video));
		if (made) kept = onmade?.(made, item) ?? null;
	}

	async function save() {
		const result = editor.result;
		if (result)
			await saveFile(result.blob, animationFileName(item, result.segments, result.format));
	}

	/** Shows the segment being edited from its start: in view on the zoomed timeline, too. */
	function showSegment() {
		const { start } = editor.range;
		if (view && editor.media) view = revealTime(view, start, editor.media.duration);
		show('start', start);
	}

	function selectSegment(index: number) {
		editor.select(index);
		showSegment();
	}

	function addSegment() {
		editor.addSegment();
		showSegment();
	}

	function removeSegment() {
		editor.removeSegment(editor.selected);
		showSegment();
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="animate-title">
	<header>
		<div>
			<h2 id="animate-title">Make an animated image</h2>
			<p class="source">{item.title}</p>
		</div>
		<button type="button" onclick={() => dialog.close()} aria-label="Close the animation maker">
			Close
		</button>
	</header>

	<div class="body">
		{#if loadError}
			<p class="error" role="alert">{loadError}</p>
		{/if}
		<div class="view" class:hidden={loadError}>
			<div
				class="stage"
				style:--aspect={editor.media ? editor.media.width / editor.media.height : 16 / 9}
			>
				<!-- svelte-ignore a11y_media_has_caption -->
				<video
					bind:this={video}
					muted
					playsinline
					preload="auto"
					onloadeddata={() => (pictured = true)}
					onseeked={() => (playhead = video.currentTime)}
					ontimeupdate={() => (playhead = video.currentTime)}
				></video>
				{#if !pictured}
					<p class="opening" role="status"><Spinner />Opening the video…</p>
				{/if}
				{#if editor.media}
					<CropBox bind:crop={editor.crop} bounds={editor.media} disabled={editor.rendering} />
				{/if}
			</div>
			{#if editor.media}
				<div class="timeline">
					{#if editor.segments.length > 1}
						{@const number = editor.selected + 1}
						<div class="segments">
							<div
								class="segment-list"
								role="group"
								aria-label="Segments, in the order the animation plays them"
							>
								{#each editor.segments as segment, i (i)}
									<button
										type="button"
										class="segment"
										aria-pressed={i === editor.selected}
										aria-label="Segment {i + 1}: {formatClipTime(segment.start)} to {formatClipTime(
											segment.end
										)}"
										onclick={() => selectSegment(i)}
										disabled={editor.rendering}
									>
										<span class="number">{i + 1}</span>
										{formatClipTime(segment.start)}–{formatClipTime(segment.end)}
									</button>
								{/each}
							</div>
							<div class="segment-actions">
								<button
									type="button"
									aria-label="Move segment {number} earlier"
									onclick={() => editor.moveSegment(editor.selected, -1)}
									disabled={editor.rendering || editor.selected === 0}
								>
									Earlier
								</button>
								<button
									type="button"
									aria-label="Move segment {number} later"
									onclick={() => editor.moveSegment(editor.selected, 1)}
									disabled={editor.rendering || editor.selected === editor.segments.length - 1}
								>
									Later
								</button>
								<button
									type="button"
									aria-label="Remove segment {number}"
									onclick={removeSegment}
									disabled={editor.rendering}
								>
									Remove
								</button>
							</div>
						</div>
					{/if}
					<RangeSlider
						bind:range={editor.range}
						bind:view
						duration={editor.media.duration}
						{playhead}
						fps={editor.fps}
						{pictures}
						disabled={editor.rendering}
						onscrub={show}
					>
						<Filmstrip {file} media={editor.media} {view} />
					</RangeSlider>
					<ZoomBar bind:view duration={editor.media.duration} range={editor.range} {others} />
				</div>
				<p class="readout" aria-live="polite">
					<span>Start <strong>{formatClipTime(editor.range.start)}</strong></span>
					<span>End <strong>{formatClipTime(editor.range.end)}</strong></span>
					<span>
						Length <strong>{(editor.range.end - editor.range.start).toFixed(1)} s</strong>
					</span>
					{#if editor.segments.length > 1}
						<span>
							In all <strong>{(editor.frameCount / editor.fps).toFixed(1)} s</strong>
						</span>
					{/if}
					<span>Crop <strong>{editor.crop.width} × {editor.crop.height}</strong></span>
					{#if editor.sourceFps}
						<span>Video <strong>{formatFps(editor.sourceFps)} fps</strong></span>
					{:else if measuring}
						<span data-measuring><Spinner />Measuring the video's frame rate…</span>
					{/if}
				</p>
				<div class="view-actions">
					<button
						type="button"
						onclick={() => (previewing ? stopPreview() : startPreview())}
						disabled={editor.rendering}
					>
						{previewing ? 'Stop preview' : 'Preview'}
					</button>
					<button
						type="button"
						onclick={() => (editor.crop = fullFrame(editor.media!))}
						disabled={editor.rendering}
					>
						Reset crop
					</button>
					<button
						type="button"
						onclick={addSegment}
						disabled={editor.rendering}
						title="Another stretch of the video, played after this one"
					>
						Add segment
					</button>
				</div>
			{/if}
		</div>

		{#if editor.media}
			<section class="settings" aria-label="Animation settings">
				<div class="options">
					<label>
						Format
						<select bind:value={editor.format} disabled={editor.rendering} data-formats={asked}>
							{#each FORMAT_ORDER as format (format)}
								<option value={format} disabled={support?.[format] === false}>
									{FORMATS[format].label}{support?.[format] === false
										? ' (not in this browser)'
										: ''}
								</option>
							{/each}
						</select>
					</label>
					{#if spec.lossy}
						<label>
							Quality
							<select bind:value={editor.quality} disabled={editor.rendering}>
								{#each QUALITY_CHOICES as quality (quality)}<option value={quality}>
										{quality}
									</option>{/each}
							</select>
						</label>
					{/if}
					<label>
						Frame rate
						<select bind:value={editor.fps} disabled={editor.rendering}>
							{#each FPS_CHOICES as fps (fps)}<option value={fps}>{fps} fps</option>{/each}
						</select>
					</label>
					<label>
						Width
						<select bind:value={editor.width} disabled={editor.rendering}>
							{#each WIDTH_CHOICES as width (width)}<option value={width}>{width} px</option>{/each}
						</select>
					</label>
				</div>
				<p class="format-note">{spec.label}: {spec.note}</p>
				{#if !editor.even && editor.sourceFps}
					<p class="format-note" data-uneven>
						{editor.fps} fps doesn't step evenly through this video's {formatFps(editor.sourceFps)} fps,
						so motion judders.{smoothRates ? ` Smooth: ${smoothRates} fps.` : ''}
					</p>
				{/if}
			</section>
		{/if}

		{#if editor.result && resultUrl}
			{@const result = editor.result}
			{@const label = FORMATS[result.format].label}
			<!-- It appears below the settings: bring it into view. -->
			<section
				class="result"
				aria-labelledby="result-title"
				{@attach (node) => node.scrollIntoView({ block: 'nearest' })}
			>
				<h3 id="result-title">Your {label}</h3>
				{#if unshowable}
					<p class="note" data-unshowable>
						This browser can't show {label} images. The file is fine: save it, and open it with a browser
						or viewer that can.
					</p>
				{:else}
					<img
						src={resultUrl}
						alt="The animated {label}: {stretches(result.segments)} of the video"
						width={result.width}
						height={result.height}
						decoding="async"
						onerror={() => (unshowable = true)}
					/>
				{/if}
				<p>
					{result.width} × {result.height} px · {result.frames} frames · {result.duration.toFixed(
						1
					)}
					s · {formatBytes(result.blob.size)}
				</p>
				<div class="result-actions">
					<button type="button" class="primary" onclick={save}>Save {label}</button>
					{#if onjoin && kept}
						{@const animation = kept}
						<button type="button" onclick={() => onjoin(animation)}>
							Join with other animated images…
						</button>
					{/if}
				</div>
				{#if onmade}
					<p class="kept">
						Also kept under Animations on the library page until this tab is reloaded or closed:
						save it to keep it.
					</p>
				{/if}
			</section>
		{/if}
	</div>

	{#if editor.media}
		<!-- Always in view, however far the settings scroll. -->
		<footer>
			<div class="make">
				<p id="animate-summary" class="summary">
					{spec.label}: {editor.size.width} × {editor.size.height} px · {editor.frameCount} frames
				</p>
				{#if editor.rendering && editor.progress}
					<progress max={editor.progress.total} value={editor.progress.done}></progress>
					<span role="status">
						{editor.progress.done < editor.progress.total
							? `Taking frame ${editor.progress.done + 1} of ${editor.progress.total}…`
							: `Finishing the ${spec.label}…`}
					</span>
					<button type="button" onclick={() => editor.cancel()}>Cancel</button>
				{:else}
					<button
						type="button"
						class="primary"
						onclick={create}
						disabled={editor.tooLong}
						aria-describedby="animate-summary"
					>
						Create {spec.label}
					</button>
				{/if}
			</div>
			{#if editor.tooLong}
				<p class="note">
					That's more than {MAX_FRAMES} frames: shorten the range or lower the frame rate.
				</p>
			{/if}
			{#if editor.error}<p class="error" role="alert">{editor.error}</p>{/if}
		</footer>
	{/if}
</dialog>

<style>
	dialog {
		width: min(56rem, calc(100vw - 2rem));
		max-width: none;
		max-height: calc(100vh - 2rem);
		max-height: calc(100dvh - 2rem);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface);
		color: var(--text);
		padding: 0;
		overflow: hidden;
		/* The stage's height: room for the time range and settings below it. */
		--stage-height: 42dvh;
	}

	/* Header and footer stay put; what is between them scrolls. */
	dialog[open] {
		display: flex;
		flex-direction: column;
	}

	dialog::backdrop {
		background: rgb(0 0 0 / 0.6);
	}

	header,
	.body,
	footer {
		padding-inline: 1.25rem;
	}

	header {
		flex: none;
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 1rem;
		padding-block: 1rem 0.75rem;
	}

	h2 {
		margin: 0;
		font-size: 1.05rem;
	}

	.source {
		margin: 0.1rem 0 0;
		color: var(--muted);
		font-size: 0.9rem;
		overflow-wrap: anywhere;
	}

	.body {
		flex: 1 1 auto;
		min-height: 0;
		/* Crop handles reach past the stage's edges: never far enough to scroll sideways for. */
		overflow: hidden auto;
		overscroll-behavior: contain;
		/* Room above for the top crop handles, which stand half out of the stage. */
		padding-block: 0.75rem 1rem;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		gap: 1.25rem;
	}

	.view {
		display: grid;
		gap: 0.75rem;
		min-width: 0;
	}

	.view.hidden {
		display: none;
	}

	/* Exactly the video's shape, so the crop's percentages are the picture's. */
	.stage {
		position: relative;
		width: min(100%, calc(var(--stage-height) * var(--aspect)));
		aspect-ratio: var(--aspect);
		margin: 0 auto;
		background: #000;
	}

	video {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		display: block;
	}

	/* Over the black stage until the first picture is in: the video is on its way. */
	.opening {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		margin: 0;
		color: #fff;
		font-size: 0.9rem;
		pointer-events: none;
	}

	/* The time range over its frame timeline, and the zoom under it. */
	.timeline {
		display: grid;
		gap: 0.5rem;
		min-width: 0;
	}

	.settings {
		display: grid;
		gap: 0.75rem;
		min-width: 0;
	}

	.readout,
	.view-actions,
	.make {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
		margin: 0;
	}

	.readout {
		color: var(--muted);
		font-size: 0.9rem;
	}

	.readout strong {
		color: var(--text);
		font-variant-numeric: tabular-nums;
	}

	.view-actions {
		gap: 0.5rem;
	}

	/* The segments, in the order they play, and what can be done with the one being edited. */
	.segments {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}

	.segment-list,
	.segment-actions,
	.result-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}

	.segment {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-variant-numeric: tabular-nums;
	}

	.segment[aria-pressed='true'] {
		border-color: var(--accent);
		box-shadow: inset 0 0 0 1px var(--accent);
	}

	.number {
		min-width: 1.4em;
		padding: 0 0.3em;
		border-radius: 999px;
		background: var(--surface-2);
		font-size: 0.8rem;
		font-weight: 600;
		text-align: center;
	}

	.segment[aria-pressed='true'] .number {
		background: var(--accent);
		color: var(--accent-text);
	}

	/* Label over field, as many to a row as fit. */
	.options {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
		gap: 0.75rem;
	}

	.options label {
		display: grid;
		gap: 0.3rem;
		font-size: 0.9rem;
		color: var(--muted);
	}

	select {
		width: 100%;
		min-height: 2.5rem;
		padding: 0.4rem 0.6rem;
		border-radius: 8px;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
	}

	.format-note {
		margin: 0;
		color: var(--muted);
		font-size: 0.85rem;
	}

	footer {
		flex: none;
		display: grid;
		gap: 0.5rem;
		padding-block: 0.75rem;
		/* Clear of a phone's home indicator. */
		padding-bottom: max(0.75rem, env(safe-area-inset-bottom));
		border-top: 1px solid var(--border);
		background: var(--surface);
	}

	footer p {
		margin: 0;
	}

	.summary {
		flex: 1 1 12rem;
		font-variant-numeric: tabular-nums;
	}

	progress {
		width: 10rem;
	}

	.note {
		margin: 0;
		color: var(--warn);
	}

	.error {
		margin: 0;
		color: var(--danger);
	}

	.result {
		padding-top: 1rem;
		border-top: 1px solid var(--border);
		display: grid;
		justify-items: start;
		gap: 0.5rem;
		min-width: 0;
	}

	.result h3 {
		margin: 0;
		font-size: 1rem;
	}

	.result img {
		max-width: 100%;
		height: auto;
		border-radius: 6px;
		background: repeating-conic-gradient(var(--surface-2) 0 25%, var(--surface) 0 50%) 0 0 / 16px
			16px;
	}

	.result p {
		margin: 0;
		color: var(--muted);
		font-size: 0.9rem;
	}

	.result .kept {
		font-size: 0.85rem;
	}

	/* Phones: the whole screen, the picture and the Create button always in reach. */
	@media (max-width: 40rem), (max-height: 32rem) {
		dialog {
			width: 100%;
			height: 100vh;
			height: 100dvh;
			max-height: none;
			margin: 0;
			border: 0;
			border-radius: 0;
			--stage-height: 40dvh;
		}

		header,
		.body,
		footer {
			padding-inline: max(1rem, env(safe-area-inset-left)) max(1rem, env(safe-area-inset-right));
		}

		header {
			padding-block: 0.75rem 0.5rem;
		}

		.body {
			gap: 1rem;
		}

		.view-actions button {
			flex: 1 1 0;
		}

		.make button {
			flex: 1 1 auto;
		}

		progress {
			flex: 1 1 6rem;
		}
	}

	/*
	 * Phones on their side: the picture beside the settings, with the time range
	 * under it in view — the header a single line, the footer a single row.
	 */
	@media (max-height: 32rem) and (min-aspect-ratio: 4 / 3) {
		dialog {
			--stage-height: calc(100dvh - 16.25rem);
		}

		header {
			align-items: center;
			padding-block: 0.4rem;
		}

		header > div {
			display: flex;
			align-items: baseline;
			gap: 0.75rem;
			min-width: 0;
		}

		h2 {
			flex: none;
		}

		.source {
			margin: 0;
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}

		footer {
			padding-block: 0.4rem;
			padding-bottom: max(0.4rem, env(safe-area-inset-bottom));
		}

		.make button {
			flex: none;
		}

		.body {
			grid-template-columns: minmax(0, 1.4fr) minmax(14rem, 1fr);
			align-items: start;
		}

		.result {
			grid-column: 1 / -1;
		}

		.options {
			grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr));
		}
	}
</style>
