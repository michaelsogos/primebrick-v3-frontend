<script lang="ts">
	/**
	 * ShareDialog — the sharing surface of the drive explorer (S-SHARE).
	 * Two ratified journeys in one dialog:
	 *  - grants: exact-match grantee resolution (user/org/team) + rights —
	 *    the write-path over object_grants, gated server-side by the share right
	 *  - links: anonymous capability links — free expiry date (Q4=B),
	 *    burn-after-first-read option, creator list + revoke (Q5=A), copyable
	 *    url + optional Herald delivery (Q7=A)
	 */
	import { Input, Checkbox, ComboSelect } from '@primebrick/ui';
	import { apiFetch } from '$lib/api';
	import { extJsonParse, extJsonStringify } from '$lib/api-ext';
	import type { RFC7807Error } from '$lib/errors/rfc7807';
	import { pushNotification } from '$lib/errors/app-errors';
	import { t } from '$lib/i18n';

	let {
		service,
		target,
		onclose,
	}: {
		service: string;
		target: { uuid: string; name: string };
		onclose: () => void;
	} = $props();

	type GrantRow = {
		uuid: string;
		grantee_type: string;
		grantee_id: string;
		rights: string[];
	};
	type LinkRow = {
		uuid: string;
		expires_at: string;
		burn_after_read: boolean;
		use_count: number;
		revoked_at: string | null;
		consumed_at: string | null;
	};

	let grants = $state<GrantRow[]>([]);
	let links = $state<LinkRow[]>([]);
	// session display map: the resolution is exact-match forward-only by
	// design (no reverse directory) — grants created in this dialog carry
	// the resolved display string; pre-existing rows fall back to the uuid.
	let display_map = $state<Record<string, string>>({});

	let grantee_type = $state<'user' | 'org' | 'team'>('user');
	let grantee_query = $state('');
	let resolved_display = $state<string | null>(null);
	let right_read = $state(true);
	let right_write = $state(false);
	let right_delete = $state(false);
	let right_share = $state(false);
	let granting = $state(false);

	let link_expires = $state('');
	let link_burn = $state(false);
	let link_recipients = $state('');
	let link_creating = $state(false);
	let last_created_url = $state<string | null>(null);

	async function call<T>(action: string, body: Record<string, unknown>): Promise<T | null> {
		const res = await apiFetch(`/svc/${service}/api/v1/actions/${action}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: extJsonStringify(body),
		});
		if (!res.ok) {
			const err = await res.text().then((t) => extJsonParse<RFC7807Error>(t)).catch(() => null);
			pushNotification(err ?? { impact: 'HIGH', message: `${action} failed (${res.status})` });
			return null;
		}
		return extJsonParse<T>(await res.text());
	}

	async function loadAll() {
		const g = await call<{ items: GrantRow[] }>('files_grants', { object_uuid: target.uuid });
		grants = g?.items ?? [];
		const l = await call<{ items: LinkRow[] }>('files_share_links', { object_uuid: target.uuid });
		links = l?.items ?? [];
	}

	$effect(() => {
		void loadAll();
	});

	// live resolution preview — exact-match only, the privacy shape is
	// constructive: no substring search, no directory browsing.
	$effect(() => {
		const q = grantee_query.trim();
		if (!q) {
			resolved_display = null;
			return;
		}
		const handle = setTimeout(async () => {
			const res = await apiFetch(`/api/v1/actions/share_grantee_resolve`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: extJsonStringify({ grantee_type, query: q }),
			});
			if (!res.ok) return;
			const json = extJsonParse<{ resolved: { uuid: string; display: string } | null }>(await res.text());
			resolved_display = json.resolved ? json.resolved.display : null;
		}, 350);
		return () => clearTimeout(handle);
	});

	async function submitGrant() {
		const q = grantee_query.trim();
		if (!q || granting) return;
		granting = true;
		try {
			const res = await apiFetch(`/api/v1/actions/share_grantee_resolve`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: extJsonStringify({ grantee_type, query: q }),
			});
			if (!res.ok) return;
			const json = extJsonParse<{ resolved: { uuid: string; display: string } | null }>(await res.text());
			if (!json.resolved) {
				pushNotification({ impact: 'HIGH', message: $t('avalon.files.share.grantee_not_found') });
				return;
			}
			const rights: string[] = [];
			if (right_read) rights.push('read');
			if (right_write) rights.push('write');
			if (right_delete) rights.push('delete');
			if (right_share) rights.push('share');
			const r = await call('files_grant', {
				object_uuid: target.uuid,
				grantee_type,
				grantee_id: json.resolved.uuid,
				rights,
			});
			if (r) {
				display_map = { ...display_map, [json.resolved.uuid]: json.resolved.display };
				grantee_query = '';
				resolved_display = null;
				await loadAll();
			}
		} finally {
			granting = false;
		}
	}

	async function revokeGrant(grant_uuid: string) {
		const r = await call('files_revoke', { grant_uuid });
		if (r) await loadAll();
	}

	async function createLink() {
		if (link_creating) return;
		if (!link_expires) {
			pushNotification({ impact: 'HIGH', message: $t('avalon.files.share.expiry_required') });
			return;
		}
		link_creating = true;
		try {
			const recipients = link_recipients.split(',').map((x) => x.trim()).filter((x) => x.length > 0);
			const r = await call<{ url: string }>('files_share_link_create', {
				object_uuid: target.uuid,
				expires_at: new Date(link_expires).toISOString(),
				burn_after_read: link_burn,
				...(recipients.length > 0 ? { recipients } : {}),
			});
			if (r?.url) {
				last_created_url = new URL(r.url, window.location.origin).href;
				await loadAll();
			}
		} finally {
			link_creating = false;
		}
	}

	async function revokeLink(link_uuid: string) {
		const r = await call('files_share_link_revoke', { link_uuid });
		if (r) await loadAll();
	}

	async function copyUrl(url: string) {
		try {
			await navigator.clipboard.writeText(url);
		} catch {
			/* clipboard unavailable — the url stays visible for manual copy */
		}
	}

	function granteeLabel(row: GrantRow): string {
		return display_map[row.grantee_id] ?? row.grantee_id;
	}
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40" data-testid="share-dialog">
	<div class="w-[34rem] max-h-[85vh] overflow-y-auto rounded-lg border bg-background p-4 shadow-lg">
		<div class="flex items-center justify-between">
			<h2 class="text-base font-medium">{$t('avalon.files.share.title')} — {target.name}</h2>
			<button type="button" class="px-2 py-1 text-sm rounded hover:bg-muted" data-testid="share-close" onclick={onclose}>✕</button>
		</div>

		<!-- grants section -->
		<div class="mt-4">
			<h3 class="text-sm font-medium text-muted-foreground">{$t('avalon.files.share.grants_section')}</h3>
			<div class="mt-2 flex items-center gap-2">
				<ComboSelect
					mode="single"
					bind:value={grantee_type}
					data-testid="share-grantee-type"
					options={[
						{ value: 'user', label: $t('avalon.files.share.type_user') },
						{ value: 'org', label: $t('avalon.files.share.type_org') },
						{ value: 'team', label: $t('avalon.files.share.type_team') },
					]}
				/>
				<Input
					type="text"
					data-testid="share-grantee-input"
					class="flex-1 px-2 py-1 text-sm rounded border bg-background"
					placeholder={$t('avalon.files.share.grantee_placeholder')}
					bind:value={grantee_query}
				/>
			</div>
			{#if resolved_display}
				<div class="mt-1 px-2 py-1 text-sm rounded border border-dashed text-muted-foreground" data-testid="share-grantee-option">
					{resolved_display}
				</div>
			{/if}
			<div class="mt-2 flex items-center gap-3 text-sm">
				<label class="flex items-center gap-1">
					<Checkbox tone="primary" data-testid="share-right-read" bind:checked={right_read} />
					{$t('avalon.files.share.right_read')}
				</label>
				<label class="flex items-center gap-1">
					<Checkbox tone="primary" data-testid="share-right-write" bind:checked={right_write} />
					{$t('avalon.files.share.right_write')}
				</label>
				<label class="flex items-center gap-1">
					<Checkbox tone="primary" data-testid="share-right-delete" bind:checked={right_delete} />
					{$t('avalon.files.share.right_delete')}
				</label>
				<label class="flex items-center gap-1">
					<Checkbox tone="primary" data-testid="share-right-share" bind:checked={right_share} />
					{$t('avalon.files.share.right_share')}
				</label>
			</div>
			<button
				type="button"
				data-testid="share-grant-submit"
				class="mt-2 px-2 py-1 text-sm rounded border hover:bg-muted disabled:opacity-40"
				disabled={granting || grantee_query.trim().length === 0}
				onclick={submitGrant}
			>
				{$t('avalon.files.share.grant_submit')}
			</button>

			{#if grants.length > 0}
				<div class="mt-3 border-t pt-2">
					{#each grants as row (row.uuid)}
						<div class="flex items-center justify-between py-1 text-sm" data-testid="share-grant-row">
							<span>{granteeLabel(row)} <span class="text-muted-foreground">({row.grantee_type})</span></span>
							<span class="flex items-center gap-2">
								<span class="text-muted-foreground">{row.rights.join(', ')}</span>
								<button type="button" class="px-1 rounded hover:bg-muted" data-testid="share-grant-revoke" onclick={() => revokeGrant(row.uuid)}>✕</button>
							</span>
						</div>
					{/each}
				</div>
			{/if}
		</div>

		<!-- links section -->
		<div class="mt-5 border-t pt-3">
			<h3 class="text-sm font-medium text-muted-foreground">{$t('avalon.files.share.links_section')}</h3>
			<div class="mt-2 flex items-center gap-2 text-sm">
				<label class="flex items-center gap-1">
					{$t('avalon.files.share.expires_at')}
					<Input type="datetime-local" data-testid="share-link-expires" class="px-2 py-1 rounded border bg-background" bind:value={link_expires} />
				</label>
				<label class="flex items-center gap-1">
					<Checkbox tone="primary" data-testid="share-link-burn" bind:checked={link_burn} />
					{$t('avalon.files.share.burn_after_read')}
				</label>
			</div>
			<Input
				type="text"
				data-testid="share-link-recipients"
				class="mt-2 w-full px-2 py-1 text-sm rounded border bg-background"
				placeholder={$t('avalon.files.share.recipients_placeholder')}
				bind:value={link_recipients}
			/>
			<button
				type="button"
				data-testid="share-link-create"
				class="mt-2 px-2 py-1 text-sm rounded border hover:bg-muted disabled:opacity-40"
				disabled={link_creating}
				onclick={createLink}
			>
				{$t('avalon.files.share.link_create')}
			</button>

			{#if last_created_url}
				<div class="mt-2 flex items-center gap-2 rounded border border-dashed px-2 py-1 text-sm" data-testid="share-link-created">
					<span class="truncate flex-1">{last_created_url}</span>
					<button type="button" class="px-1 rounded hover:bg-muted" data-testid="share-link-copy" onclick={() => copyUrl(last_created_url!)}>{$t('avalon.files.share.copy')}</button>
				</div>
			{/if}

			{#if links.length > 0}
				<div class="mt-3 border-t pt-2">
					{#each links as link (link.uuid)}
						<div class="flex items-center justify-between py-1 text-sm" data-testid="share-link-row">
							<span class="text-muted-foreground">
								{$t('avalon.files.share.link_expires_label')} {new Date(link.expires_at).toLocaleDateString()}
								— {$t('avalon.files.share.link_uses_label')} {link.use_count}
								{#if link.burn_after_read}— {$t('avalon.files.share.burn_after_read')}{/if}
							</span>
							{#if !link.revoked_at && !link.consumed_at}
								<button type="button" class="px-1 rounded hover:bg-muted" data-testid="share-link-revoke" onclick={() => revokeLink(link.uuid)}>{$t('avalon.files.share.revoke')}</button>
							{:else}
								<span class="text-muted-foreground">{$t('avalon.files.share.link_inactive')}</span>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</div>
</div>
