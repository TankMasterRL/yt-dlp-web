<script lang="ts">
	import { untrack } from 'svelte';
	import { FPS_CHOICES, MAX_FRAMES, formatFps } from '#lib/animate/clip.ts';
	import { workerEncoder, type FormatSupport } from '#lib/animate/client.ts';
	import { readFrames, type ImageFrames } from '#lib/animate/decode.ts';
	import { FORMATS, FORMAT_ORDER, QUALITY_CHOICES } from '#lib/animate/formats.ts';
	import {
		describeAnimation,
		describeParts,
		madeFileName,
		type AnimationGallery,
		type AnimationPart,
		type MadeAnimation
	} from '#lib/animate/gallery.svelte.ts';
	import { AnimationJoiner, type JoinedAnimation } from '#lib/animate/joiner.svelte.ts';
	import { partDuration } from '#lib/animate/join.ts';
	import type { SpawnEncoder } from '#lib/animate/maker.svelte.ts';
	import { IMAGE_FILES } from '#lib/animate/opened.ts';
	import { knownFormats } from '#lib/animate/support.ts';
	import { frameCount, seconds } from '#lib/animate/viewed.ts';
	import { formatBytes } from '#lib/formats.ts';
	import AnimatedImage from './AnimatedImage.svelte';
	import { saveFile } from './save';
	import Spinner from './Spinner.svelte';

	interface Props {
		/** The animations made in this tab: any of them can be a part. */
		gallery: AnimationGallery;
		/** What the join starts with: an animation made here. */
		first?: MadeAnimation | null;
		/** Reads an image's frames (the browser's own decoder). */
		read?: (file: Blob) => Promise<ImageFrames>;
		/** Encoders (the animate worker). */
		spawn?: SpawnEncoder;
		/** Which formats this browser can make. */
		formats?: () => Promise<FormatSupport>;
		/** Each joined animation made, to keep for viewing again once the dialog is closed. */
		onmade?: (animation: JoinedAnimation) => void;
		/** How a file reaches the person (the browser's save dialog, or a download). */
		save?: (file: Blob, name: string) => Promise<void>;
		onclose: () => void;
	}

	let {
		gallery,
		first = null,
		read = readFrames,
		spawn = () => workerEncoder(),
		formats = knownFormats,
		onmade,
		save = saveFile,
		onclose
	}: Props = $props();

	const joiner = new AnimationJoiner(() => spawn());
	let dialog: HTMLDialogElement;
	let fileInput: HTMLInputElement;
	/** The images being read, in turn, before they join the list. */
	let reading = $state<string[]>([]);
	let errors = $state<string[]>([]);
	/** The animation made here chosen to add (null: the newest). */
	let picked = $state<string | null>(null);
	const pick = $derived(gallery.items.find((a) => a.id === picked) ?? gallery.items[0]);
	/** Which formats this browser can make; null until its worker has said. */
	let support = $state<FormatSupport | null>(null);
	/** Whether the worker has said which formats it can make (for tests, as data-formats). */
	let asked = $state<'asking' | 'known' | 'unknown'>('asking');
	const spec = $derived(FORMATS[joiner.format]);
	let open = true;
	let added = 0;
	/** Images are read one after another, so they join the list in the order they were added. */
	let queue: Promise<void> = Promise.resolve();

	$effect(() => {
		dialog.showModal();
		untrack(() => {
			if (first) {
				joiner.format = first.format;
				addMade(first);
			}
			formats().then(
				(known) => {
					support = known;
					asked = 'known';
					if (!known[joiner.format]) joiner.format = 'gif';
				},
				// Without an answer every format stays on offer; making one says what is wrong.
				() => (asked = 'unknown')
			);
		});
		return () => {
			open = false;
			joiner.close();
		};
	});

	/** Reads an image's frames and adds it at the end, after any read before it. */
	function addPart(blob: Blob, name: string, shows: readonly AnimationPart[]) {
		reading = [...reading, name];
		queue = queue.then(async () => {
			try {
				const frames = await read(blob);
				if (!open) return frames.close();
				joiner.add({ id: `part-${++added}`, name, blob, frames, shows });
			} catch (e) {
				if (open) errors = [...errors, `${name} can't be joined: ${(e as Error).message}`];
			} finally {
				reading = reading.slice(1);
			}
		});
	}

	function addMade(made: MadeAnimation) {
		addPart(made.blob, describeAnimation(made), made.parts);
	}

	function addFiles() {
		const files = [...(fileInput.files ?? [])];
		// Picking the same file again must fire `change` again.
		fileInput.value = '';
		errors = [];
		for (const file of files) addPart(file, file.name, [{ kind: 'image', name: file.name }]);
	}

	async function join() {
		const made = await joiner.render();
		if (made) onmade?.(made);
	}

	/** 'part 2', 'parts 2 and 3', 'parts 2, 3 and 5'. */
	function numbered(parts: number[]): string {
		if (parts.length === 1) return `part ${parts[0]}`;
		return `parts ${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
	}
</script>

<dialog bind:this={dialog} {onclose} aria-labelledby="join-title" aria-describedby="join-what">
	<header>
		<div>
			<h2 id="join-title">Join animated images</h2>
			<p id="join-what" class="what">They play one after another, as one animation.</p>
		</div>
		<button type="button" onclick={() => dialog.close()} aria-label="Close the joiner">
			Close
		</button>
	</header>

	<div class="body">
		<section class="parts" aria-label="Parts">
			{#if joiner.parts.length}
				<ol aria-label="Parts, in the order they play">
					{#each joiner.parts as part, i (part.id)}
						{@const number = i + 1}
						<li>
							<div class="thumb">
								<AnimatedImage
									blob={part.blob}
									alt=""
									width={part.frames.width}
									height={part.frames.height}
								>
									{#snippet unshowable()}
										<span class="placeholder">Can't show it here</span>
									{/snippet}
								</AnimatedImage>
							</div>
							<div class="about">
								<span class="name"><span class="number">{number}</span>{part.name}</span>
								<span>
									{part.frames.width} × {part.frames.height} px · {frameCount(
										part.frames.durations.length
									)} · {seconds(partDuration(part.frames))}
								</span>
							</div>
							<div class="actions">
								<button
									type="button"
									aria-label="Move part {number} earlier"
									onclick={() => joiner.move(part.id, -1)}
									disabled={joiner.rendering || i === 0}
								>
									Earlier
								</button>
								<button
									type="button"
									aria-label="Move part {number} later"
									onclick={() => joiner.move(part.id, 1)}
									disabled={joiner.rendering || i === joiner.parts.length - 1}
								>
									Later
								</button>
								<button
									type="button"
									aria-label="Remove part {number}"
									onclick={() => joiner.remove(part.id)}
									disabled={joiner.rendering}
								>
									Remove
								</button>
							</div>
						</li>
					{/each}
				</ol>
			{:else if !reading.length}
				<p class="hint">
					Add animations made in this tab, or animated images from this device: they play one after
					another, in the order listed.
				</p>
			{/if}
			{#if reading.length}
				<p class="hint" role="status"><Spinner />Reading {reading[0]}…</p>
			{/if}
			{#each errors as error, i (i)}<p class="error" role="alert">{error}</p>{/each}

			<div class="add">
				{#if pick}
					<label class="made">
						Made in this tab
						<select
							value={pick.id}
							onchange={(e) => (picked = e.currentTarget.value)}
							disabled={joiner.rendering}
						>
							{#each gallery.items as made (made.id)}
								<option value={made.id}>{describeAnimation(made)}</option>
							{/each}
						</select>
					</label>
					<button type="button" onclick={() => addMade(pick)} disabled={joiner.rendering}>
						Add animation
					</button>
				{/if}
				<button type="button" onclick={() => fileInput.click()} disabled={joiner.rendering}>
					Add images from this device…
				</button>
				<input
					bind:this={fileInput}
					type="file"
					accept={IMAGE_FILES}
					multiple
					hidden
					aria-label="Animated images to join"
					onchange={addFiles}
				/>
			</div>
		</section>

		{#if joiner.parts.length}
			<section class="settings" aria-label="Joined animation settings">
				<div class="options">
					<label>
						Format
						<select bind:value={joiner.format} disabled={joiner.rendering} data-formats={asked}>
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
							<select bind:value={joiner.quality} disabled={joiner.rendering}>
								{#each QUALITY_CHOICES as quality (quality)}<option value={quality}>
										{quality}
									</option>{/each}
							</select>
						</label>
					{/if}
					<label>
						Frame rate
						<select bind:value={joiner.fps} disabled={joiner.rendering}>
							{#each FPS_CHOICES as fps (fps)}<option value={fps}>{fps} fps</option>{/each}
						</select>
					</label>
					<label>
						Width
						<select bind:value={joiner.width} disabled={joiner.rendering}>
							{#each joiner.widths as width (width)}<option value={width}>{width} px</option>{/each}
						</select>
					</label>
				</div>
				<p class="note-line">{spec.label}: {spec.note}</p>
				{#if joiner.fitted.length}
					<p class="note-line" data-fitted>
						The first part sets the shape: {numbered(joiner.fitted)}
						{joiner.fitted.length === 1 ? 'is' : 'are'} fitted into {joiner.size.width} × {joiner
							.size.height} px, on black.
					</p>
				{/if}
				{#if joiner.uneven.length}
					<p class="note-line" data-uneven>
						At {joiner.fps} fps, the frames of {numbered(joiner.uneven)}
						({joiner.uneven.map((n) => `${formatFps(joiner.rates[n - 1])} fps`).join(', ')}) aren't
						all shown as long, so motion judders.
					</p>
				{/if}
			</section>
		{/if}

		{#if joiner.result}
			{@const result = joiner.result}
			{@const label = FORMATS[result.format].label}
			<!-- It appears below the settings: bring it into view. -->
			<section
				class="result"
				aria-labelledby="joined-title"
				{@attach (node) => node.scrollIntoView({ block: 'nearest' })}
			>
				<h3 id="joined-title">Your joined {label}</h3>
				<AnimatedImage
					blob={result.blob}
					alt="The animated {label}: {describeParts(result.shows)}"
					width={result.width}
					height={result.height}
				>
					{#snippet unshowable()}
						<p class="note" data-unshowable>
							This browser can't show {label} images. The file is fine: save it, and open it with a browser
							or viewer that can.
						</p>
					{/snippet}
				</AnimatedImage>
				<p>
					{result.width} × {result.height} px · {frameCount(result.frames)} · {seconds(
						result.duration
					)} · {formatBytes(result.blob.size)}
				</p>
				<button
					type="button"
					class="primary"
					onclick={() =>
						save(result.blob, madeFileName({ parts: result.shows, format: result.format }))}
				>
					Save {label}
				</button>
				{#if onmade}
					<p class="kept">
						Also kept under Animations on the library page until this tab is reloaded or closed:
						save it to keep it.
					</p>
				{/if}
			</section>
		{/if}
	</div>

	<!-- Always in view, however far the parts scroll. -->
	<footer>
		<div class="make">
			<p id="join-summary" class="summary">
				{#if joiner.parts.length}
					{spec.label}: {joiner.size.width} × {joiner.size.height} px · {frameCount(
						joiner.frameCount
					)} · {seconds(joiner.frameCount / joiner.fps)}
				{:else}
					Nothing to join yet
				{/if}
			</p>
			{#if joiner.rendering && joiner.progress}
				<progress max={joiner.progress.total} value={joiner.progress.done}></progress>
				<span role="status">
					{joiner.progress.done < joiner.progress.total
						? `Taking frame ${joiner.progress.done + 1} of ${joiner.progress.total}…`
						: `Finishing the ${spec.label}…`}
				</span>
				<button type="button" onclick={() => joiner.cancel()}>Cancel</button>
			{:else}
				<button
					type="button"
					class="primary"
					onclick={join}
					disabled={!joiner.ready || reading.length > 0}
					aria-describedby="join-summary"
				>
					Join as {spec.label}
				</button>
			{/if}
		</div>
		{#if joiner.parts.length === 1 && !reading.length}
			<p class="hint">Add another to join with it.</p>
		{/if}
		{#if joiner.tooLong}
			<p class="note">
				That's more than {MAX_FRAMES} frames: lower the frame rate, or join fewer.
			</p>
		{/if}
		{#if joiner.error}<p class="error" role="alert">{joiner.error}</p>{/if}
	</footer>
</dialog>

<style>
	dialog {
		width: min(48rem, calc(100vw - 2rem));
		max-width: none;
		max-height: calc(100vh - 2rem);
		max-height: calc(100dvh - 2rem);
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface);
		color: var(--text);
		padding: 0;
		overflow: hidden;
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

	.what,
	.hint {
		margin: 0.1rem 0 0;
		color: var(--muted);
		font-size: 0.9rem;
	}

	.body {
		flex: 1 1 auto;
		min-height: 0;
		overflow: hidden auto;
		overscroll-behavior: contain;
		padding-block: 0.25rem 1rem;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		gap: 1.25rem;
	}

	.parts,
	.settings {
		display: grid;
		gap: 0.75rem;
		min-width: 0;
	}

	ol {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.5rem;
	}

	/* A row: the image playing, what it is, and where it goes. */
	li {
		display: grid;
		grid-template-columns: 6rem minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.75rem;
		padding: 0.5rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--bg);
	}

	.thumb {
		aspect-ratio: 16 / 9;
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border-radius: 6px;
		background: #000;
	}

	.thumb :global(img) {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}

	/* No looping pictures for those who keep motion down. */
	@media (prefers-reduced-motion: reduce) {
		.thumb :global(img) {
			visibility: hidden;
		}
	}

	.placeholder {
		padding: 0.25rem;
		color: #fff;
		font-size: 0.75rem;
		text-align: center;
	}

	.about {
		display: grid;
		gap: 0.1rem;
		min-width: 0;
		color: var(--muted);
		font-size: 0.85rem;
		font-variant-numeric: tabular-nums;
	}

	.name {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
		color: var(--text);
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.number {
		flex: none;
		min-width: 1.4em;
		padding: 0 0.3em;
		border-radius: 999px;
		background: var(--surface-2);
		font-size: 0.8rem;
		text-align: center;
	}

	.actions,
	.add,
	.make {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
	}

	.add {
		align-items: flex-end;
		gap: 0.5rem;
	}

	.made {
		display: grid;
		gap: 0.3rem;
		flex: 1 1 16rem;
		min-width: 0;
		font-size: 0.9rem;
		color: var(--muted);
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

	.note-line {
		margin: 0;
		color: var(--muted);
		font-size: 0.85rem;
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

	.result :global(img) {
		max-width: 100%;
		height: auto;
		border-radius: 6px;
	}

	.result p {
		margin: 0;
		color: var(--muted);
		font-size: 0.9rem;
	}

	.result .kept {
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

	.make {
		gap: 0.5rem 1rem;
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

	/* Phones: the whole screen. */
	@media (max-width: 40rem), (max-height: 32rem) {
		dialog {
			width: 100%;
			height: 100vh;
			height: 100dvh;
			max-height: none;
			margin: 0;
			border: 0;
			border-radius: 0;
		}

		header,
		.body,
		footer {
			padding-inline: max(1rem, env(safe-area-inset-left)) max(1rem, env(safe-area-inset-right));
		}

		li {
			grid-template-columns: 5rem minmax(0, 1fr);
		}

		.actions {
			grid-column: 1 / -1;
		}

		.actions button {
			flex: 1 1 0;
		}

		.make button {
			flex: 1 1 auto;
		}

		progress {
			flex: 1 1 6rem;
		}
	}
</style>
