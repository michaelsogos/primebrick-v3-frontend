<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('FormFieldDispatcher');
	import { untrack } from 'svelte';
	/**
	 * FormFieldDispatcher — the entity-form twin of `ConfigValueInput`:
	 * selects the CONTROL for one declared field from the served column
	 * metadata (`format` first, then `type`, then `pg_type` fallback; the
	 * column also owns `widget`/`options_source`/`allow_create` — the
	 * semantic input contract every surface shares) plus the page-domain
	 * placement policy (`readonly`, `placeholder_key`).
	 *
	 * Rendered inside a `FormField` wrapper by EntityFormPage — this
	 * component emits only the control itself; label/constraints/errors are
	 * the wrapper's job.
	 *
	 * `surface: "filter"` re-uses the SAME resolution for the filters
	 * sheet — one control contract, two surface maps: multi-select variants
	 * where the filter feeds IN semantics (badge/subject/entity-ref), a
	 * boolean tri-state (any/true/false), and editor-only widgets
	 * (payload_map/json editors, schedule builder, sequence authoring)
	 * degrade to plain text (a filter needs a value to match, not an
	 * authoring surface). VALUE controls never degrade: the revive
	 * composites emit exactly the canonical varchar the criterion matches,
	 * the i18n-key pick filters through the same governed vocabulary
	 * (single-pick, no create — user-ratified 2026-11-26).
	 */
	import type {
		CallableDecl,
		EmitDecl,
		FormFieldPlacement,
		MetaColumn,
		PayloadOptionsSource,
		SequenceDirective,
	} from '@primebrick/ui';
	import { toDisplayString, numericKindOf, uomUnitSymbol, UNIT_CATEGORIES, languageOptions, type MetaColumnUomKind, isEntityBackedOptionsSource, fetchVocabRows, deriveVocabOptions } from '@primebrick/ui';
	import type { NumericUomSpec } from '@primebrick/ui';
	import type { Decimal } from '@primebrick/ui';
	import { currencySymbol } from '$lib/currency';
	import {
		TextInput,
		ComboSelect,
		JsonValueEditor,
		PayloadMapEditor,
		ScheduleSpecInput,
		ReviveIntervalInput,
		SequenceInput,
		SequencePatternInput,
		DateWheelPicker,
		Button,
		ButtonGroup,
	} from '@primebrick/ui';
	import { Textarea } from '@primebrick/ui';
	import { NumericInput } from '@primebrick/ui';
	import { EmailInput } from '$lib/components/ui/email-input';
	import { UrlInput } from '$lib/components/ui/url-input';
	import { PhoneInput } from '$lib/components/ui/phone-input';
	import { ColorSelector } from '$lib/components/ui/color-selector';
	import { MetaAvatar } from '$lib/components/ui/avatar-preview';
	import { t, dict } from '$lib/i18n';
	import { i18nKeyOptions, coerceI18nKeyChange, I18N_KEY_OPTION_ICON, I18N_KEY_OPTION_COLOR } from '$lib/i18n/i18n-key-options';
	import { i18nKeySuggestionFor, slugifyKey } from '$lib/i18n/dict-suggestion';
	import { UI_LANGS } from '$lib/i18n/languages';
	import { uiLang } from '$lib/i18n/store.svelte';
	import { shellNav } from '$lib/shell/modules-shell.svelte';
	import { resolveEntityPluralKey } from '$lib/shell/entity-icon';
	import { apiFetch } from '$lib/api';
	import { openSheet } from '$lib/shell/sheets/sheet-manager.svelte';
	import { Badge } from '@primebrick/ui';
	import { getPendingTranslation } from '$lib/i18n/pending-translations.svelte';
	import { useEntityRefOptions } from './use-entity-ref-options.svelte';
	import { useAuditActorOptions } from './use-audit-actor-options.svelte';
	import { useActiveRoles } from '$lib/composables/useActiveRoles.svelte';
	import { usePivotRow } from './use-pivot-row.svelte';
	import {
		depControlFormat,
		depDisabled,
		depOptionsFilter,
		depPivotSignature,
		depPivotValue,
		depResetsOnPivotChange,
	} from './depends-on';
	import { ruleJsonCompletions } from './rule-schema-completions';
	import RuleFilterEditor from './RuleFilterEditor.svelte';
	import { CircleCheck, CircleX } from '@primebrick/ui/vendor/lucide';
	import { getPinnedIanaTimeZones, getPrioritizedIanaTimeZones, getResolvedIanaTimeZone } from '@primebrick/ui';
	import { calendarDateToUtcIso, isoToCalendarDate } from './date-wire';
	import type { CalendarDate, CalendarDateTime } from '@internationalized/date';
	import { extJsonParse } from '$lib/api-ext';

	interface Props {
		column: MetaColumn;
		/** Page-domain form placement — absent on the filter surface. */
		placement?: FormFieldPlacement;
		/** `form` (default) renders the editing control; `filter` renders the
		 *  match-value control from the same column contract. */
		surface?: 'form' | 'filter';
		value: unknown;
		/** Explicit placeholder — the filter surface has no placement to read
		 *  `placeholder_key` from. Form surfaces keep placement resolution. */
		placeholder?: string;
		/** Census-derived option vocabulary — `options_source:"census.emits"`
		 *  (pre-resolved `{value, label, _desc, _sub, _icon, _icon_color}` for
		 *  the 3-line `display="detailed"` event anatomy: translated display
		 *  name, italic description, raw subject, left icon). */
		emitsOptions?: {
			value: string;
			label: string;
			_desc: string;
			_sub: string;
			_icon: string;
			_icon_color: string;
		}[];
		/** Same option anatomy for `options_source:"census.callables"` — the
		 *  governed LISTEN subjects a rule may invoke. Catalog-only. */
		callablesOptions?: {
			value: string;
			label: string;
			_desc: string;
			_sub: string;
			_icon: string;
			_icon_color: string;
		}[];
		/** Decls resolved by the page for the current form values — the
		 *  `payload_map` control needs the target callable's request schema
		 *  (and its `permissions` for the warn strip), the path picker needs
		 *  the source event's payload schema. */
		targetCallable?: CallableDecl;
		sourceEmit?: EmitDecl;
		/** FormControl-provided props (`id`, `aria-invalid`, `aria-describedby`)
		 *  — spread onto the rendered control so label/error wiring works. */
		controlProps?: Record<string, unknown>;
		/** Badge-option values the page disables live (closed-vocab option
		 *  policy — e.g. `user` when a trigger has no event source). */
		disabledBadgeValues?: string[];
		/** Per-value human-language reason WHY a badge option is disabled —
		 *  i18n keys, translated here via $t exactly like the badge labels and
		 *  rendered by the control as a visible hint line under the greyed
		 *  option (never a silent grey, never wire jargon). */
		disabledBadgeReasons?: Record<string, string>;
		/** Placement-level read-only — white-bg readonly chrome. */
		readonly?: boolean;
		/** Surface/dependency-level disabled — muted disabled chrome. */
		disabled?: boolean;
		/** Bindable IANA timezone for the `date` filter control — the panel
		 *  converts CalendarDate→UTC at apply time using the picker's tz. */
		timezone?: string;
		/** The entity being filtered — required on the filter surface for
		 *  `options_source:"audit.actors"` columns (the vocabulary is the
		 *  entity's own audit writers, fetched from `{entity}/audit-actors`). */
		filterEntity?: string;
		/** The whole form data record — a numeric column's `uom.field` sibling
		 *  (the persisted currency/UoM code) is read and written through it.
		 *  Filter surfaces have no record: uom renders display-only there. */
		record?: Record<string, unknown>;
		/** The served entity row (detail/update surfaces) — merged UNDER
		 *  `record` for `depends_on` gates so a NON-form physical column
		 *  (e.g. `system_key`, which never enters `page_props.form`) still
		 *  drives `disabled_when`. `record` wins on shared keys: the live
		 *  edit is the truth for form-field pivots. */
		served_record?: Record<string, unknown>;
		/** Sibling column map for `depends_on` resolution — the form page
		 *  owns the served `meta.columns`. Absent on the filter surface:
		 *  the edge is form-scope by contract and filter columns never
		 *  declare it. */
		columns?: ReadonlyMap<string, MetaColumn>;
		/** The OWNING module code (`crm`) — the builtin `sequence` registry
		 *  is module-local, so `format:"sequence"` widgets resolve their
		 *  option vocabulary + forecast through `/svc/<code>` explicitly
		 *  (the census map is ambiguous for builtin entities — same
		 *  reason `entityApiBase` takes the explicit override). */
		service?: string;
		/** The entity's `translation_key` from served meta — scopes the
		 *  `format:"i18n_key"` vocabulary to `*.entities.<tk>.rows.*` and
		 *  derives the `custom.entities.<tk>.rows.<slug>` suggestion.
		 *  Absent (fallback surfaces) → the broader `.entities.` family. */
		translation_key?: string;
		/** The pending-translations queue owner (the entity's API base
		 *  path) — the languages CTA + pending-badge of `i18n_key`
		 *  controls read it; absent → badge hidden, CTA still opens. */
		pending_owner?: string;
		/** Async availability-probe state (unique-group `check-exists`) —
		 *  drilled to the text control's trailing status icon. */
		remoteCheck?: import('@primebrick/ui').RemoteCheckState;
	}

	let {
		column,
		placement,
		surface = 'form',
		value = $bindable(),
		placeholder: placeholderProp,
		emitsOptions = [],
		callablesOptions = [],
		targetCallable,
		sourceEmit,
		controlProps,
		disabledBadgeValues,
		disabledBadgeReasons,
		readonly = false,
		disabled = false,
		timezone = $bindable(),
		filterEntity,
		record = $bindable(),
		served_record,
		columns,
		service,
		translation_key,
		pending_owner,
		remoteCheck,
	}: Props = $props();

	const control = $derived(
		surface === 'filter' ? resolveFilterControl() : resolveFormControl(),
	);

	/** Filter-surface placeholder defaults — the hint serves the ACTION:
	 *  picker controls say "select", free-value controls say "filter
	 *  value". `filterPlaceholder` ("No filter applied") was state copy
	 *  rendered as an input hint — wrong on every control. */
	function defaultFilterPlaceholder(ctl: string): string | undefined {
		if (ctl === 'boolean_tristate') return undefined;
		if (
			ctl === 'text' ||
			ctl === 'textarea' ||
			ctl === 'number' ||
			ctl === 'email' ||
			ctl === 'url' ||
			ctl === 'phone'
		)
			return $t('system.entities.list.filter_value_hint');
		return $t('system.entities.list.select_value');
	}
	const placeholder = $derived(
		placeholderProp ??
			(placement?.placeholder_key ? $t(placement.placeholder_key) : undefined) ??
			(surface === 'filter' ? defaultFilterPlaceholder(control) : undefined),
	);

	/**
	 * The control registry is CLOSED per surface — same enforcement
	 * posture as `validators` in build-entity-form-schema: a widget/control
	 * key that resolves to no template branch throws at construction
	 * instead of silently falling back to TextInput (silent drift was the
	 * source_subject/bare-Switch failure mode). Boolean columns never
	 * reach the form dispatcher — EntityFormPage renders them as
	 * SwitchField; on the filter surface they map to `boolean_tristate`.
	 */
	const FORM_CONTROLS = new Set([
		'schedule_spec',
		'revive_interval',
		'revive_offset',
		'json',
		'rule_filter',
		'subject_combo',
		'role_multi',
		'payload_map',
		'badge',
		// badge+jsonb — the closed-vocabulary array editor (value SET):
		// same ComboSelect-multi template the filter surface owns.
		'badge_multi',
		'textarea',
		'number',
		'email',
		'url',
		'phone',
		'entity_ref',
		'entity_vocab',
		'color',
		'date',
		'text',
		'avatar',
		'sequence',
		'sequence_pattern',
		'iana_tz',
		'i18n_key',
		'lang',
	]);

	/** Filter-surface map — the DIFFERENCES from form (everything else is
	 *  identical): multi variants feed IN semantics, booleans gain the
	 *  "don't care" state, date columns get the real picker, `ref` columns
	 *  get the paged entity combobox, audit actors the governed
	 *  multi-select over the table's own writers. */
	const FILTER_CONTROLS = new Set([
		'date',
		'badge_multi',
		'subject_combo_multi',
		'boolean_tristate',
		'entity_ref',
		'entity_vocab_multi',
		'actor_multi',
		'textarea',
		'number',
		'email',
		'url',
		'phone',
		'text',
		'iana_tz_multi',
		'lang_multi',
		'revive_interval',
		'revive_offset',
		'i18n_key_filter',
	]);

	function resolveFormControl(): string {
		if (column.type === 'boolean' || column.pg_type === 'boolean') {
			throw new Error(
				`[FormFieldDispatcher] "${column.key}" is boolean — booleans render via SwitchField in EntityFormPage, never through the dispatcher.`,
			);
		}
		const resolved =
			column.widget ??
			(column.type === 'ref' && column.ref?.entity
				? 'entity_ref'
				: deriveControl(depFormat));
		if (!FORM_CONTROLS.has(resolved)) {
			throw new Error(
				`[FormFieldDispatcher] unknown control "${resolved}" for "${column.key}" — register it in FORM_CONTROLS + add a template branch.`,
			);
		}
		return resolved;
	}

	/**
	 * Filter-surface resolution — `widget` is an EDITOR override and does
	 * not apply (a `payload_map`/json/schedule_spec column filters as
	 * contains-text); a `type`/`format` combo with no filter mapping throws
	 * — same closed posture as the form surface.
	 */
	function resolveFilterControl(): string {
		if (column.type === 'boolean' || column.pg_type === 'boolean') return 'boolean_tristate';
		if (column.type === 'badge') return 'badge_multi';
		// Authored `options_source` wins over the structural type — an
		// audit actor column declared type:"ref" still filters through the
		// entity's own audit-writers vocabulary, never a paged entity combo.
		if (column.options_source === 'audit.actors') return 'actor_multi';
		if (isEntityBackedOptionsSource(column.options_source)) return 'entity_vocab_multi';
		if (column.type === 'ref' && column.ref?.entity) return 'entity_ref';
		if (column.type === 'ref_count') return 'number';
		if (
			column.type === 'date' ||
			column.type === 'datetime' ||
			column.format === 'date' ||
			column.format === 'datetime'
		)
			return 'date';
		if (
			column.options_source === 'census.emits' ||
			column.options_source === 'census.callables'
		)
			return 'subject_combo_multi';
		if (column.options_source === 'iana.tzones') return 'iana_tz_multi';
		// Avatar columns filter as contains-text on the stored initials —
		// the preview renderer is a form/list surface, never a filter control.
		if (column.type === 'avatar') return 'text';
		// The revive composites are VALUE controls, not editors: the canonical
		// `'N unit'`/`'at|until <ISO>'` varchar they emit IS the stored wire
		// format the criterion matches — the same control serves both surfaces
		// (user-ratified 2026-11-26; the earlier degrade was drift, never a
		// sanctioned decision).
		if (column.format === 'revive_interval') return 'revive_interval';
		if (column.format === 'revive_offset') return 'revive_offset';
		// `i18n_key` — the filter variant is the same governed vocabulary
		// pick, minus the form-only machinery: no create (a criterion
		// references EXISTING keys), no `custom.*` suggestion seeding (no
		// record context), no languages CTA.
		if (column.format === 'i18n_key') return 'i18n_key_filter';
		// `lang` — the same closed language vocabulary, IN semantics.
		if (column.format === 'lang') return 'lang_multi';
		const resolved = deriveControl();
		if (resolved === 'subject_combo' || resolved === 'json' || resolved === 'rule_filter' || resolved === 'payload_map' || resolved === 'schedule_spec' || resolved === 'sequence' || resolved === 'sequence_pattern')
			return 'text';
		if (FILTER_CONTROLS.has(resolved)) return resolved;
		throw new Error(
			`[FormFieldDispatcher] "${column.key}" resolves "${resolved}" — no filter-surface control; add it to FILTER_CONTROLS + a template branch.`,
		);
	}

	/** `formatOverride` — the `depends_on.control_prop` resolution: the
	 *  pivot row's prop substitutes `column.format` for control selection
	 *  (a `value_kind:"phone"` dict row renders PhoneInput). */
	function deriveControl(formatOverride?: string): string {
		const format = formatOverride ?? column.format;
		// Authored `options_source` wins over the structural type — a jsonb
		// `roles` array still renders the roles multi-combo, never the JSON
		// editor (same precedence `resolveFilterControl` already declares).
		// The entity-backed object shape is the client-dictionary vocabulary:
		// distinct source-column values, client-complete, cascade-scoped by
		// `depends_on` exactly like every other dependent field.
		if (isEntityBackedOptionsSource(column.options_source)) return 'entity_vocab';
		if (column.options_source === 'system.roles') return 'role_multi';
		// `iana.tzones` — the client-side IANA vocabulary (closed; the same
		// `Intl.supportedValuesOf("timeZone")` list the date dropper feeds).
		if (column.options_source === 'iana.tzones') return 'iana_tz';
		// `type:"avatar"` — preview renderer, not an input (initials from the
		// column value, color from the `avatar.color_field` sibling).
		if (column.type === 'avatar') return 'avatar';
		if (format === 'schedule_spec') return 'schedule_spec';
		if (format === 'revive_interval') return 'revive_interval';
		if (format === 'revive_offset') return 'revive_offset';
		if (format === 'sequence') return 'sequence';
		if (format === 'sequence_pattern') return 'sequence_pattern';
		if (format === 'i18n_key') return 'i18n_key';
		if (format === 'lang') return 'lang';
		// `rule_filter` wins over the jsonb fallback — a RuleFilter[]
		// column renders the guided composer, never raw JSON first.
		if (format === 'rule_filter') return 'rule_filter';
		// A declared badge vocabulary wins over the jsonb fallback — the
		// value is a CLOSED set, never raw JSON: jsonb-array storage renders
		// the multi-combo (s3_credential permissions first consumer), scalar
		// storage the single pick. Same precedence `options_source` owns.
		if (column.type === 'badge' && column.badge?.values)
			return column.pg_type === 'jsonb' ? 'badge_multi' : 'badge';
		if (format === 'json' || column.pg_type === 'jsonb' || column.pg_type === 'json') return 'json';
		if (format === 'nats_subject') {
			return column.options_source === 'census.emits' ||
				column.options_source === 'census.callables'
				? 'subject_combo'
				: 'text';
		}
		if (format === 'textarea' || column.type === 'textarea') return 'textarea';
		// Numeric control — the shared `numericKindOf` contract: number/money
		// formats, `type:"number"`/`ref_count`, and every numeric pg_type.
		if (numericKindOf(column) !== null) return 'number';
		if (format === 'email') return 'email';
		if (format === 'url') return 'url';
		if (format === 'phone') return 'phone';
		if (format === 'color_hex' || column.type === 'color') return 'color';
		if (
			column.type === 'date' ||
			column.type === 'datetime' ||
			format === 'date' ||
			format === 'datetime' ||
			format === 'time'
		)
			return 'date';
		// Badge columns whose physical storage is a jsonb array carry a VALUE
		// SET, not one value — the multi-combo composer (same badgeOptions the
		// single badge and the filter surface already share), never the JSON
		// editor: a closed vocabulary never edits as raw text (roles/iana/lang
		// precedents). First consumer: s3_credential permissions.
		if (column.type === 'badge') return column.pg_type === 'jsonb' ? 'badge_multi' : 'badge';
		return 'text';
	}

	/**
	 * Badge columns render the canonical `display="badge"` ComboSelect —
	 * the meta carries per-value `label_key`/`label_text`/`color`; the raw
	 * key list is never a valid option surface (it drops colors AND i18n).
	 */
	const badgeOptions = $derived(
		column.type === 'badge' && column.badge?.values
			? Object.entries(column.badge.values).map(([value, v]) => ({
					value,
					label: v.label_text ?? (v.label_key ? $t(v.label_key) : value),
					color: v.color,
					...(disabledBadgeReasons?.[value] ? { disabled_reason: $t(disabledBadgeReasons[value]) } : {}),
				}))
			: [],
	);
	const stringValue = {
		get value(): string {
			return typeof value === 'string' ? value : value == null ? '' : toDisplayString(value);
		},
		set value(v: string) {
			value = v;
		},
	};
	/** seq-bound slot — `unknown` (the form's wire value) narrowed to the
	 *  directive union: '' / undefined pass through, objects are directive
	 *  literals by construction (the widget is the only writer). */
	const seqValue = {
		get value(): SequenceDirective | '' | undefined {
			return (value ?? '') as SequenceDirective | '' | undefined;
		},
		set value(v: SequenceDirective | '' | undefined) {
			value = v;
		},
	};
	const numValue = {
		get value(): string | bigint | number | Decimal {
			return typeof value === 'number' ||
				typeof value === 'bigint' ||
				typeof value === 'string' ||
				(value != null && typeof value === 'object' && 'v' in (value as object))
				? (value as string | bigint | number | Decimal)
				: '';
		},
		set value(v: string | bigint | number | Decimal) {
			value = v === '' ? undefined : v;
		},
	};
	/** Numeric kind from the column contract — ONE resolver (`numericKindOf`)
	 *  shared with the zod binding and every numeric surface. */
	const numKind = $derived(numericKindOf(column) ?? 'number');
	/** Per-row uom codes are TEXT by domain semantics — `kg`, `ms`, `EUR`.
	 *  Empty (`''`/`null`/`undefined`) is the legitimate unset state and
	 *  stays silent. A non-empty non-string value is a modeling error — a
	 *  numeric or boolean unit code makes no sense — so the failure is
	 *  SEMI-silent by design: the suffix degrades to empty and the dev
	 *  console carries the trace. */
	function uomCodeString(v: unknown, context: string): string {
		if (v === undefined || v === null || v === '') return '';
		if (typeof v === 'string') return v;
		if (import.meta.env.DEV) {
			logger.error(`[uom] per-row unit code on non-string type (${typeof v}) — ${context}:`, v);
		}
		return '';
	}
	/** Resolved uom spec for the numeric control — `MetaColumn.uom` is the
	 *  contract; the sibling `uom.field` value rides `record` (form surface
	 *  only — filters render the adornment display-only). */
	const numericUom = $derived.by<NumericUomSpec | undefined>(() => {
		const u = column.uom;
		if (!u) return undefined;
		if (u.kind === 'percent') return { kind: 'percent' };
		if (u.kind === 'custom' && !('field' in u)) {
			// Standalone `symbol` — fixed arbitrary suffix, display-only.
			return { kind: 'custom', symbol: u.symbol };
		}
		if (u.kind in UNIT_CATEGORIES) {
			// Category kind — FIXED `unit` renders its locale-short Intl
			// symbol (ms, kg…) as a display-only adornment; `field` is the
			// per-row code and the CATEGORY itself is the picker vocabulary
			// (no `source` exists on these kinds).
			if ('unit' in u) {
				return { kind: 'custom', code: u.unit, symbol: uomUnitSymbol(u.unit, $uiLang) };
			}
			const rawUnit = surface === 'form' && record ? record[u.field] : undefined;
			const unit = uomCodeString(rawUnit, `uom field '${u.field}'`);
			return {
				kind: 'custom',
				code: unit,
				symbol: unit ? uomUnitSymbol(unit, $uiLang) : '',
				options: UNIT_CATEGORIES[u.kind as MetaColumnUomKind].map((unitCode) => ({
					code: unitCode,
					symbol: uomUnitSymbol(unitCode, $uiLang),
				})),
				on_uom_change: record
					? (unitCode: string) => {
							if (record) {
								record[u.field] = unitCode;
								record = record;
							}
						}
					: undefined,
			};
		}
		if (u.kind !== 'currency' && u.kind !== 'custom') return undefined;
		// Remaining union: currency | custom{field,source} — both carry the
		// per-row code on the `u.field` sibling.
		const rawCode = surface === 'form' && record ? record[u.field] : undefined;
		const code = uomCodeString(rawCode, `uom field '${u.field}'`);
		if (u.kind === 'currency') {
			return {
				kind: 'currency',
				code,
				symbol: code ? currencySymbol(code) : '',
				on_pick: record
					? () =>
							openSheet('config.currencySelect', {
								currentCurrency: code,
								onCurrencyChange: (c: string) => {
									if (record) {
										record[u.field] = c;
										// self-assign — force the $bindable update through
										record = record;
									}
								},
							})
					: undefined,
			};
		}
		return { kind: 'custom', code, symbol: ('symbol' in u ? u.symbol : undefined) ?? code };
	});
	/** Multi-select surfaces (filter IN semantics) — an empty selection is
	 *  `undefined`, not `[]`, so the serializer drops the param entirely. */
	const arrayValue = {
		get value(): string[] {
			return Array.isArray(value) ? value : [];
		},
		set value(v: string[]) {
			value = v.length ? v : undefined;
		},
	};
	/** `date` control value bridge. Filter surface: the panel owns ISO
	 *  conversion at apply time — the CalendarDate passes through. Form
	 *  surface: the record carries the WIRE string (`date` = YYYY-MM-DD,
	 *  `datetime` = timestamptz UTC ISO) — `date-wire` converts through
	 *  the picker's timezone, same semantics the filter panel owns. */
	const dateWireType = $derived<'date' | 'datetime' | 'time'>(
		column.format === 'time'
			? 'time'
			: column.type === 'datetime' || column.format === 'datetime'
				? 'datetime'
				: 'date',
	);
	/** Conversion zone: a `datetime_iana_toggle` binds the display/edit
	 *  zone to the RECORD's own IANA field (authored contract); else the
	 *  picker's bound timezone, else the browser's. */
	const dateWireTz = $derived.by(() => {
		const recField = column.datetime_iana_toggle?.record_iana_field;
		const recTz = recField ? (record?.[recField] as string | undefined) : undefined;
		return recTz ?? timezone ?? getResolvedIanaTimeZone() ?? 'UTC';
	});
	// ── @IanaOf pair mode — the wall-clock pick is the source of truth.
	//    Reactivity is strictly ONE-DIRECTIONAL (form → local display state);
	//    EVERY form write lives in an event channel (the pick setter, the
	//    zone proxy) — never in a reactive effect. A reactive writer
	//    re-enters itself through the bindable channel: `record`/`value`
	//    ARE the one superforms store the effect reads, so an unguarded
	//    write loops the cascade synchronously (effect_update_depth_exceeded
	//    — pilot trace 2026-11-29: `set record` surface←field←$effect).
	//    A zone change re-interprets the SAME wall-clock — the pick never
	//    shifts under the user's hands. Non-pair datetimes keep the legacy
	//    getter/setter conversion through `dateWireTz`. ──
	const ianaZoneField = $derived(
		surface === 'form' ? column.datetime_iana_toggle?.record_iana_field : undefined,
	);
	let pairWallClock = $state<CalendarDateTime | null>(null);

	// Script-time init — intentional one-time read, untracked by contract:
	// the persisted instant renders in the RECORD's own zone and the picker
	// adopts it. Must precede the picker's instantiation — the component
	// snapshots `timezone` at mount and never re-reads it.
	untrack(() => {
		if (!ianaZoneField) return;
		const persistedZone =
			(record?.[ianaZoneField] as string | undefined) ??
			(served_record?.[ianaZoneField] as string | undefined);
		if (persistedZone && timezone === undefined) timezone = persistedZone;
		pairWallClock = isoToCalendarDate(
			typeof value === 'string' ? value : null,
			'datetime',
			persistedZone ?? timezone ?? getResolvedIanaTimeZone() ?? 'UTC',
		) as CalendarDateTime | null;
	});

	/** The atomic pair commit — EVENT channels only, never a reactive
	 *  effect. BOTH columns derive from the one wall-clock pick: the UTC
	 *  instant into the instant column, the zone id into the IANA partner.
	 *  They never travel separately. Nothing picked → nothing to commit:
	 *  the picker's mount-time zone initialization must not write the form. */
	function commitPair() {
		if (!ianaZoneField || !record || !pairWallClock) return;
		const tz = timezone ?? getResolvedIanaTimeZone() ?? 'UTC';
		value = calendarDateToUtcIso(pairWallClock, tz, 'datetime') ?? undefined;
		record[ianaZoneField] = tz;
	}

	// External-write resync — strictly one-directional (form → display):
	// a rebaseline / draft restore / collab merge re-renders the wall-clock.
	// The pick commit round-trips to the SAME wall-clock, so the comparison
	// leaves the user's pick untouched. Writes ONLY local state — never the
	// form — no cycle by construction.
	$effect(() => {
		if (!ianaZoneField) return;
		const recTz = record?.[ianaZoneField] as string | undefined;
		const tz = recTz ?? timezone ?? getResolvedIanaTimeZone() ?? 'UTC';
		const wire = typeof value === 'string' && value !== '' ? value : null;
		const current = pairWallClock ? calendarDateToUtcIso(pairWallClock, tz, 'datetime') : null;
		if (wire !== current) {
			pairWallClock = isoToCalendarDate(wire, 'datetime', tz) as CalendarDateTime | null;
		}
	});

	/** Zone interception — a zone pick re-interprets the SAME wall-clock:
	 *  the pick never shifts under the user's hands, the wire instant is
	 *  re-committed for the new zone. Event channel, never reactive. */
	const pairTimezone = {
		get value(): string | undefined {
			return timezone;
		},
		set value(tz: string | undefined) {
			const changed = tz !== timezone;
			timezone = tz;
			if (changed && ianaZoneField) commitPair();
		},
	};
	const dateValue = {
		get value(): CalendarDate | CalendarDateTime | null {
			if (surface === 'form') {
				if (ianaZoneField) return pairWallClock;
				return isoToCalendarDate(
					typeof value === 'string' ? value : null,
					dateWireType,
					dateWireTz,
				);
			}
			return (value as CalendarDate | CalendarDateTime | null) ?? null;
		},
		set value(v: CalendarDate | CalendarDateTime | null) {
			if (surface === 'form') {
				if (ianaZoneField) {
					pairWallClock = v as CalendarDateTime | null;
					commitPair();
					return;
				}
				value = v === null ? undefined : calendarDateToUtcIso(v, dateWireTz, dateWireType);
				return;
			}
			value = v;
		},
	};

	// ── depends_on — the declared sibling edge (form surface only). The
	//    pivot column resolves through the served `columns` map; its picked
	//    ROW feeds `disabled_when.prop`/`control_prop` via `usePivotRow`,
	//    its stored value feeds the options filter via `depOptionsFilter`. */
	const dep = $derived(surface === 'form' ? column.depends_on : undefined);
	const pivotRow = usePivotRow(
		() => (dep ? columns?.get(dep.field) : undefined),
		() => (dep ? record?.[dep.field] : undefined),
	);
	/** Scope conditions for the dependent's ref-options fetch —
	 *  `filters[0][country]=<pivot>` while the pivot carries a value. */
	const depFilters = $derived(dep ? depOptionsFilter(dep, record) : undefined);
	/** The gate record — served row under live form values, so `disabled_when`
	 *  can pivot on columns that are NOT form fields (calculated, or
	 *  unplaced physical keys like `system_key`). */
	const depRecord = $derived(
		served_record !== undefined ? { ...served_record, ...record } : record,
	);
	/** Gate: pivot-until-value (`filter_field`/`control_prop`) plus
	 *  `disabled_when` — fail-closed while a prop comparison can't
	 *  evaluate yet. */
	const depOff = $derived(dep ? depDisabled(dep, depRecord, pivotRow.state.row) : false);
	/** Cascade-hint pivot label — the pivot column's TRANSLATED label resolved
	 *  through the sibling column map. Unresolvable (broken authoring) →
	 *  undefined: the hint never falls back to raw key text — a missing pivot
	 *  column is a metadata mistake, never user-facing copy. */
	const depPivotLabel = $derived(
		dep && columns?.get(dep.field)?.label_key ? $t(columns!.get(dep.field)!.label_key) : undefined,
	);
	/** Two distinct states, two distinct chromes: `readonly` (collab
	 *  conflict lock — grey border + white bg) vs `disabled` (surface /
	 *  dependency gating — grey border + muted bg). `effectiveLocked`
	 *  feeds controls that expose no readonly prop — a locked combo
	 *  renders the disabled chrome by contract. */
	const effectiveReadonly = $derived(readonly);
	const effectiveDisabled = $derived(disabled || depOff);
	const effectiveLocked = $derived(effectiveReadonly || effectiveDisabled);
	/** `control_prop` → the format the pivot row selects — substitutes the
	 *  static `column.format` inside `deriveControl`. */
	const depFormat = $derived(dep ? depControlFormat(dep, pivotRow.state.row) : undefined);

	// Pivot-change reset — `filter_field`/`control_prop` couple the
	// dependent's value to the pivot's CURRENT one: a country switch
	// leaves an Italian legal form behind → integrity leak, so the value
	// is dropped (the control is re-gated until a fresh pick anyway).
	let lastDepSig = $state<string | undefined>(undefined);
	$effect(() => {
		if (!dep || !depResetsOnPivotChange(dep)) return;
		const sig = depPivotSignature(dep, record);
		if (lastDepSig === undefined) {
			lastDepSig = sig;
			return;
		}
		if (sig !== lastDepSig) {
			lastDepSig = sig;
			if (value !== undefined && value !== '') value = undefined;
		}
	});

	// Auto-select-single — the governed arch-wide semantic (user-ratified
	// 2026-12-15, lane C): when a `filter_field` cascade scope leaves
	// EXACTLY ONE possible option, the dependent's value converges to it —
	// the degenerate no-choice case; multi-option scopes stay a deliberate
	// user selection forever. Uniform across vocabulary families: the
	// client-complete entity_vocab reads its derived options, the
	// server-paged entity_ref converges when the scoped `/list` resolves
	// to exactly one row. The pivot must carry a value — an unpicked
	// pivot never converges anything. Ordering: this effect is registered
	// AFTER the reset above, so a pivot switch composes wipe → converge
	// in the same flush — the stale value never survives even one frame.
	$effect(() => {
		if (!dep || dep.filter_field === undefined) return;
		const pivot = depPivotValue(dep, record);
		if (pivot === undefined || pivot === null || pivot === '') return;
		if (control === 'entity_vocab') {
			const opts = vocabOptions;
			if (opts.length === 1 && value !== opts[0].value) value = opts[0].value;
		} else if (control === 'entity_ref') {
			const opts = entityRef.state.options;
			if (entityRef.state.total === 1 && opts.length === 1 && value !== opts[0].value) {
				value = opts[0].value;
			}
		}
	});

	/** `type:"ref"` options — server-paged combobox delegate over
	 *  `col.ref.entity`'s `/list`, scoped by `depends_on.filter_field`
	 *  when declared (no-op unless the surface resolves `entity_ref`).
	 *  Instantiated unconditionally: Svelte composables must run at init;
	 *  the fetch is gated on the resolved entity. */
	const entityRef = useEntityRefOptions(
		() => column,
		() => depFilters,
		() => service,
	);

	/** `options_source:"audit.actors"` options — the filtered entity's own
	 *  audit writers (single fetch, full vocabulary — client search inside
	 *  the combo is truthful here). `filterEntity` is required; without it
	 *  the delegate stays empty rather than fetching the wrong service. */
	const auditActors = useAuditActorOptions(
		() => filterEntity,
		() => service,
	);

	/** `options_source:"system.roles"` — the shared `/system/roles/active`
	 *  vocabulary (same feed the custom user pages feed their ComboSelect).
	 *  Lazy-gated: only a column actually authored `system.roles` fires the
	 *  fetch, never every dispatcher instance. */
	const systemRoles = useActiveRoles({
		enabled: () => column.options_source === 'system.roles',
	});

	/** Entity-backed `options_source` — the client-dictionary vocabulary:
	 *  the source entity's COMPLETE row set fetched once through the shared
	 *  vendored cache (same globalThis rows the remote sheets read — one
	 *  row set per service+entity across both realms), options derived
	 *  client-side by the shared pure function. Lazy-gated: only a column
	 *  authored with the object shape fires the fetch. Reset-on-pivot and
	 *  disabled-until-pivot arrive free from the generic `depends_on`
	 *  machinery above — the dispatcher owns the cascade semantics here,
	 *  exactly like for server-shaped refs. */
	const entityBacked = $derived(
		isEntityBackedOptionsSource(column.options_source) ? column.options_source : undefined,
	);
	let vocabRows = $state<Record<string, unknown>[] | undefined>(undefined);
	let vocabLoading = $state(false);
	$effect(() => {
		const source = entityBacked;
		if (!source) return;
		let cancelled = false;
		vocabLoading = true;
		// Host-realm fetch override: the service slots are bound only for a
		// handful of services at boot, while the host reaches every service
		// through its apiFetch plumbing — `/svc/<code>` prefix for module
		// services, bare path for BE-owned entities. The cache key is
		// unchanged — host and remote share the one row set.
		const svc = service ?? 'host';
		const prefix = service ? `/svc/${service}` : '';
		const api = (path: string, init?: Parameters<typeof apiFetch>[1]) => apiFetch(`${prefix}${path}`, init);
		fetchVocabRows(svc, source.entity, api)
			.then((rows) => {
				if (!cancelled) {
					vocabRows = rows;
					vocabLoading = false;
				}
			})
			.catch((err) => {
				if (!cancelled) {
					vocabLoading = false;
					logger.error(`[FormFieldDispatcher] vocab rows fetch failed for ${svc}/${source.entity}:`, err);
				}
			});
		return () => {
			cancelled = true;
		};
	});
	/** The scoped distinct options — `depends_on.filter_field` scopes the
	 *  derivation client-side on the form surface (the edge is form-scope
	 *  by contract; the filter surface renders the complete vocabulary for
	 *  its IN semantics). */
	const vocabOptions = $derived.by(() => {
		if (!entityBacked || !vocabRows) return [];
		const scope =
			dep?.filter_field !== undefined
				? { filter_field: dep.filter_field as string, pivot_value: depPivotValue(dep, record) }
				: undefined;
		return deriveVocabOptions(vocabRows, entityBacked, scope);
	});

	/** `options_source:"iana.tzones"` — closed client-side vocabulary;
	 *  no fetch, no state. Picker order: browser zone → UTC → primary
	 *  zones of the supported UI locales → the sorted rest. */
	const ianaPinnedCount = getPinnedIanaTimeZones({ locales: UI_LANGS }).length;
	// `format:'lang'` — THE canonical language vocabulary, lifted into ui
	// (single source shared with the payload-map `locales` resolution).
	// Static: the supported set changes only through the governed
	// release-scoped process, never at runtime.
	const langOptions = languageOptions();
	const ianaTzOptions = getPrioritizedIanaTimeZones({ locales: UI_LANGS }).map(
		// `_icon`/`_icon_color` — the option-row anatomy, same contract as
		// the census vocabularies (globe tinted like `send`/sky-500);
		// `_sep` marks the divider row: first zone past the pinned group.
		(tz, i) => ({
			value: tz,
			label: tz,
			_icon: 'globe',
			_icon_color: 'sky-500',
			...(i === ianaPinnedCount ? { _sep: true } : {}),
		}),
	);

	/**
	 * `format:"i18n_key"` — the SAME contract `TranslationKeyCell` owns,
	 * never a diluted variant: the shared `i18nKeyOptions` vocabulary
	 * scoped to `*.entities.<tk>.rows.*` (`.entities.` broad when the
	 * served meta carries no `translation_key`), `languages`/`sky-500`
	 * option icons, the `custom.*` convention suggestion assigned as a
	 * real value (tracks `code`/`name`, respects an explicit pick/clear
	 * until the source moves), `defaultSearch`/`placeholder` ALWAYS a
	 * full pre-built key (`<scope><slug|my_custom_code>` — a bare
	 * namespace ending with a dot is never seeded), `allowCreate` with
	 * `coerceI18nKeyChange` verbatim/scoping rules, and the languages
	 * CTA opening `i18n.translationEditor` for the picked key.
	 */
	const i18nKeyScope = $derived(
		translation_key ? `entities.${translation_key}.rows.` : 'entities.',
	);
	const i18nKeyLeaf = $derived(
		slugifyKey(toDisplayString(record?.code ?? record?.name ?? '')) || 'my_custom_code',
	);
	const i18nKeyPlaceholder = $derived(`custom.${i18nKeyScope}${i18nKeyLeaf}`);
	const i18nKeyDefaultSearch = $derived(`${i18nKeyScope}${i18nKeyLeaf}`);
	const i18nKeySuggestion = $derived(
		i18nKeySuggestionFor(translation_key, record?.code ?? record?.name),
	);
	/**
	 * Translation-combobox vocabulary — the user-ratified badge contract
	 * (2026-11-26, plan Part G): NOTHING pre-filters the options invisibly.
	 * The vocabulary is the full loaded dict (plus the bound value so a
	 * stored key stays selectable); the imposed namespace composition and
	 * the `entities.<tk>.rows.` family scope ride as VISIBLE badges inside
	 * the popover — the first muted/sealed, the second preset-removable.
	 */
	const i18nKeyFilterOptions = $derived(
		i18nKeyOptions(
			$dict as Record<string, string>,
			{},
			typeof stringValue.value === 'string' && stringValue.value ? [stringValue.value] : [],
		),
	);
	const i18nKeyPresetFilters = $derived([{ label: i18nKeyScope, terms: [i18nKeyScope] }]);
	/**
	 * IMPOSED namespace composition — MANDATORY for every translation
	 * combobox, filters AND forms (user-ratified 2026-11-26, twice): the
	 * catalog is ALWAYS narrowed to `app.*` + `custom.*` + the current
	 * module's namespace — OR-ed within ONE badge (prefix semantics on the
	 * key), AND-ed against the removable OR-group. The badge is muted and
	 * sealed (no X): removing every removable filter NEVER reveals the raw
	 * catalog — `ai.*` and foreign-module keys are unreachable by contract.
	 * Module resolution: the owning-entity `service` prop wins; the shell's
	 * selected module is the page-context fallback. Unresolvable (truly
	 * neutral surfaces) degrades to the app/custom floor — never wider.
	 */
	const i18nKeyModuleNs = $derived.by(() => {
		const mod = service ?? shellNav.selectedModuleId;
		return mod && mod !== 'app' && mod !== 'custom' ? `${mod}.` : null;
	});
	const i18nKeyImposedFilters = $derived.by(() => {
		const terms = i18nKeyModuleNs
			? ['app.', 'custom.', i18nKeyModuleNs]
			: ['app.', 'custom.'];
		const label = terms.map((t) => t.replace(/\.$/, '')).join('/');
		return [{ label, terms, match: 'prefix' as const }];
	});
	// The suggestion is the ASSIGNED value — a previous suggestion is
	// replaced when its source moves; an explicit user pick or clear is
	// respected until the source changes (TranslationKeyCell semantics).
	let i18nKeyLastSuggested = '';
	$effect(() => {
		if (control !== 'i18n_key') return;
		const s = i18nKeySuggestion;
		const prev = i18nKeyLastSuggested;
		i18nKeyLastSuggested = s;
		if (!s || s === prev) return;
		if (!stringValue.value || stringValue.value === prev) stringValue.value = s;
	});
	const i18nKeyPendingLangs = $derived(
		pending_owner && typeof stringValue.value === 'string' && stringValue.value
			? Object.keys(getPendingTranslation(pending_owner, stringValue.value) ?? {})
			: [],
	);
	const i18nKeyLangsCta = $derived([
		{
			icon: 'languages',
			label: $t('system.settings.translations.title'),
			onclick: () =>
				openSheet('i18n.translationEditor', {
					i18n_key: stringValue.value,
					pending_owner: pending_owner ?? '',
				}),
			disabled: !stringValue.value || effectiveReadonly || effectiveDisabled,
			'data-testid': 'i18n-key-translations',
		},
	]);

	// Restore display labels for `entity_ref` selections that pre-date the
	// loaded option pages (draft state, URL-restored filters, edit-form
	// prefills — a single stored uid on the form surface).
	$effect(() => {
		if (control !== 'entity_ref') return;
		const selected =
			surface === 'form'
				? stringValue.value
					? [stringValue.value]
					: []
				: arrayValue.value;
		if (selected.length > 0) entityRef.ensureSelectedLabels(selected);
	});

	// Same contract for audit actors: a restored selection can sit beyond
	// the loaded census pages — resolve its label or the trigger chip
	// degrades to the raw uuid.
	$effect(() => {
		if (control !== 'actor_multi') return;
		const selected = arrayValue.value;
		if (selected.length > 0) auditActors.ensureSelectedLabels(selected);
	});

	/** Boolean tri-state filter vocabulary — `any` clears the constraint. */
	const booleanOptions = [
		{ key: '', icon: null, labelKey: 'system.entities.list.boolean_any' },
		{ key: 'true', icon: 'true', labelKey: 'system.entities.list.boolean_true' },
		{ key: 'false', icon: 'false', labelKey: 'system.entities.list.boolean_false' },
	] as const;
	const triStateValue = {
		get value(): string {
			return value === 'true' || value === 'false' ? value : '';
		},
		set value(v: string) {
			value = v === '' ? undefined : v;
		},
	};

	/** AI CTA for the JSON control — opens the generic schema assistant.
	 *  The sheet is host-side; `column.json_schema` scopes prompts,
	 *  explorer topics and candidate validation, `current_json` is a LIVE
	 *  getter (the field mutates after each apply), `object_label` names
	 *  the document in prompts. */
	const onJsonAiAssist = $derived(
		column.json_schema
			? () =>
					openSheet('json.aiChat', {
						schema: column.json_schema as Record<string, unknown>,
						object_label: column.key,
						current_json: () => stringValue.value,
						on_apply_json: (json: string) => {
							stringValue.value = json;
						},
					})
			: undefined,
	);

	/** Data-aware completions for this form's JSON editors, driven by the
	 *  SELECTED event's payload_schema (`sourceEmit`): `field`/`path` values
	 *  complete dot-paths, `value` completes candidates for the sibling
	 *  field, `meta` completes the DST meta vocabulary. Silent where the
	 *  shape doesn't match — plain JSON columns elsewhere are unaffected. */
	const ruleCompletions = $derived(
		sourceEmit?.payload_schema
			? [ruleJsonCompletions(sourceEmit.payload_schema as Record<string, unknown>)]
			: undefined,
	);

	/**
	 * `x_options` resolver for the payload_map editor — the only host that
	 * owns transport (`apiFetch` through the `/svc/` proxy) and the built-in
	 * vocabularies. Two declared source kinds, closed set:
	 *   - `api_url`      — GET via apiFetch; `{rows}` mapped through the
	 *                      declared `value_field`/`label_field`; `_raw`
	 *                      carries the row for `x_map_keys` hints.
	 *   - `values_source:"locales"` — `UI_LANGS` with autonym labels
	 *                      (`Intl.DisplayNames` in each tag's own language).
	 * Unknown sources resolve empty — the schema author sees a broken combo,
	 * never an uncontrolled fetch.
	 */
	const optionsResolver = async (
		src: PayloadOptionsSource,
	): Promise<
		{
			value: string;
			label: string;
			_desc?: string;
			_sub?: string;
			_icon?: string;
			_icon_color?: string;
			_icon_dashed?: boolean;
			_flag?: string;
			_raw?: Record<string, unknown>;
		}[]
	> => {
		// api_url sources declare verb+fields explicitly — the enrollment
		// validator rejects a catalog declaration missing any of them.
		if (src.api_url && src.api_verb && src.value_field && src.label_field) {
			const res = await apiFetch(src.api_url, { method: src.api_verb });
			if (!res.ok) return [];
			const data = (await res.text().then((t) => extJsonParse<unknown>(t))) as { rows?: Record<string, unknown>[] };
			const vf = src.value_field;
			const lf = src.label_field;
			return (data.rows ?? []).map((row) => ({
				value: toDisplayString(row[vf] ?? ''),
				label: toDisplayString(row[lf] ?? row[vf] ?? ''),
				_desc: typeof row.description === 'string' ? row.description : undefined,
				_icon: src.icon,
				_icon_color: src.icon_color,
				_icon_dashed: src.icon_dashed,
				_raw: row,
			}));
		}
		if (src.values_source === 'locales') {
			// The lifted canonical vocabulary — the SAME options the
			// `format:'lang'` control renders (one source, both contexts).
			return languageOptions();
		}
		return [];
	};
</script>

{#if control === 'revive_interval'}
	<!-- `format:"revive_interval"` — the revive spec canonical `'N unit' |
	     'at <RFC3339>'`: the composite renders the interval pair or the
	     instant picker, emits the text verbatim. -->
	<ReviveIntervalInput bind:value={stringValue.value} literal="at" readonly={effectiveReadonly} disabled={effectiveDisabled} {placeholder} {...controlProps} />
{:else if control === 'revive_offset'}
	<!-- `format:"revive_offset"` — the grace spec canonical `'N unit' |
	     'until <RFC3339>'` — same composite, `until` axis keyword. -->
	<ReviveIntervalInput bind:value={stringValue.value} literal="until" readonly={effectiveReadonly} disabled={effectiveDisabled} {placeholder} {...controlProps} />
{:else if control === 'schedule_spec'}
	<ScheduleSpecInput bind:value={stringValue.value} readonly={effectiveReadonly} disabled={effectiveDisabled} {placeholder} {...controlProps} />
{:else if control === 'sequence'}
	<!-- `format:"sequence"` — the bound value is the wire slot: a
	     SequenceDirective once the user applies one, '' while untouched
	     (auto/default allocation on create, untouched on update). The
	     stored literal renders through `existing` from the served row —
	     never through `value` (the submit path must keep it omitted). -->
	<SequenceInput
		bind:value={seqValue.value}
		existing={(served_record?.[column.key] ?? undefined) as string | undefined}
		seq={column.seq}
		system_generated={column.system_generated === true}
		{service}
		readonly={effectiveReadonly}
		disabled={effectiveDisabled}
		{placeholder}
		{...controlProps}
	/>
{:else if control === 'sequence_pattern'}
	<!-- `format:"sequence_pattern"` — the bound value is the AUTHORED
	     pattern string (persisted verbatim, gated by parseSequencePattern
	     in checkFieldValue). The {} CTA opens the token sheet — helpers
	     (live getter + caret splice) come from the widget, the sheet id
	     is the host wiring (uom.on_pick contract). `record` feeds the
	     preview's example context (step/start/tz when authored). -->
	<SequencePatternInput
		bind:value={stringValue.value}
		context={record ?? undefined}
		readonly={effectiveReadonly}
		disabled={effectiveDisabled}
		on_pick={(pick) => {
			// Sheet-lifetime caret memory — the widget's own tracked caret
			// (`pick.get_caret`) freezes the moment the stack remount kills
			// the widget instance, and a fresh DOM input reports `{0,0}`.
			// Recording REAL user selection events on the live element keeps
			// the last honest caret alive across remounts — a click at
			// position 0 post-open must still land at 0, not append.
			let liveCaret: { start: number; end: number } | null = null;
			openSheet(
				'entity.sequencePattern',
				{
					// The live input IS the value channel: sheet stacking
					// remounts the record pane (a fresh $form rehydrated from
					// the draft slot), so component-level bindings captured
					// in the pick orphan instantly. Writing el.value +
					// dispatching `input` rides the real bind chain — widget →
					// dispatcher → $form → draft — exactly like keystrokes.
					get_value: () =>
						document.querySelector<HTMLInputElement>(
							`[data-testid=entity-form-field-${column.key}] input`,
						)?.value ?? '',
					on_change: (cb: (v: string) => void) => {
						// The record pane remounts async (meta fetch), so the input
						// may not exist at subscribe time — attach lazily via an
						// observer, re-attach on any future remount, and push the
						// current snapshot each time the element lands.
						const sel = `[data-testid=entity-form-field-${column.key}] input`;
						let el: HTMLInputElement | null = null;
						let detach: (() => void) | null = null;
						const attach = () => {
							const cur = document.querySelector<HTMLInputElement>(sel);
							if (cur === el) return;
							detach?.();
							el = cur;
							detach = null;
							if (el) {
								const track = () => {
									liveCaret = {
										start: el!.selectionStart ?? 0,
										end: el!.selectionEnd ?? 0,
									};
								};
								const handler = () => {
									track();
									cb(el!.value);
								};
								el.addEventListener('input', handler);
								// `select` covers user clicks/drags, keyup covers
								// caret keys (arrows/Home/End), focus the tab-in.
								el.addEventListener('select', track);
								el.addEventListener('keyup', track);
								el.addEventListener('mouseup', track);
								el.addEventListener('focus', track);
								detach = () => {
									el!.removeEventListener('input', handler);
									el!.removeEventListener('select', track);
									el!.removeEventListener('keyup', track);
									el!.removeEventListener('mouseup', track);
									el!.removeEventListener('focus', track);
								};
								cb(el.value);
							}
						};
						attach();
						const mo = new MutationObserver(attach);
						mo.observe(document.body, { childList: true, subtree: true });
						return () => {
							mo.disconnect();
							detach?.();
						};
					},
					context: record ?? undefined,
					insert: (tok: string) => {
						const el = document.querySelector<HTMLInputElement>(
							`[data-testid=entity-form-field-${column.key}] input`,
						);
						if (!el) return;
						const v = el.value;
						// The LIVE DOM selection is authoritative — it mirrors the
						// tracked caret, post-open caret moves, and our own
						// setSelectionRange. A `{0,0}` (fresh remount, or a blur-
						// cleared selection on some engines) falls back to the
						// live-tracked caret, then the widget's open-time
						// caret; `null` all the way = untouched → append.
						let s = el.selectionStart ?? v.length;
						let e = el.selectionEnd ?? v.length;
						if (s === 0 && e === 0) {
							const lc = liveCaret ?? pick.get_caret?.();
							s = lc?.start ?? v.length;
							e = lc?.end ?? v.length;
						}
						s = Math.max(0, Math.min(s, v.length));
						e = Math.max(0, Math.min(e, v.length));
						el.value = v.slice(0, s) + tok + v.slice(e);
						const pos = s + tok.length;
						el.setSelectionRange(pos, pos);
						liveCaret = { start: pos, end: pos };
						el.dispatchEvent(new InputEvent('input', { bubbles: true }));
					},
					// Whole-value write (the used-token `-` CTA removes a span,
					// it does not splice at the caret) — same live channel:
					// el.value + `input` event → bind chain → $form → draft.
					on_write: (next: string) => {
						const el = document.querySelector<HTMLInputElement>(
							`[data-testid=entity-form-field-${column.key}] input`,
						);
						if (!el) return;
						el.value = next;
						el.setSelectionRange(next.length, next.length);
						liveCaret = { start: next.length, end: next.length };
						el.dispatchEvent(new InputEvent('input', { bubbles: true }));
					},
				},
				{ stack: true },
			);
		}}
		{placeholder}
		{...controlProps}
	/>
{:else if control === 'json'}
	<JsonValueEditor
		bind:value={stringValue.value}
		schema={column.json_schema}
		minRows={10}
		maxHeight="24rem"
		preview_open={false}
		{placeholder}
		readonly={effectiveLocked}
		on_ai_assist={onJsonAiAssist}
		extra_completions={ruleCompletions}
		{...controlProps}
	/>
{:else if control === 'rule_filter'}
	<RuleFilterEditor
		bind:value={stringValue.value}
		source_schema={sourceEmit?.payload_schema}
		schema={column.json_schema}
		readonly={effectiveLocked}
		{placeholder}
		on_ai_assist={onJsonAiAssist}
		extra_completions={ruleCompletions}
		{...controlProps}
	/>
{:else if control === 'subject_combo'}
	<ComboSelect
		mode="single"
		bind:value={stringValue.value}
		options={column.options_source === 'census.callables' ? callablesOptions : emitsOptions}
		valueField="value"
		labelField="label"
		descriptionField="_desc"
		secondaryField="_sub"
		iconField="_icon"
		iconColorField="_icon_color"
		display="detailed"
		allowCreate={column.allow_create === true}
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
	{#if column.options_source === 'census.callables' && targetCallable?.permissions?.length}
		<p class="text-xs text-amber-600 dark:text-amber-400" data-testid="callable-permissions-warn">
			{$t('app.widgets.payload_map.permissions_warn.lead')}
			{#each targetCallable.permissions as perm (perm)}
				<code class="mx-0.5 inline-block rounded-sm border border-amber-500/40 bg-amber-500/15 px-1 py-0.5 font-mono text-[11px] font-semibold leading-none">{perm}</code>
			{/each}
			— {$t('app.widgets.payload_map.permissions_warn.tail')}
		</p>
	{/if}
{:else if control === 'iana_tz'}
	<!-- `options_source:"iana.tzones"` — closed IANA vocabulary, single pick. -->
	<ComboSelect
		mode="single"
		bind:value={stringValue.value}
		options={ianaTzOptions}
		valueField="value"
		labelField="label"
		iconField="_icon"
		iconColorField="_icon_color"
		separatorBeforeField="_sep"
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'lang'}
	<!-- `format:"lang"` — the canonical language picker: the lifted ui
	     vocabulary (SUPPORTED_LANGUAGES autonyms + flags) — the SAME options
	     the payload-map `locales` source resolves (one source, both
	     contexts). Single pick — the value IS the BCP-47 wire tag. -->
	<ComboSelect
		mode="single"
		bind:value={stringValue.value}
		options={langOptions}
		valueField="value"
		labelField="label"
		flagField="_flag"
		display="detailed"
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'i18n_key'}
	<!-- `format:"i18n_key"` — translation-key pick/create; the shared
	     `i18nKeyOptions` vocabulary + `custom.*` suggestion, same ComboSelect
	     contract as the dict-page TranslationKeyCell. -->
	<ComboSelect
		mode="single"
		value={stringValue.value}
		onChange={(v) => {
			const raw = Array.isArray(v) ? (v[0] ?? '') : v;
			stringValue.value = coerceI18nKeyChange(raw, i18nKeyScope, slugifyKey);
		}}
		options={i18nKeyFilterOptions}
		valueField="key"
		labelField="key"
		isLabelTranslated={true}
		iconField="_icon"
		iconColorField="_icon_color"
		allowCreate={true}
		imposed_filters={i18nKeyImposedFilters}
		preset_filters={i18nKeyPresetFilters}
		createdIcon={I18N_KEY_OPTION_ICON}
		createdIconColor={I18N_KEY_OPTION_COLOR}
		defaultSearch={i18nKeyDefaultSearch}
		placeholder={i18nKeyPlaceholder}
		searchPlaceholder={i18nKeyPlaceholder}
		truncateFrom="start"
		display="detailed"
		disabled={effectiveLocked}
		trailing_ctas={i18nKeyLangsCta}
		{...controlProps}
	>
		{#snippet trailing()}
			{#if i18nKeyPendingLangs.length}
				<Badge
					variant="outline"
					class="border-primary/50 px-1 text-[10px]"
					title={i18nKeyPendingLangs.join(', ')}
				>
					+{i18nKeyPendingLangs.length}
				</Badge>
			{/if}
		{/snippet}
	</ComboSelect>
{:else if control === 'i18n_key_filter'}
	<!-- `format:"i18n_key"` FILTER variant — the same governed `i18nKeyOptions`
	     vocabulary pick, minus the form machinery: `allowCreate` off (a
	     criterion references EXISTING keys — a created orphan key matches no
	     row), no `custom.*` suggestion seeding (filters have no record
	     context; the auto-assign effect keys on `control === 'i18n_key'` and
	     never fires here), no languages CTA/pending badge. Scope falls back
	     to the broad `.entities.` vocabulary — the served meta contract for
	     metas without a `translation_key`, accepted degradation. Single-pick:
	     the standard serializer keeps ILIKE substring semantics. -->
	<ComboSelect
		mode="single"
		value={stringValue.value}
		onChange={(v) => {
			const raw = Array.isArray(v) ? (v[0] ?? '') : v;
			stringValue.value = raw;
		}}
		options={i18nKeyFilterOptions}
		valueField="key"
		labelField="key"
		isLabelTranslated={true}
		iconField="_icon"
		iconColorField="_icon_color"
		allowCreate={false}
		imposed_filters={i18nKeyImposedFilters}
		preset_filters={i18nKeyPresetFilters}
		{placeholder}
		searchPlaceholder={placeholder}
		truncateFrom="start"
		display="detailed"
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'role_multi'}
	<ComboSelect
		mode="multi"
		bind:value={arrayValue.value}
		options={systemRoles.state.roles as { idp_role: string; label_key?: string; permissions?: string[]; is_admin?: boolean }[]}
		valueField="idp_role"
		labelField="label_key"
		isLabelTranslated={true}
		loading={systemRoles.state.loading}
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'avatar'}
	<!-- `type:"avatar"` — preview renderer, never an input. Initials from
	     the column value, color live from the `avatar.color_field` sibling
	     in `record` (editing avatar_color re-renders the preview, same as
	     the /profile page composite). -->
	<MetaAvatar
		initials={stringValue.value || undefined}
		color={column.avatar?.color_field ? (record?.[column.avatar.color_field] as string | undefined) : undefined}
	/>
{:else if control === 'payload_map'}
	<PayloadMapEditor
		bind:value={stringValue.value}
		target_schema={targetCallable?.payload_schema}
		source_schema={sourceEmit?.payload_schema}
		source_entity={sourceEmit?.entity}
		options_resolver={optionsResolver}
		readonly={effectiveReadonly}
		disabled={effectiveDisabled}
		on_ai_assist={onJsonAiAssist}
		extra_completions={ruleCompletions}
		{...controlProps}
	/>
{:else if control === 'badge'}
	<ComboSelect
		mode="single"
		bind:value={stringValue.value}
		options={badgeOptions}
		valueField="value"
		labelField="label"
		colorField="color"
		isOptionDisabled={disabledBadgeValues?.length
			? (raw) => disabledBadgeValues.includes((raw as { value?: string }).value ?? '')
			: undefined}
		disabledToggle
		disabledReasonField="disabled_reason"
		data-testid={`entity-form-control-${column.key}`}
		display="badge"
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'textarea'}
	<Textarea bind:value={stringValue.value} {placeholder} readonly={effectiveReadonly} disabled={effectiveDisabled} {...controlProps} />
{:else if control === 'number'}
	<NumericInput
		kind={numKind}
		uom={numericUom}
		bind:value={numValue.value}
		min={column.min}
		max={column.max}
		unsigned={column.unsigned}
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'email'}
	<EmailInput bind:value={stringValue.value} {placeholder} readonly={effectiveReadonly} disabled={effectiveDisabled} {...controlProps} />
{:else if control === 'url'}
	<UrlInput bind:value={stringValue.value} {placeholder} readonly={effectiveReadonly} disabled={effectiveDisabled} {...controlProps} />
{:else if control === 'phone'}
	<PhoneInput bind:value={stringValue.value} {placeholder} readonly={effectiveReadonly} disabled={effectiveDisabled} {...controlProps} />
{:else if control === 'date'}
	<!-- `@IanaOf` pair columns render the SAME popover wheel anatomy —
	     ONE widget owns the pair (the zone column never gets a standalone
	     input); the zone rides the picker's own timezone channel. -->
	<DateWheelPicker
		bind:value={dateValue.value}
		bind:timezone={pairTimezone.value}
		{placeholder}
		includeTime={column.type === 'datetime' || column.format === 'datetime'}
		timeOnly={column.format === 'time'}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'badge_multi'}
	<ComboSelect
		mode="multi"
		bind:value={arrayValue.value}
		options={badgeOptions}
		valueField="value"
		labelField="label"
		colorField="color"
		display="badge"
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'subject_combo_multi'}
	<ComboSelect
		mode="multi"
		bind:value={arrayValue.value}
		options={column.options_source === 'census.callables' ? callablesOptions : emitsOptions}
		valueField="value"
		labelField="label"
		descriptionField="_desc"
		secondaryField="_sub"
		iconField="_icon"
		iconColorField="_icon_color"
		display="detailed"
		allowCreate={column.allow_create === true}
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'iana_tz_multi'}
	<!-- `iana.tzones` on the filter surface — IN semantics, multi pick. -->
	<ComboSelect
		mode="multi"
		bind:value={arrayValue.value}
		options={ianaTzOptions}
		valueField="value"
		labelField="label"
		iconField="_icon"
		iconColorField="_icon_color"
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'lang_multi'}
	<!-- `format:"lang"` on the filter surface — IN semantics, multi pick,
	     same canonical vocabulary. -->
	<ComboSelect
		mode="multi"
		bind:value={arrayValue.value}
		options={langOptions}
		valueField="value"
		labelField="label"
		flagField="_flag"
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'entity_vocab' || control === 'entity_vocab_multi'}
	<!-- Entity-backed client dictionary — the client-complete counterpart
	     of the ref branch above: options are the DISTINCT source-column
	     values derived locally (never a server round-trip per pick), the
	     cascade semantics are the shared `depends_on` machinery — the
	     disabled-until-pivot gate and the pivot-change reset are already
	     owned upstream, exactly like for refs. Form stores the single
	     value; the filter surface feeds IN semantics (multi). -->
	{@const vocabBind = control === 'entity_vocab' ? stringValue : arrayValue}
	<ComboSelect
		mode={control === 'entity_vocab' ? 'single' : 'multi'}
		bind:value={vocabBind.value}
		options={vocabOptions}
		valueField="value"
		labelField="label"
		loading={vocabLoading}
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'entity_ref'}
	<!-- Same control contract, two surface bindings: the filter feeds IN
	     semantics (multi), the form stores the single picked uid. The
	     paged/search delegate is shared — `depends_on.filter_field`
	     scopes the options `/list` on the form surface. -->
	{@const refBind = surface === 'form' ? stringValue : arrayValue}
	{@const refPluralKey = resolveEntityPluralKey(column.ref?.entity)}
	{@const refNoun = refPluralKey ? $t(refPluralKey) : ''}
	<ComboSelect
		mode={surface === 'form' ? 'single' : 'multi'}
		bind:value={refBind.value}
		options={entityRef.state.options as { value: string; label: string; _sub: string }[]}
		valueField="value"
		labelField="label"
		secondaryField="_sub"
		iconField="_icon"
		display="detailed"
		getSearchKeywords={(o) => ((o as { _keywords?: string[] })._keywords ?? [])}
		onSearchInput={entityRef.onSearchInput}
		onLoadMore={entityRef.onLoadMore}
		loadingMore={entityRef.state.loadingMore}
		loading={entityRef.state.loading}
		totalCount={entityRef.state.total}
		paginationNoun={refNoun !== refPluralKey ? refNoun : ''}
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'actor_multi'}
	<ComboSelect
		mode="multi"
		bind:value={arrayValue.value}
		options={auditActors.state.options as { value: string; label: string }[]}
		valueField="value"
		labelField="label"
		iconField="_icon"
		iconColorField="_icon_color"
		loading={auditActors.state.loading}
		onSearchInput={auditActors.onSearchInput}
		onLoadMore={auditActors.onLoadMore}
		loadingMore={auditActors.state.loadingMore}
		totalCount={auditActors.state.total}
		paginationNoun={$t('app.common.actors')}
		{placeholder}
		disabled={effectiveLocked}
		{...controlProps}
	/>
{:else if control === 'color'}
	<!-- `type:"color"`/`format:"color_hex"` — the canonical picker.
	     The label row belongs to the field anatomy (form/field surface),
	     so the selector mounts label-less; the value is a `#RRGGBB`
	     hex string, disabled in readonly surfaces. -->
	<ColorSelector
		bind:value={stringValue.value}
		{placeholder}
		disabled={effectiveLocked}
		triggerId={controlProps?.id as string | undefined}
	/>
{:else if control === 'boolean_tristate'}
	<ButtonGroup segmented class="w-full" {...controlProps}>
		{#each booleanOptions as opt (opt.key)}
			{@const active = triStateValue.value === opt.key}
			<Button
				variant="ghost"
				size="sm"
				type="button"
				class="flex-1 {active ? 'bg-foreground/10 text-foreground shadow-xs' : 'text-muted-foreground'}"
				aria-pressed={active}
				disabled={effectiveLocked}
				onclick={() => (triStateValue.value = opt.key)}
			>
				{#if opt.icon === 'true'}
					<CircleCheck class="size-4 text-green-600" />
				{:else if opt.icon === 'false'}
					<CircleX class="size-4 text-red-600" />
				{/if}
				{$t(opt.labelKey)}
			</Button>
		{/each}
	</ButtonGroup>
{:else}
	<TextInput bind:value={stringValue.value} {placeholder} readonly={effectiveReadonly} disabled={effectiveDisabled} {remoteCheck} {...controlProps} />
{/if}
{#if depOff && depPivotLabel}
	<!-- depends_on cascade hint — autowired, autogenerated: a cascade-disabled
	     field explains WHY inline (user-ratified chrome: text under the control,
	     never a hover-gated tooltip). Keyed on `depOff` alone — whatever drives
	     the gate, the hint appears exactly while the cascade holds. -->
	<p data-testid="dep-hint" class="mt-1 text-xs text-muted-foreground">
		{$t('app.entity_form.depends_on_hint', { field: depPivotLabel })}
	</p>
{/if}
