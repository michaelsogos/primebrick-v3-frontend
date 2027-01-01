/**
 * useUploadQueue — the browser-side multipart upload engine (R7.2 E5).
 *
 * One queue, one pipeline: every file is sliced into the SERVER-declared
 * part size (multipart-only ratification — the single-shot byte leg is
 * dead). Parts fly through a global concurrency limiter so memory stays
 * constant however large the file and however many the files: the proxy
 * never buffers more than a few parts at a time.
 *
 * Progress honesty: XHR upload events give real within-part progress; the
 * item totals are byte-weighted (parts_done bytes / file size), the queue
 * total is byte-weighted across files — a 2 GB file next to five small
 * ones never lies on a count-based bar.
 *
 * Retry is a fresh session over the same file (the server owns no per-part
 * query surface — restaging the parts is the honest cost, and parts are
 * small); cancel aborts in-flight parts and fires files_upload_abort so
 * the staged bytes die within the hour instead of the day.
 */
import { apiFetch, laneService } from '$lib/api';
import { extJsonParse, extJsonStringify } from '$lib/api-ext';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';

export type UploadItemStatus = 'queued' | 'uploading' | 'completing' | 'done' | 'error' | 'cancelled';

export type UploadItem = {
	id: string;
	name: string;
	size_bytes: number;
	mime: string;
	prefix: string;
	status: UploadItemStatus;
	parts_total: number;
	parts_done: number;
	/** bytes acknowledged in-flight (part progress events included) */
	bytes_sent: number;
	error_key: string | null;
	/** instantaneous smoothed speed for the launcher readout */
	speed_bps: number;
	/** the scan verdict the complete call returned (TIC 2027-01-01): 'invalid'
	 *  means the file was born convicted — format validation failed at ingest
	 *  and the bytes already live in the quarantine bucket. NOT an upload
	 *  error: the pipeline worked exactly as designed, the file is the problem. */
	scan_state: string | null;
};

type InitResponse = {
	upload_id: string;
	part_size_bytes: number;
	/** the server-authored URL template — service-code-correct by
	 *  construction (lane-agnostic), carries the upload_id capability */
	part_upload_url: string;
	expires_at: string;
};

const PART_CONCURRENCY = 4;

let counter = 0;

function newId(): string {
	counter += 1;
	return `${Date.now().toString(36)}-${counter}`;
}

async function call<T>(service: string, action: string, body: Record<string, unknown>): Promise<T> {
	const res = await apiFetch(`/svc/${service}/api/v1/actions/${action}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: extJsonStringify(body),
	});
	if (!res.ok) {
		const err = await res
			.text()
			.then((t) => extJsonParse<{ message?: string; detail?: string }>(t))
			.catch(() => null);
		throw new Error(err?.message ?? err?.detail ?? `${action} failed (${res.status})`);
	}
	return extJsonParse<T>(await res.text());
}

/** one part in flight — XHR because fetch upload-progress events are not a
 *  portable surface; the abort wiring lives on the xhr handle itself */
function uploadPart(
	uploadUrlTemplate: string,
	partNumber: number,
	chunk: Blob,
	onProgress: (loaded: number) => void,
	signal: { aborted: boolean; xhr?: XMLHttpRequest },
): Promise<string> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error('cancelled'));
			return;
		}
		const xhr = new XMLHttpRequest();
		xhr.open('PUT', `${uploadUrlTemplate}&part=${partNumber}`);
		xhr.upload.onprogress = (ev) => {
			if (ev.lengthComputable) onProgress(ev.loaded);
		};
		xhr.onload = () => {
			if (xhr.status >= 200 && xhr.status < 300) {
				try {
					const body = extJsonParse<{ etag?: string }>(xhr.responseText);
					if (body?.etag) {
						resolve(body.etag);
						return;
					}
				} catch {
					// fallthrough — a success without an etag is a machinery violation
				}
				reject(new Error('part response carries no etag'));
			} else {
				reject(new Error(`part ${partNumber} failed (${xhr.status})`));
			}
		};
		xhr.onerror = () => reject(new Error(`part ${partNumber} network error`));
		xhr.onabort = () => reject(new Error('cancelled'));
		signal.xhr = xhr;
		xhr.send(chunk);
	});
}

export function useUploadQueue(moduleName: string, onAllSettled?: (touchedPrefixes: string[]) => void) {
	const service = $derived(laneService(moduleName));

	let items = $state<UploadItem[]>([]);
	// the global part dispatcher — a simple promise chain feeding at most
	// PART_CONCURRENCY part requests at any instant
	let inFlight = 0;

	type PartTask = {
		item: UploadItem;
		file: File;
		upload_id: string;
		upload_url_template: string;
		part_number: number;
		etag_slot: { index: number };
		etags: { part_number: number; etag: string }[];
		signal: { aborted: boolean; xhr?: XMLHttpRequest };
	};
	const pending: Array<() => void> = [];

	function pump(task: PartTask, chunk: Blob, partLoaded: SvelteMap<number, number>) {
		inFlight += 1;
		uploadPart(task.upload_url_template, task.part_number, chunk, (loaded) => {
			partLoaded.set(task.part_number, loaded);
			task.item.bytes_sent = [...partLoaded.values()].reduce((a, b) => a + b, 0);
		}, task.signal)
			.then((etag) => {
				task.etags.push({ part_number: task.part_number, etag });
				task.item.parts_done += 1;
				partLoaded.set(task.part_number, chunk.size);
				task.item.bytes_sent = [...partLoaded.values()].reduce((a, b) => a + b, 0);
			})
			.catch((err) => {
				if (!task.signal.aborted && task.item.status !== 'cancelled') {
					task.item.status = 'error';
					task.item.error_key = err instanceof Error ? err.message : 'upload error';
				}
			})
			.finally(() => {
				inFlight -= 1;
				const next = pending.shift();
				if (next) next();
			});
	}

	function dispatchPart(task: PartTask, chunk: Blob, partLoaded: SvelteMap<number, number>) {
		if (inFlight < PART_CONCURRENCY) {
			pump(task, chunk, partLoaded);
		} else {
			pending.push(() => pump(task, chunk, partLoaded));
		}
	}

	async function runItem(rawItem: UploadItem, file: File) {
		// svelte-5 deep-state discipline: reads through the array yield the
		// reactive proxy — the raw pushed object is NOT the proxy, writes to
		// it are invisible to the UI (measured 2026-12-27: frozen launcher)
		const item = items.find((i) => i.id === rawItem.id) ?? rawItem;
		item.status = 'uploading';
		let init: InitResponse;
		try {
			init = await call<InitResponse>(service, 'files_upload_init', {
				prefix: item.prefix,
				name: item.name,
				mime: item.mime,
				size_bytes: item.size_bytes,
			});
		} catch (err) {
			item.status = 'error';
			item.error_key = err instanceof Error ? err.message : 'init failed';
			settle();
			return;
		}
		const partSize = Number(init.part_size_bytes);
		item.parts_total = Math.max(1, Math.ceil(item.size_bytes / partSize));
		const signal: { aborted: boolean; xhr?: XMLHttpRequest } = { aborted: false };
		abortSignals.set(item.id, signal);
		const etags: { part_number: number; etag: string }[] = [];
		const partLoaded = new SvelteMap<number, number>();
		const startedAt = Date.now();

		const taskBase = { item, file, upload_id: init.upload_id, upload_url_template: init.part_upload_url, etags, signal };
		for (let n = 1; n <= item.parts_total; n++) {
			if (signal.aborted) break;
			const start = (n - 1) * partSize;
			const chunk = file.slice(start, Math.min(start + partSize, file.size));
			dispatchPart({ ...taskBase, part_number: n, etag_slot: { index: n } }, chunk, partLoaded);
		}

		// wait until every part of THIS file resolved (success or failure)
		const target = item.parts_total;
		await new Promise<void>((resolve) => {
			const tick = () => {
				const speedSample = item.bytes_sent / Math.max(1, (Date.now() - startedAt) / 1000);
				item.speed_bps = Number.isFinite(speedSample) ? speedSample : 0;
				// the part pump writes status ASYNCHRONOUSLY (its catch lands
				// after this closure formed) — TS narrowing only sees the
				// synchronous writes, the cast is the honest type boundary
				const status = item.status as UploadItemStatus;
				if (status === 'error' || status === 'cancelled' || signal.aborted || item.parts_done >= target) {
					resolve();
					return;
				}
				setTimeout(tick, 250);
			};
			tick();
		});

		// the pump writes status asynchronously — narrowing only sees the
		// synchronous flow, the read-through-variable is the honest boundary
		const settledStatus = item.status as UploadItemStatus;
		if (settledStatus === 'error' || settledStatus === 'cancelled' || signal.aborted) {
			// the session dies server-side — best effort, never blocks the user
			void call(service, 'files_upload_abort', { upload_id: init.upload_id }).catch(() => undefined);
			settle();
			return;
		}

		item.status = 'completing';
		try {
			const completed = await call<{ object_uuid: string; version_uuid: string; scan_state: string }>(service, 'files_upload_complete', {
				upload_id: init.upload_id,
				parts: etags.sort((a, b) => a.part_number - b.part_number),
			});
			item.status = 'done';
			item.scan_state = completed?.scan_state ?? null;
			item.bytes_sent = item.size_bytes;
		} catch (err) {
			item.status = 'error';
			item.error_key = err instanceof Error ? err.message : 'complete failed';
		}
		settle();
	}

	const abortSignals = new SvelteMap<string, { aborted: boolean; xhr?: XMLHttpRequest }>();

	let settleTimer: ReturnType<typeof setTimeout> | null = null;
	function settle() {
		// the all-settled hook fires once per burst — the listing invalidates
		// exactly when there is nothing left in flight
		if (settleTimer) clearTimeout(settleTimer);
		settleTimer = setTimeout(() => {
			const active = items.some((i) => i.status === 'queued' || i.status === 'uploading' || i.status === 'completing');
			if (!active && onAllSettled) {
				const touched = [...new SvelteSet(items.filter((i) => i.status === 'done').map((i) => i.prefix))];
				if (touched.length > 0) onAllSettled(touched);
			}
		}, 400);
	}

	function enqueue(files: File[] | FileList, prefix: string) {
		for (const file of Array.from(files)) {
			const item: UploadItem = {
				id: newId(),
				name: file.name,
				size_bytes: file.size,
				mime: file.type || 'application/octet-stream',
				prefix,
				status: 'queued',
				scan_state: null,
				parts_total: 0,
				parts_done: 0,
				bytes_sent: 0,
				error_key: null,
				speed_bps: 0,
			};
			items.push(item);
			void runItem(item, file);
		}
	}

	function cancel(id: string) {
		const item = items.find((i) => i.id === id);
		if (!item || item.status === 'done' || item.status === 'cancelled') return;
		item.status = 'cancelled';
		const signal = abortSignals.get(id);
		if (signal) {
			signal.aborted = true;
			signal.xhr?.abort();
		}
	}

	function retry(id: string, file?: File) {
		const item = items.find((i) => i.id === id);
		if (!item || (item.status !== 'error' && item.status !== 'cancelled')) return;
		if (!file) {
			// without the original File handle a re-slice is impossible — the
			// honest surface drops the item and asks for a re-pick
			dismiss(id);
			return;
		}
		item.status = 'queued';
		item.parts_done = 0;
		item.bytes_sent = 0;
		item.error_key = null;
		void runItem(item, file);
	}

	function dismiss(id: string) {
		const idx = items.findIndex((i) => i.id === id);
		if (idx >= 0) items.splice(idx, 1);
	}

	function dismissSettled() {
		// completed rows leave after their moment; errors stay until the user
		// closes them — they never vanish on their own (ratification)
		items = items.filter((i) => i.status !== 'done' && i.status !== 'cancelled');
	}

	const totals = $derived.by(() => {
		const live = items.filter((i) => i.status !== 'cancelled');
		const totalBytes = live.reduce((a, i) => a + i.size_bytes, 0);
		const sentBytes = live.reduce((a, i) => a + Math.min(i.bytes_sent, i.size_bytes), 0);
		const doneCount = live.filter((i) => i.status === 'done').length;
		const activeCount = live.filter((i) => i.status !== 'done').length;
		const speed = live.filter((i) => i.status === 'uploading').reduce((a, i) => a + i.speed_bps, 0);
		return {
			total_bytes: totalBytes,
			sent_bytes: sentBytes,
			percent: totalBytes > 0 ? Math.round((sentBytes / totalBytes) * 1000) / 10 : 0,
			done_count: doneCount,
			active_count: activeCount,
			total_count: live.length,
			speed_bps: speed,
			eta_seconds: speed > 0 ? Math.max(0, (totalBytes - sentBytes) / speed) : null,
			visible: live.length > 0,
		};
	});

	return {
		get items() {
			return items;
		},
		get totals() {
			return totals;
		},
		enqueue,
		cancel,
		retry,
		dismiss,
		dismissSettled,
	};
}
