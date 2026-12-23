<script lang="ts">
  import { z } from "zod";
  import { superForm, defaults } from "sveltekit-superforms";
  import { zod4 } from "sveltekit-superforms/adapters";
  import { t } from "$lib/i18n";
  import { AvatarPreview } from "$lib/components/ui/avatar-preview";
  import { Button } from '@primebrick/ui';
  import { TextInput } from "@primebrick/ui";
  import { Checkbox } from '@primebrick/ui';
  import { FormLabelWithPriorityHelp } from '@primebrick/ui';
  import {
    FormField,
    FormLabel,
    FormControl,
    TranslatedFormFieldErrors,
  } from "@primebrick/ui";
  import {
    hashSeedToIndex,
    avatarChromePaletteToHex,
  } from "$lib/avatar-chrome-palette";
  import { ColorSelector } from "$lib/components/ui/color-selector";
  import { ComboSelect } from '@primebrick/ui';
  import { apiFetch } from "$lib/api";
  import { onMount, untrack } from "svelte";
  import { userProfileStore, type UserProfile } from "$lib/user-profile-store.svelte";
  import FormPageLayout from "$lib/components/FormPageLayout.svelte";
  import type { EntityMetadata } from "$lib/composables/useEntityMetadata.svelte";
  import { orderedColumns } from "$lib/entity-list";
  import { useEntityMetadata } from "$lib/composables/useEntityMetadata.svelte";
  import { useFormGuard } from "$lib/composables/useFormGuard.svelte";
  import { useActiveRoles } from "$lib/composables/useActiveRoles.svelte";
  import { useUnsavedChangesGuard } from "$lib/composables/useUnsavedChangesGuard.svelte";
  import { buildAuditData } from "$lib/utils/audit-data";
  import MetadataLoading from "$lib/components/ui/metadata-loading/MetadataLoading.svelte";
  import { displayNameSchema } from "$lib/validation/display-name";
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('page');

  // Zod schema for profile form
  const profileSchema = z.object({
    idp_code: z.string().optional(),
    idp_org: z.string().optional(),
    idp_username: z.string().optional(),
    display_name: displayNameSchema(z.string()),
    email: z.string().email({ message: 'app.common.validation.invalid_email' }),
    avatar_color: z.string().min(1, { message: 'app.common.validation.required' }),
    avatar_initials: z.string().min(1, { message: 'app.common.validation.required' }),
    idp_is_admin: z.boolean().optional(),
    idp_is_verified: z.boolean().optional(),
    idp_email_verified: z.boolean().optional(),
    idp_issuer: z.string().optional(),
    roles: z.array(z.string()).optional().default([]),
    auth_method_enforcer_dismissed: z.boolean().optional(),
  });

  // Superforms in SPA mode
  const superFormObj = superForm(defaults(zod4(profileSchema)), {
    SPA: true,
    validators: zod4(profileSchema),
    validationMethod: 'oninput',
    invalidateAll: false,
    resetForm: false,
    async onUpdate({ form: updateForm, cancel }) {
      if (!updateForm.valid) return;

      try {
        // Only the editable fields go to PATCH — immutable IDP/role fields
        // are never sent (allowlist, not exclusion).
        const { display_name, email, avatar_color, avatar_initials, auth_method_enforcer_dismissed } = updateForm.data;
        const requestData = { display_name, email, avatar_color, avatar_initials, auth_method_enforcer_dismissed };
        const response = await apiFetch("/api/v1/auth/me", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
          },
          body: extJsonStringify(requestData),
        });

        if (!response.ok) {
          const errorData = await response.text().then((t) => extJsonParse<unknown>(t));
          logger.error("Failed to update profile:", errorData);
          cancel();
          return;
        }

        const data = await response.text().then((t) => extJsonParse<{ success: boolean; profile: UserProfile }>(t));
        if (data.success && data.profile) {
          logger.info("Profile updated successfully");

          // Update form with response data
          $form.idp_code = data.profile.idp_code || $form.idp_code;
          $form.idp_org = data.profile.idp_org || $form.idp_org;
          $form.idp_username = data.profile.idp_username || $form.idp_username;
          $form.display_name = data.profile.display_name || $form.display_name;
          $form.email = data.profile.email || $form.email;
          $form.avatar_color = data.profile.avatar_color || $form.avatar_color;
          $form.avatar_initials =
            data.profile.avatar_initials || $form.avatar_initials;
          $form.idp_is_admin =
            data.profile.idp_is_admin !== undefined
              ? data.profile.idp_is_admin
              : $form.idp_is_admin;
          $form.idp_is_verified =
            data.profile.idp_is_verified !== undefined
              ? data.profile.idp_is_verified
              : $form.idp_is_verified;
          $form.idp_email_verified =
            data.profile.idp_email_verified !== undefined
              ? data.profile.idp_email_verified
              : $form.idp_email_verified;
          $form.idp_issuer = data.profile.idp_issuer || $form.idp_issuer;
          $form.auth_method_enforcer_dismissed =
            data.profile.auth_method_enforcer_dismissed === true;

          // Update store (automatically refreshes AppSidebar)
          userProfileStore.set({
            uuid: data.profile.uuid,
            idp_code: data.profile.idp_code,
            idp_org: data.profile.idp_org,
            idp_username: data.profile.idp_username,
            display_name: data.profile.display_name,
            email: data.profile.email,
            avatar_color: data.profile.avatar_color,
            avatar_initials: data.profile.avatar_initials,
            idp_is_admin: data.profile.idp_is_admin,
            idp_is_verified: data.profile.idp_is_verified,
            idp_email_verified: data.profile.idp_email_verified,
            idp_issuer: data.profile.idp_issuer,
            auth_method_enforcer_dismissed: data.profile.auth_method_enforcer_dismissed,
            roles: data.profile.roles ?? [],
            // Audit fields
            created_at: data.profile.created_at,
            created_by: data.profile.created_by,
            created_by_name: data.profile.created_by_name,
            updated_at: data.profile.updated_at,
            updated_by: data.profile.updated_by,
            updated_by_name: data.profile.updated_by_name,
            version: data.profile.version,
            last_synced_at: data.profile.last_synced_at,
          });

          // Reset baseline to clear taint state after successful save
          reset({ data: $form });
        }
      } catch (error) {
        logger.error("Failed to update profile:", error);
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

  // Audit derived values from store
  const profile = $derived(userProfileStore.current);
  const userUuid = $derived(profile?.uuid || '');
  const auditData = $derived(profile ? buildAuditData(profile) : buildAuditData());

  let isCreatePage = $state(false);
  const { roleNames: availableRoles } = useActiveRoles();
  const metadata = useEntityMetadata({
    endpoint: '/api/v1/auth/me/meta',
    entityName: 'user_profiles'
  });

  function getColMeta(key: string) {
    return metadata.state.meta?.columns?.find((c) => c.key === key);
  }

  // Block internal navigation when there are changes
  const { handleBeforeUnload } = useUnsavedChangesGuard(
    () => formGuard.hasChanges,
    'system.settings.profile.unsaved_changes',
  );

  // Reactively load profile when store changes
  $effect(() => {
    // Explicitly track ONLY the profile store
    const currentProfile = userProfileStore.current;

    if (currentProfile) {
      untrack(() => {
        loadProfile(); // Runs cleanly without creating unintended dependencies
      });
    }
  });

  function loadProfile() {
    const profile = userProfileStore.current;
    if (!profile) return;

    // If avatar_color is null, use the hex value from the palette
    const seed = profile.display_name || "PB";
    const words = seed.trim().split(/\s+/).filter((w) => w.length > 0);
    const firstLetter = words[0]?.[0]?.toUpperCase() || "P";
    const lastLetter = words.length > 1 ? words[words.length - 1][0].toUpperCase() : words[0]?.slice(1, 2)?.toUpperCase() || "B";
    const calculatedInitials = words.length > 1 ? firstLetter + lastLetter : words[0]?.slice(0, 2)?.toUpperCase() || firstLetter;
    const paletteIndex = hashSeedToIndex(calculatedInitials, 10);

    reset({
      data: {
        idp_code: profile.idp_code || "",
        idp_org: profile.idp_org || "",
        idp_username: profile.idp_username || "",
        display_name: profile.display_name || "",
        email: profile.email || "",
        avatar_color: profile.avatar_color || avatarChromePaletteToHex(paletteIndex),
        avatar_initials: profile.avatar_initials || calculatedInitials,
        idp_is_admin: profile.idp_is_admin === true,
        idp_is_verified: profile.idp_is_verified,
        idp_email_verified: profile.idp_email_verified,
        idp_issuer: profile.idp_issuer || "",
        roles: profile.roles ?? [],
        auth_method_enforcer_dismissed: profile.auth_method_enforcer_dismissed === true
      }
    });
  }

  // Refresh profile from server on mount
  onMount(async () => {
    void metadata.loadMetadata();
    try {
      const response = await apiFetch("/api/v1/auth/me");
      if (response.ok) {
        const data = await response.text().then((t) => extJsonParse<{ success: boolean; profile: UserProfile; is_admin?: boolean }>(t));
        if (data.success && data.profile) {
          // Update store with fresh data from server
          userProfileStore.set({
            uuid: data.profile.uuid,
            idp_code: data.profile.idp_code,
            idp_org: data.profile.idp_org,
            idp_username: data.profile.idp_username,
            display_name: data.profile.display_name,
            email: data.profile.email,
            avatar_color: data.profile.avatar_color,
            avatar_initials: data.profile.avatar_initials,
            is_admin: data.is_admin === true,
            idp_is_admin: data.profile.idp_is_admin,
            idp_is_verified: data.profile.idp_is_verified,
            idp_email_verified: data.profile.idp_email_verified,
            idp_issuer: data.profile.idp_issuer,
            auth_method_enforcer_dismissed: data.profile.auth_method_enforcer_dismissed,
            roles: data.profile.roles ?? [],
            // Audit fields
            created_at: data.profile.created_at,
            created_by: data.profile.created_by,
            created_by_name: data.profile.created_by_name,
            updated_at: data.profile.updated_at,
            updated_by: data.profile.updated_by,
            updated_by_name: data.profile.updated_by_name,
            version: data.profile.version,
            last_synced_at: data.profile.last_synced_at,
          });
        }
      }
    } catch (error) {
      logger.error("Failed to refresh profile:", error);
    }
  });
</script>

<svelte:window onbeforeunload={handleBeforeUnload} />

{#if !metadata.state.loading}
  <FormPageLayout
    entity={(metadata.state.meta as EntityMetadata | null)?.entity ?? 'user_profile'}
    rowUuid={userUuid}
    meta={(metadata.state.meta as EntityMetadata | null) || undefined}
    auditData={auditData}
    auditingColumns={orderedColumns(metadata.state.meta?.columns).filter((c) => c.audited)}
    isCreatePage={isCreatePage}
  >
    <div class="flex-1 overflow-auto p-4">
      <div class="space-y-6">
        <!-- Top Section: 2 columns 50/50 -->
        <div class="grid grid-cols-2 gap-6">
          <!-- Column 1: Avatar + Color Picker -->
          <div class="space-y-4">
            <!-- Avatar with displayname and email -->
            <div class="flex items-center gap-4">
              <AvatarPreview
                displayName={$form.display_name}
                avatarColor={$form.avatar_color}
                defaultSeed="PB"
              />
              <div>
                <p class="font-medium">
                  {$form.display_name ||
                    $t("system.settings.profile.display_name_placeholder")}
                </p>
                <p class="text-sm text-muted-foreground">
                  {$form.email || $t("system.settings.profile.email_placeholder")}
                </p>
              </div>
            </div>

            <!-- Color Picker -->
            <ColorSelector
              bind:value={$form.avatar_color}
              labelKey="system.settings.profile.avatar_color"
              triggerId="avatar-color-trigger"
            />
          </div>

          <!-- Column 2: Empty -->
          <div></div>
        </div>

        <!-- Form Fields Section: 2 columns 50/50 -->
        <form use:enhance id="profile-form">
          <div class="grid grid-cols-2 gap-6">
            <!-- Column 1: Display Name + Email -->
            <div class="space-y-4">
              <FormField form={superFormObj} name="display_name">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id}
                        required>{$t("system.settings.profile.display_name")}</FormLabel
                      >
                      <TextInput
                        type="text"
                        placeholder={$t(
                          "system.settings.profile.display_name_placeholder",
                        )}
                        bind:value={$form.display_name}
                        {...props}
                        class="mt-2"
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
                      <FormLabel for={props.id}
                        required>{$t("system.settings.profile.email")}</FormLabel
                      >
                      <TextInput
                        type="email"
                        placeholder={$t("system.settings.profile.email_placeholder")}
                        bind:value={$form.email}
                        {...props}
                        class="mt-2"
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
                      <FormLabel for={props.id}>{$t("system.settings.profile.roles")}</FormLabel>
                      <ComboSelect
                        {...props}
                        mode="multi"
                        bind:value={$form.roles}
                        options={availableRoles}
                        disabled
                        placeholder={$t("system.settings.profile.roles_placeholder")}
                      />
                      <TranslatedFormFieldErrors />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>
            </div>

            <!-- Column 2: idp_code, idp_org, idp_username (readonly) -->
            <div class="space-y-4">
              <FormField form={superFormObj} name="idp_code">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id}
                        >{$t("system.settings.profile.idp_code")}</FormLabel
                      >
                      <TextInput
                        type="text"
                        bind:value={$form.idp_code}
                        readonly
                        class="mt-2"
                        {...props}
                        copyTooltipLabel={$t("system.settings.profile.copy_idp_code")}
                      />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <FormField form={superFormObj} name="idp_org">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id}
                        >{$t("system.settings.profile.idp_owner")}</FormLabel
                      >
                      <TextInput
                        type="text"
                        bind:value={$form.idp_org}
                        readonly
                        class="mt-2"
                        {...props}
                        copyTooltipLabel={$t("system.settings.profile.copy_idp_owner")}
                      />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <FormField form={superFormObj} name="idp_username">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id}
                        >{$t("system.settings.profile.idp_name")}</FormLabel
                      >
                      <TextInput
                        type="text"
                        bind:value={$form.idp_username}
                        readonly
                        class="mt-2"
                        {...props}
                        copyTooltipLabel={$t("system.settings.profile.copy_idp_name")}
                      />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <FormField form={superFormObj} name="idp_issuer">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="space-y-2">
                      <FormLabel for={props.id}>{$t("system.settings.profile.idp_issuer")}</FormLabel>
                      <TextInput
                        type="text"
                        bind:value={$form.idp_issuer}
                        readonly
                        class="mt-2"
                        {...props}
                        copyTooltipLabel={$t("system.settings.profile.copy_idp_issuer")}
                      />
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <FormField form={superFormObj} name="idp_is_admin">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="flex items-center space-x-2">
                      <Checkbox {...props} checked={$form.idp_is_admin === true} disabled id={props.id} />
                      <label for={props.id} class="inline-flex items-center gap-1 text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                        {$t("system.settings.profile.idp_admin")}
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

              <FormField form={superFormObj} name="idp_is_verified">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="flex items-center space-x-2">
                      <Checkbox {...props} checked={$form.idp_is_verified === true} disabled id={props.id} />
                      <label for={props.id} class="inline-flex items-center gap-1 text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                        {$t("system.settings.profile.idp_verified")}
                        {#if getColMeta('idp_is_verified')?.tooltip && getColMeta('idp_is_verified')?.show_form_tooltip !== false}
                          <FormLabelWithPriorityHelp
                            text={$t(getColMeta('idp_is_verified')!.tooltip!)}
                            priority={getColMeta('idp_is_verified')?.tooltip_priority}
                            title={getColMeta('idp_is_verified')?.tooltip_title ? $t(getColMeta('idp_is_verified')!.tooltip_title!) : undefined}
                          />
                        {/if}
                      </label>
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <FormField form={superFormObj} name="idp_email_verified">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="flex items-center space-x-2">
                      <Checkbox {...props} checked={$form.idp_email_verified === true} disabled id={props.id} />
                      <label for={props.id} class="inline-flex items-center gap-1 text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                        {$t("system.settings.profile.idp_email_verified")}
                        {#if getColMeta('idp_email_verified')?.tooltip && getColMeta('idp_email_verified')?.show_form_tooltip !== false}
                          <FormLabelWithPriorityHelp
                            text={$t(getColMeta('idp_email_verified')!.tooltip!)}
                            priority={getColMeta('idp_email_verified')?.tooltip_priority}
                            title={getColMeta('idp_email_verified')?.tooltip_title ? $t(getColMeta('idp_email_verified')!.tooltip_title!) : undefined}
                          />
                        {/if}
                      </label>
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>

              <!-- Editable: user may re-arm the auth-method enforcer on their own profile. -->
              <FormField form={superFormObj} name="auth_method_enforcer_dismissed">
                <FormControl>
                  {#snippet children({ props })}
                    <div class="flex items-center space-x-2">
                      <Checkbox {...props} bind:checked={$form.auth_method_enforcer_dismissed} id={props.id} />
                      <label for={props.id} class="inline-flex items-center gap-1 text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                        {$t("system.entities.user_profile.fields.auth_method_enforcer_dismissed")}
                        {#if getColMeta('auth_method_enforcer_dismissed')?.tooltip && getColMeta('auth_method_enforcer_dismissed')?.show_form_tooltip !== false}
                          <FormLabelWithPriorityHelp
                            text={$t(getColMeta('auth_method_enforcer_dismissed')!.tooltip!)}
                            priority={getColMeta('auth_method_enforcer_dismissed')?.tooltip_priority}
                            title={getColMeta('auth_method_enforcer_dismissed')?.tooltip_title ? $t(getColMeta('auth_method_enforcer_dismissed')!.tooltip_title!) : undefined}
                          />
                        {/if}
                      </label>
                    </div>
                  {/snippet}
                </FormControl>
              </FormField>
            </div>
          </div>
        </form>
      </div>
    </div>

  {#snippet footerActions()}
    <Button type="submit" form="profile-form" disabled={!formGuard.canSave}>
      {$t('app.common.save')}
    </Button>
  {/snippet}
</FormPageLayout>
{:else}
  <MetadataLoading entityName="user_profiles" loadingText="Caricamento dei metadati del profilo..." />
{/if}
