<script lang="ts">
	/**
	 * EntityFormField — the ONE per-field anatomy shared by every form
	 * surface: `EntityFormPage` and `EntityRecordSheet` both mount it
	 * through `EntityFormSurface`. The widget
	 * resolution itself lives in `FormFieldDispatcher`; this component
	 * owns the surrounding anatomy — icon + translated label + priority
	 * tooltip + optional editing badge, the boolean→SwitchField split,
	 * and the controlProps pass-through.
	 *
	 * `inForm` selects the label primitive: formsnap `FormLabel` wires
	 * aria/fs-error styling but requires the FormField context; outside
	 * a superform the plain `Label` renders the same look.
	 *
	 * Audit columns (`column.audited`) are rejected BY CONSTRUCTION: audit
	 * facts are immutable server-owned data — they render as read values
	 * (audit section → `TableCell`), never as form widgets. A placement
	 * or fallback that routes one here is a contract violation and fails
	 * fast instead of silently drawing a dead control.
	 */
	import { untrack } from 'svelte';
	import { t } from '$lib/i18n';
	import {
		FormLabel,
		Label,
		DynamicIcon,
		FormLabelWithPriorityHelp,
		SwitchField,
		Tooltip,
	} from '@primebrick/ui';
	import { ShieldLock, ShieldX } from '@primebrick/ui/vendor/lucide';
	import FieldEditingBadge from '$lib/components/collaboration/FieldEditingBadge.svelte';
	import FormFieldDispatcher from './FormFieldDispatcher.svelte';
	import type { MetaColumn, FormFieldPlacement } from '@primebrick/ui';
	import type { CensusSubjectOption } from './use-census-subject-options.svelte';
	import type { CallableDecl, EmitDecl } from '@primebrick/ui';
	import type { RemoteCheckState } from '@primebrick/ui';

	let {
		column,
		placement,
		columns,
		value = $bindable(),
		record = $bindable(),
		served_record,
		readonly = false,
		disabled = false,
		mode = 'update',
		controlProps,
		inForm = false,
		editingNames,
		emitsOptions,
		callablesOptions,
		targetCallable,
		sourceEmit,
		disabledBadgeValues,
		disabledBadgeReasons,
		service,
		translation_key,
		pending_owner,
		remoteCheck,
	}: {
		column: MetaColumn;
		/** Declared `page_props.form` placement — placeholder_key /
		 *  grid hints. Fallback surfaces (no form declaration) pass
		 *  undefined. */
		placement?: FormFieldPlacement;
		columns: ReadonlyMap<string, MetaColumn>;
		value?: unknown;
		record?: Record<string, unknown>;
		/** The served entity row — merged under `record` for `depends_on`
		 *  gates pivoting on non-form columns (see FormFieldDispatcher). */
		served_record?: Record<string, unknown>;
		/** Placement-level read-only (white-bg readonly chrome) — a field
		 *  locked inside an otherwise-editable form. */
		readonly?: boolean;
		/** Surface-level disabled (muted disabled chrome) — the whole
		 *  surface is non-editable (record sheet without the pencil,
		 *  dependency-gated field). Distinct state from `readonly`. */
		disabled?: boolean;
		/** Lifecycle mode — `immutable` columns are editable ONLY on
		 *  `kind:"create"`; every update/detail surface renders them disabled.
		 *  Fallback surfaces (record sheet) are always 'update'. */
		mode?: 'create' | 'update';
		/** FormControl `props` (id + aria wiring) when inside a superform;
		 *  callers outside one pass `{ id }` so the label `for` still works. */
		controlProps?: Record<string, unknown>;
		/** Inside a formsnap FormField → FormLabel; else plain Label. */
		inForm?: boolean;
		/** Names editing this field right now (collaboration badge). */
		editingNames?: string[];
		emitsOptions?: CensusSubjectOption[];
		callablesOptions?: CensusSubjectOption[];
		targetCallable?: CallableDecl;
		sourceEmit?: EmitDecl;
		disabledBadgeValues?: string[];
		/** Per-value human-language reason (i18n key) for disabled badge options
		 *  — threaded to the control, rendered as a visible hint line. */
		disabledBadgeReasons?: Record<string, string>;
		/** Owning module code — seq-bound controls resolve the module-local
		 *  builtin registry through it (see FormFieldDispatcher). */
		service?: string;
		/** Served entity `translation_key` — scopes `format:"i18n_key"`
		 *  vocabulary + suggestion (see FormFieldDispatcher). */
		translation_key?: string;
		/** Pending-translations queue owner — the entity's API base path;
		 *  powers the i18n_key languages CTA + pending badge. */
		pending_owner?: string;
		/** Async availability-probe state for this field's unique group —
		 *  drilled to the control's trailing status icon. */
		remoteCheck?: RemoteCheckState;
	} = $props();

	// Construction guard — `column` is mount-stable (keyed per col.key in
	// every caller); the audited contract is checked once, at init, so
	// untrack marks the intentional read-once.
	untrack(() => {
		if (column.audited) {
			throw new Error(
				`EntityFormField: audited column "${column.key}" cannot render as a form field — audit values are read-only by contract`,
			);
		}
	});

	const labelFor = $derived(controlProps?.id as string | undefined);

/** write-once freeze — settable while the PERSISTED value is empty,
 *  frozen forever once a value exists. Keys off `served_record` (the
 *  persisted truth), never the live form value: a first write inside an
 *  update surface stays correctable until the save lands. */
const writeOnceFrozen = $derived.by(() => {
	const persisted = served_record?.[column.key];
	return persisted !== undefined && persisted !== null && persisted !== '';
});
/** Disabled state — surface-level non-editability (sheet without the
 *  pencil), `kind`-ed server projections (`calculated`/`virtual` — never
 *  writable by construction), the `immutable` lifecycle frozen after
 *  creation, or the `write_once` lifecycle frozen once the persisted
 *  value exists. Renders the disabled chrome (grey border + muted bg). */
const fieldDisabled = $derived(
	disabled ||
		column.kind !== undefined ||
		column.system_generated === true ||
		(column.immutable === true && mode !== 'create') ||
		(column.write_once === true && mode !== 'create' && writeOnceFrozen),
);
/** Readonly state — collaboration conflict lock: a value-locked field
 *  inside an editable form. Renders the readonly chrome (grey border +
 *  white bg). */
const fieldReadonly = $derived(readonly);

/** Masked secured field (FLE contract): when the actor lacks
 *  `fieldsecurity.<entity>.<column>.read` the wire strips the key from the
 *  served record entirely — never null, never a sentinel. In a
 *  non-editable presentation the widget must never impersonate a blank
 *  field (an empty input reads as "no value", the exact ambiguity the
 *  contract forbids): the shield-lock renders in its place. The rule is
 *  deterministic and permission-free — meta fact (`column.secured`) plus
 *  wire fact (key absent from `served_record`). Create surfaces never mask
 *  (`served_record` is undefined — nothing exists to strip); edit-mode
 *  discipline is piece-8 debt, the write path stays safe by construction
 *  (undefined keys never reach the update payload). */
const fieldMasked = $derived(
	column.secured === true &&
		served_record !== undefined &&
		!(column.key in served_record) &&
		fieldDisabled,
);
/** ERASED vs LOCKED discriminator (M7.1): `anonymized_at` is the write-once
 *  destruction stamp — when the served record carries it, the stripped key
 *  means crypto-shredded (physics, for everyone), never a permission gap. */
const fieldErased = $derived(fieldMasked && served_record?.['anonymized_at'] != null);

	/** SwitchField binds a strict `boolean`; the field value is the
	 *  record's `unknown` (undefined on columns the row never populated).
	 *  This proxy keeps the bindable contract while coercing non-boolean
	 *  record values to `false`. */
	const boolValue = {
		get value() {
			return value === true;
		},
		set value(v: boolean) {
			value = v;
		},
	};
</script>

{#if column.type === 'boolean' || column.pg_type === 'boolean'}
	<!-- Boolean = SwitchField anatomy (control-first, label beside) —
	     the ONLY sanctioned labelled switch; booleans never reach the
	     dispatcher. -->
	<div class="flex items-center gap-2 pb-1 pt-6">
		<SwitchField
			label={$t(column.label_key)}
			tooltip={column.tooltip && column.show_form_tooltip !== false
				? $t(column.tooltip)
				: undefined}
			tooltipTitle={column.tooltip_title ? $t(column.tooltip_title) : undefined}
			tooltipPriority={column.tooltip_priority}
			disabled={fieldDisabled || fieldReadonly}
			bind:checked={boolValue.value}
			{...controlProps}
		/>
		{#if editingNames?.length}
			<FieldEditingBadge names={editingNames} />
		{/if}
	</div>
{:else}
	<div class="flex items-center justify-between gap-2">
		{#if inForm}
			<FormLabel for={labelFor}>
				{#if column.icon}
					<DynamicIcon name={column.icon} size={14} class="inline-block" />
				{/if}
				{$t(column.label_key)}
				{#if column.tooltip && column.show_form_tooltip !== false}
					<FormLabelWithPriorityHelp
						text={$t(column.tooltip)}
						title={column.tooltip_title ? $t(column.tooltip_title) : undefined}
						priority={column.tooltip_priority}
					/>
				{/if}
			</FormLabel>
		{:else}
			<Label for={labelFor}>
				{#if column.icon}
					<DynamicIcon name={column.icon} size={14} class="inline-block" />
				{/if}
				{$t(column.label_key)}
				{#if column.tooltip && column.show_form_tooltip !== false}
					<FormLabelWithPriorityHelp
						text={$t(column.tooltip)}
						title={column.tooltip_title ? $t(column.tooltip_title) : undefined}
						priority={column.tooltip_priority}
					/>
				{/if}
			</Label>
		{/if}
		{#if editingNames?.length}
			<FieldEditingBadge names={editingNames} />
		{/if}
	</div>
	{#if fieldMasked && fieldErased}
		<!-- ERASED (M7.1) — the value was crypto-shredded: shield-x in
		     destructive color for every viewer, never the lock (there is
		     nothing left to permit). -->
		<div class="flex h-9 items-center">
			<Tooltip.Root>
				<Tooltip.Trigger>
					<span
						class="inline-flex items-center"
						data-testid="secured-field-shield-erased"
						data-field-key={column.key}
					>
						<ShieldX class="size-4 shrink-0 text-destructive" />
					</span>
				</Tooltip.Trigger>
				<Tooltip.Content>
					<p>{$t('system.entities.list.erased_field')}</p>
				</Tooltip.Content>
			</Tooltip.Root>
		</div>
	{:else if fieldMasked}
		<!-- Masked secured field — the shield-lock in warning color stands
		     where the widget would be, same contract as the list cell.
		     The field label above stays visible: the user is meant to know
		     the field EXISTS (meta is public), never its value. -->
		<div class="flex h-9 items-center">
			<Tooltip.Root>
				<Tooltip.Trigger>
					<span
						class="inline-flex items-center"
						data-testid="secured-field-shield"
						data-field-key={column.key}
					>
						<ShieldLock class="size-4 shrink-0 text-warning" />
					</span>
				</Tooltip.Trigger>
				<Tooltip.Content>
					<p>{$t('system.entities.list.secured_field')}</p>
				</Tooltip.Content>
			</Tooltip.Root>
		</div>
	{:else}
		<FormFieldDispatcher
			{column}
			{placement}
			{emitsOptions}
			{callablesOptions}
			{targetCallable}
			{sourceEmit}
			{columns}
			{controlProps}
			{disabledBadgeValues}
			{disabledBadgeReasons}
			disabled={fieldDisabled}
			readonly={fieldReadonly}
			{served_record}
			{service}
			{translation_key}
			{pending_owner}
			{remoteCheck}
			bind:value
			bind:record
		/>
	{/if}
{/if}
