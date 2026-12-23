<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('page');
  import { orderedColumns } from '$lib/entity-list';
  import { page } from '$app/state';
  import { t } from '$lib/i18n';
  import { Button } from '@primebrick/ui';
  import { TextInput } from '@primebrick/ui';
  import { Badge } from '@primebrick/ui';
  import { AvatarPreview } from '$lib/components/ui/avatar-preview';
  import { Checkbox } from '@primebrick/ui';
  import { FormLabelWithPriorityHelp } from '@primebrick/ui';
  import { ColorSelector } from '$lib/components/ui/color-selector';
  import { ComboSelect } from '@primebrick/ui';
  import FormPageLayout from '$lib/components/FormPageLayout.svelte';
  import {
    FormField,
    FormLabel,
    FormControl,
    TranslatedFormFieldErrors,
  } from '@primebrick/ui';
  import { superForm, defaults } from 'sveltekit-superforms';
  import { zod4 } from 'sveltekit-superforms/adapters';
  import { z } from 'zod';
  import { onMount } from 'svelte';
  import { apiFetch } from '$lib/api';
  import { useEntityMetadata, type EntityMetadata } from '$lib/composables/useEntityMetadata.svelte';
  import { getColMeta as getColMetaUtil } from '$lib/utils/entity-meta';
  import { useFormGuard, useForceFormValidation } from '$lib/composables/useFormGuard.svelte';
  import { useSyncChannel } from '$lib/composables/useSyncChannel.svelte';
  import { useActiveRoles } from '$lib/composables/useActiveRoles.svelte';
  import { useUnsavedChangesGuard } from '$lib/composables/useUnsavedChangesGuard.svelte';
  import { buildAuditData } from '$lib/utils/audit-data';
  import { computeInitials } from '$lib/utils/avatar-initials';
  import { maxMsg } from '$lib/validation/zod-messages';
  import { displayNameSchema } from '$lib/validation/display-name';
  import { ShieldUser } from '@primebrick/ui/vendor/lucide';
  import { ShieldOff } from '@primebrick/ui/vendor/lucide';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';

  const uuid = $derived(page.params.uuid);

  const { notifyParentRefresh } = useSyncChannel('primebrick_users_sync', { mode: 'sender' });

  const { state: rolesState } = useActiveRoles();
  type RoleOption = { idp_role: string; label_key?: string; permissions?: string[]; is_admin?: boolean };

  const availableRoles = $derived([...rolesState.roles] as RoleOption[]);

  onMount(() => {
    void entityMetadata.loadMetadata();
    void loadUser();
  });

  // Zod schema for user update form
  const updateSchema = z.object({
    display_name: displayNameSchema(z.string()),
    email: z.string()
      .email({ message: 'app.common.validation.invalid_email' })
      .max(320, { message: maxMsg(320) })
      .optional()
      .or(z.literal('')),
    roles: z.array(z.string()).min(1, { message: 'app.common.validation.roles_required' }).default([]),
    avatar_color: z.string()
      .regex(/^#[0-9A-Fa-f]{6}$/, { message: 'app.common.validation.invalid_format' })
      .optional()
      .or(z.literal('')),
    idp_is_admin: z.boolean().default(false),
    auth_method_enforcer_dismissed: z.boolean().default(false),
  });

  let user = $state<{
    uuid: string;
    idp_code: string;
    idp_org?: string;
    idp_username?: string;
    display_name?: string;
    email?: string;
    avatar_color?: string;
    avatar_initials?: string;
    roles?: string[];
    idp_is_admin?: boolean;
    idp_is_verified?: boolean;
    idp_email_verified?: boolean;
    idp_issuer?: string;
    suspended_at?: string;
    suspended_by?: string;
    auth_method_enforcer_dismissed?: boolean;
    version: bigint;
    created_at?: string;
    created_by?: string;
    created_by_name?: string;
    updated_at?: string;
    updated_by?: string;
    updated_by_name?: string;
    last_synced_at?: string;
  } | null>(null);

  let meta = $state<EntityMetadata | null>(null);

  let loading = $state(true);
  let isCreatePage = $state(false);

  const entityMetadata = useEntityMetadata({
    endpoint: '/api/v1/entities/user_profile/meta',
    entityName: 'user_profiles',
  });

  $effect(() => {
    if (entityMetadata.state.meta) {
      meta = entityMetadata.state.meta as EntityMetadata;
    }
  });

  function getColMeta(key: string) {
    return getColMetaUtil(meta, key);
  }

  // Superforms in SPA mode
  const forceValidate = useForceFormValidation((opts) => superFormObj.validateForm(opts));

  const superFormObj = superForm(defaults(zod4(updateSchema)), {
    SPA: true,
    validators: zod4(updateSchema),
    validationMethod: 'oninput',
    invalidateAll: false,
    resetForm: false,
    onChange: forceValidate,
    async onUpdate({ form: updateForm, cancel }) {
      if (!updateForm.valid || !user) return;

      try {
        // Calculate avatar initials from display_name (unified with CREATE/PROFILE)
        const initials = computeInitials(updateForm.data.display_name, '??');

        const body = {
          display_name: updateForm.data.display_name,
          email: updateForm.data.email || undefined,
          avatar_color: updateForm.data.avatar_color || undefined,
          avatar_initials: initials,
          roles: updateForm.data.roles || [],
          idp_is_admin: updateForm.data.idp_is_admin,
          auth_method_enforcer_dismissed: updateForm.data.auth_method_enforcer_dismissed,
          version: user.version,
        };
        const response = await apiFetch(`/api/v1/auth/users/${uuid}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
          },
          body: extJsonStringify({ entity: body }),
        });

        if (!response.ok) {
          cancel();
          return;
        }

        const data = await response.text().then((t) => extJsonParse<NonNullable<typeof user>>(t));
        if (data) {
          // The write response IS the authoritative entity (RETURNING) —
          // consume it directly instead of re-fetching.
          user = data;
          notifyParentRefresh();
          if (window.opener) {
            window.close();
          }
        }
      } catch (error) {
        logger.error('Failed to update user:', error);
        cancel();
      }
    },
  });

  const { form, errors, enhance, reset, tainted, isTainted } = superFormObj;

  // NOTE: do NOT destructure — getters freeze at initial values otherwise.
  const formGuard = useFormGuard(
    () => $tainted,
    () => $errors as Record<string, unknown>,
    isTainted as (path?: unknown) => boolean,
  );

  async function loadUser() {
    loading = true;
    try {
      const response = await apiFetch(`/api/v1/entities/user_profile/${uuid}`);
      if (!response.ok) {
        logger.error('Failed to load user');
        return;
      }
      const data = await response.text().then((t) => extJsonParse<NonNullable<typeof user>>(t));
      user = data;
      reset({
        data: {
          display_name: data.display_name || '',
          email: data.email || '',
          avatar_color: data.avatar_color || '',
          roles: data.roles || [],
          idp_is_admin: data.idp_is_admin === true,
          auth_method_enforcer_dismissed: data.auth_method_enforcer_dismissed === true,
        },
      });
    } catch (error) {
      logger.error('Failed to load user:', error);
    } finally {
      loading = false;
    }
  }

  // Audit state
  const auditData = $derived(buildAuditData(user));

  const { handleBeforeUnload, handleCancel } = useUnsavedChangesGuard(
    () => formGuard.hasChanges,
    'system.settings.users.update.unsaved_changes',
  );
</script>

<svelte:window onbeforeunload={handleBeforeUnload} />

<FormPageLayout
  entity={meta?.entity ?? 'user_profile'}
  rowUuid={uuid || ''}
  meta={meta || undefined}
  auditData={auditData}
  auditingColumns={orderedColumns(meta?.columns).filter((c) => c.audited)}
  isCreatePage={isCreatePage}
>

    {#if loading}
      <div class="flex items-center justify-center py-12">
        <div class="text-muted-foreground">{$t('app.common.loading')}</div>
      </div>
    {:else if user}
      <div class="flex-1 overflow-auto">
        <form id="user-update-form" use:enhance>
          <!-- Avatar Section -->
          <div class="p-4 border-b">
            <div class="space-y-4">
              <!-- Avatar with displayname and email -->
              <div class="flex items-center gap-4">
                <AvatarPreview
                  displayName={$form.display_name}
                  avatarColor={$form.avatar_color}
                />
                <div class="flex-1">
                  <p class="font-medium">
                    {$form.display_name || user?.display_name || ''}
                  </p>
                  <p class="text-sm text-muted-foreground">
                    {$form.email || user?.email || ''}
                  </p>
                </div>
              </div>

              <!-- Color Picker -->
              <ColorSelector
                bind:value={$form.avatar_color}
                labelKey="system.settings.users.update.avatar_color"
                placeholderKey="system.settings.users.update.select_color_placeholder"
                triggerId="avatar-color-trigger"
              />
            </div>
          </div>

          <!-- Two-column form -->
          <div class="grid grid-cols-2 gap-6 p-4">
            <!-- Column 1: Editable Primebrick fields -->
            <div class="space-y-4">
              <FormField form={superFormObj} name="display_name">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id} required>{$t('system.settings.users.update.display_name')}</FormLabel>
                      <TextInput
                        {...props}
                        bind:value={$form.display_name}
                        placeholder={$t('system.settings.users.update.display_name_placeholder')}
                      />
                      <TranslatedFormFieldErrors />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <FormField form={superFormObj} name="email">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id}>{$t('system.settings.users.update.email')}</FormLabel>
                      <TextInput
                        {...props}
                        type="email"
                        bind:value={$form.email}
                        placeholder={$t('system.settings.users.update.email_placeholder')}
                      />
                      <TranslatedFormFieldErrors />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <FormField form={superFormObj} name="roles">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id} required>{$t('system.settings.users.update.roles')}</FormLabel>
                      <ComboSelect
                        {...props}
                        mode="multi"
                        display="custom"
                        bind:value={$form.roles}
                        options={availableRoles.length > 0 ? availableRoles : [
                          { idp_role: 'administrators' },
                          { idp_role: 'sales' },
                          { idp_role: 'customer_service' },
                          { idp_role: 'hr' },
                          { idp_role: 'ops' },
                        ]}
                        valueField="idp_role"
                        labelField="label_key"
                        isLabelTranslated={true}
                        placeholder={$t('system.settings.users.update.roles_placeholder')}
                        isOptionDisabled={(opt) => {
                          const role = opt as RoleOption;
                          return !role.is_admin && (!role.permissions || !Array.isArray(role.permissions) || role.permissions.length === 0);
                        }}
                        getSearchKeywords={(opt) => {
                          const role = opt as RoleOption;
                          const kws: string[] = [];
                          if (role.is_admin) kws.push($t('app.auth.roles.system_administrator'));
                          if (Array.isArray(role.permissions)) kws.push(...role.permissions);
                          if (!role.is_admin && (!role.permissions || !Array.isArray(role.permissions) || role.permissions.length === 0)) {
                            kws.push($t('app.auth.roles.not_valid_role'));
                          }
                          return kws;
                        }}
                      >
                        {#snippet itemSnippet({ option, resolvedLabel }: { option: string | Record<string, unknown>; selected: boolean; resolvedLabel: string; resolvedValue: string })}
                          {@const role = option as RoleOption}
                          <div class="flex flex-col min-w-0 flex-1 gap-0.5">
                            <span class="font-medium truncate">{resolvedLabel}</span>
                            {#if role.is_admin}
                              <Badge variant="outline" class="w-fit gap-1 text-[10px] py-0 px-1.5 text-success border-success/30">
                                <ShieldUser class="size-3" />
                                {$t('app.auth.roles.system_administrator')}
                              </Badge>
                            {:else if role.permissions && Array.isArray(role.permissions) && role.permissions.length > 0}
                              <span class="italic text-muted-foreground text-xs truncate">{role.permissions.join(', ')}</span>
                            {:else}
                              <Badge variant="outline" class="w-fit gap-1 text-[10px] py-0 px-1.5 text-muted-foreground border-muted-foreground/30">
                                <ShieldOff class="size-3" />
                                {$t('app.auth.roles.not_valid_role')}
                              </Badge>
                            {/if}
                          </div>
                        {/snippet}
                      </ComboSelect>
                      <TranslatedFormFieldErrors />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>
            </div>

            <!-- Column 2: IDP fields (readonly) -->
            <div class="space-y-4">
              <div class="space-y-2">
                <label for="idp-code" class="text-sm font-medium">{$t('system.settings.users.update.idp_code')}</label>
                <TextInput id="idp-code" value={user?.idp_code} readonly />
              </div>

              <div class="space-y-2">
                <label for="idp-org" class="text-sm font-medium">{$t('system.settings.users.update.idp_org')}</label>
                <TextInput id="idp-org" value={user?.idp_org} readonly />
              </div>

              <div class="space-y-2">
                <label for="idp-username" class="text-sm font-medium">{$t('system.settings.users.update.idp_username')}</label>
                <TextInput id="idp-username" value={user?.idp_username} readonly />
              </div>

              <div class="space-y-2">
                <label for="idp-issuer" class="text-sm font-medium">{$t('system.settings.users.update.issuer')}</label>
                <TextInput id="idp-issuer" value={user?.idp_issuer} readonly />
              </div>

              <!-- Casdoor-console admin flag — admin-editable (immutable contract
                   does NOT apply: decided by privileged users on user_profiles). -->
              <FormField form={superFormObj} name="idp_is_admin">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="flex items-center space-x-2">
                      <Checkbox {...props} bind:checked={$form.idp_is_admin} id="idp_is_admin" />
                      <label for="idp_is_admin" class="inline-flex items-center gap-1 text-sm font-medium">{$t('system.settings.users.update.is_admin')}
                        {#if getColMeta('idp_is_admin')?.tooltip && getColMeta('idp_is_admin')?.show_form_tooltip !== false}
                          <FormLabelWithPriorityHelp
                            text={$t(getColMeta('idp_is_admin')!.tooltip!)}
                            priority={getColMeta('idp_is_admin')?.tooltip_priority}
                            title={getColMeta('idp_is_admin')?.tooltip_title ? $t(getColMeta('idp_is_admin')!.tooltip_title!) : undefined}
                          />
                        {/if}
                      </label>
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <div class="flex items-center space-x-2">
                <Checkbox checked={user?.idp_is_verified === true} disabled id="idp-is-verified" />
                <label for="idp-is-verified" class="inline-flex items-center gap-1 text-sm font-medium">{$t('system.settings.users.update.is_verified')}
                  {#if getColMeta('idp_is_verified')?.tooltip && getColMeta('idp_is_verified')?.show_form_tooltip !== false}
                    <FormLabelWithPriorityHelp
                      text={$t(getColMeta('idp_is_verified')!.tooltip!)}
                      priority={getColMeta('idp_is_verified')?.tooltip_priority}
                      title={getColMeta('idp_is_verified')?.tooltip_title ? $t(getColMeta('idp_is_verified')!.tooltip_title!) : undefined}
                    />
                  {/if}
                </label>
              </div>

              <div class="flex items-center space-x-2">
                <Checkbox checked={user?.idp_email_verified === true} disabled id="idp-email-verified" />
                <label for="idp-email-verified" class="inline-flex items-center gap-1 text-sm font-medium">{$t('system.settings.users.update.email_verified')}
                  {#if getColMeta('idp_email_verified')?.tooltip && getColMeta('idp_email_verified')?.show_form_tooltip !== false}
                    <FormLabelWithPriorityHelp
                      text={$t(getColMeta('idp_email_verified')!.tooltip!)}
                      priority={getColMeta('idp_email_verified')?.tooltip_priority}
                      title={getColMeta('idp_email_verified')?.tooltip_title ? $t(getColMeta('idp_email_verified')!.tooltip_title!) : undefined}
                    />
                  {/if}
                </label>
              </div>

              <!-- Auth-method enforcer — admin can re-arm it on legacy users. -->
              <FormField form={superFormObj} name="auth_method_enforcer_dismissed">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="flex items-center space-x-2">
                      <Checkbox {...props} bind:checked={$form.auth_method_enforcer_dismissed} id="auth_method_enforcer_dismissed" />
                      <label for="auth_method_enforcer_dismissed" class="text-sm font-medium">{$t('system.settings.users.update.auth_method_enforcer_dismissed')}</label>
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              {#if user?.suspended_at}
                <div class="flex items-center space-x-2">
                  <Checkbox checked disabled id="suspended" />
                  <label for="suspended" class="text-sm font-medium">{$t('system.entities.user_profile.fields.suspended')}</label>
                </div>
              {/if}
            </div>
          </div>
        </form>
      </div>
    {/if}

  {#snippet footerActions()}
    <div class="flex gap-2">
      <Button variant="outline" onclick={handleCancel}>
        {$t('app.common.cancel')}
      </Button>
      <Button type="submit" form="user-update-form" disabled={!formGuard.canSave}>
        {$t('app.common.save')}
      </Button>
    </div>
  {/snippet}
</FormPageLayout>
