<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('page');
  import { onMount } from 'svelte';

  import { t } from '$lib/i18n';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { SvelteSet } from 'svelte/reactivity';
  import AppPageScaffold from '$lib/components/AppPageScaffold.svelte';
  import { Button } from '@primebrick/ui';
  import { TextInput } from '@primebrick/ui';
  import { Label } from '@primebrick/ui';
  import { FormLabelWithPriorityHelp } from '@primebrick/ui';
  import { Checkbox } from '@primebrick/ui';
  import { ComboSelect } from '@primebrick/ui';
  import {
    AnchorTabs,
    AnchorTabsList,
    AnchorTabsTrigger,
    AnchorTabsContent,
    AnchorTabsModeSwitch,
  } from '$lib/components/anchor-tabs';
  import { usePermissionsCatalog } from '$lib/composables/usePermissionsCatalog.svelte';
  import { useRoleMappings } from '$lib/composables/useRoleMappings.svelte';
  import { apiFetch } from '$lib/api';
  import { extJsonParse } from '$lib/api-ext';

  type OrgOption = {
    idp_code: string;
    display_name: string | null;
  };

  let orgs = $state<OrgOption[]>([]);
  let orgsLoading = $state(true);
  let saving = $state(false);

  // Form state
  let idp_role = $state('');
  let idp_org = $state('');
  let label_key = $state('');
  let is_admin = $state(false);
  const selected_permissions = new SvelteSet<string>();
  let errors = $state<Record<string, string>>({});

  const permissionsCatalog = usePermissionsCatalog();
  const roleMappings = useRoleMappings();

  onMount(async () => {
    try {
      const res = await apiFetch('/api/v1/system/organizations/active');
      if (res.ok) {
        const data = await res.text().then((t) => extJsonParse<{ organizations?: OrgOption[] }>(t));
        orgs = (data.organizations ?? []) as OrgOption[];
      }
    } catch (e) {
      logger.error('Failed to load organizations', e);
    } finally {
      orgsLoading = false;
    }
  });

  function togglePermission(code: string) {
    if (selected_permissions.has(code)) {
      selected_permissions.delete(code);
    } else {
      selected_permissions.add(code);
    }
  }

  function toggleModule(code: string) {
    const module_perms = permissionsCatalog.state.modules.find((m) => m.code === code)?.permissions ?? [];
    const all_selected = module_perms.every((p) => selected_permissions.has(p.code));
    if (all_selected) {
      for (const p of module_perms) selected_permissions.delete(p.code);
    } else {
      for (const p of module_perms) selected_permissions.add(p.code);
    }
  }

  function moduleAllSelected(code: string): boolean {
    const module_perms = permissionsCatalog.state.modules.find((m) => m.code === code)?.permissions ?? [];
    return module_perms.length > 0 && module_perms.every((p) => selected_permissions.has(p.code));
  }

  function moduleSomeSelected(code: string): boolean {
    const module_perms = permissionsCatalog.state.modules.find((m) => m.code === code)?.permissions ?? [];
    return module_perms.some((p) => selected_permissions.has(p.code)) && !moduleAllSelected(code);
  }

  function validate(): boolean {
    errors = {};
    if (!idp_role) {
      errors.idp_role = $t('system.settings.roles.validation.idp_role_required');
    } else if (!/^[a-z0-9_]+$/.test(idp_role)) {
      errors.idp_role = $t('system.settings.roles.validation.idp_role_format');
    }
    if (!idp_org) {
      errors.idp_org = $t('system.settings.roles.validation.idp_org_required');
    }
    return Object.keys(errors).length === 0;
  }

  async function handleSubmit() {
    if (!validate()) return;
    saving = true;
    const result = await roleMappings.create({
      idp_role,
      idp_org,
      label_key: label_key || undefined,
      is_admin,
      permissions: Array.from(selected_permissions),
    });
    saving = false;
    if (result) {
      goto(resolve('/system/settings/roles'));
    }
  }

  function handleCancel() {
    goto(resolve('/system/settings/roles'));
  }
</script>



<AppPageScaffold>

  <p class="text-sm text-muted-foreground mb-4">{$t('system.settings.roles.create_subtitle')}</p>

  <AnchorTabs value="details">
    <div class="flex items-center justify-between gap-4">
      <AnchorTabsList>
        <AnchorTabsTrigger value="details">{$t('system.settings.roles.tab_details')}</AnchorTabsTrigger>
        <AnchorTabsTrigger value="permissions">{$t('system.settings.roles.tab_permissions')}</AnchorTabsTrigger>
      </AnchorTabsList>
      <AnchorTabsModeSwitch
        label_show_all={$t('system.settings.roles.mode_show_all')}
        label_hide={$t('system.settings.roles.mode_hide')}
      />
    </div>

    <AnchorTabsContent value="details">
      <div class="space-y-6 max-w-2xl pt-6">
        <div class="space-y-2">
          <Label for="idp_role">
            {$t('system.settings.roles.field_idp_role')}
            <FormLabelWithPriorityHelp
              text={$t('system.settings.roles.field_idp_role_hint')}
              priority="HINT"
            />
          </Label>
          <TextInput
            id="idp_role"
            bind:value={idp_role}
            placeholder="e.g. sales_manager"
            class="font-mono"
            aria-invalid={!!errors.idp_role}
            data-testid="roles-form-idp-role"
          />
          {#if errors.idp_role}
            <p class="text-sm text-destructive">{errors.idp_role}</p>
          {/if}
        </div>

        <div class="space-y-2">
          <Label for="idp_org">
            {$t('system.settings.roles.field_idp_org')}
            <FormLabelWithPriorityHelp
              text={$t('system.settings.roles.field_idp_org_hint')}
              priority="INFORMATION"
            />
          </Label>
          <ComboSelect
            mode="single"
            value={idp_org}
            onChange={(v) => (idp_org = v as string)}
            options={orgs}
            valueField="idp_code"
            labelField="idp_code"
            placeholder={$t('system.settings.roles.field_idp_org_placeholder')}
            loading={orgsLoading}
            searchable
            data-testid="roles-form-idp-org"
          />
          {#if errors.idp_org}
            <p class="text-sm text-destructive">{errors.idp_org}</p>
          {/if}
        </div>

        <div class="space-y-2">
          <Label for="label_key">
            {$t('system.settings.roles.field_label_key')}
            <FormLabelWithPriorityHelp
              text={$t('system.settings.roles.field_label_key_hint')}
              priority="HINT"
            />
          </Label>
          <TextInput
            id="label_key"
            bind:value={label_key}
            placeholder="e.g. app.auth.roles.sales_manager"
            class="font-mono"
            data-testid="roles-form-label-key"
          />
        </div>

        <div class="flex items-center gap-3">
          <Checkbox
            id="is_admin"
            bind:checked={is_admin}
            data-testid="roles-form-is-admin"
          />
          <Label for="is_admin" class="cursor-pointer">
            {$t('system.settings.roles.field_is_admin')}
            <FormLabelWithPriorityHelp
              text={$t('system.settings.roles.field_is_admin_hint')}
              priority="INFORMATION"
            />
          </Label>
        </div>
      </div>
    </AnchorTabsContent>

    <AnchorTabsContent value="permissions">
      <div class="space-y-6 pt-6">
        {#if permissionsCatalog.state.loading}
          <p class="text-sm text-muted-foreground">{$t('system.settings.roles.permissions_loading')}</p>
        {:else if permissionsCatalog.state.modules.length === 0}
          <p class="text-sm text-muted-foreground">{$t('system.settings.roles.permissions_empty')}</p>
        {:else}
          {#each permissionsCatalog.state.modules as module (module.code)}
            <div class="rounded-md border" data-testid={`roles-perm-module-${module.code}`}>
              <div class="flex items-center gap-3 border-b px-4 py-3">
                <Checkbox
                  id={`module-${module.code}`}
                  checked={moduleAllSelected(module.code)}
                  indeterminate={moduleSomeSelected(module.code)}
                  onCheckedChange={() => toggleModule(module.code)}
                  data-testid={`roles-perm-module-toggle-${module.code}`}
                />
                <Label for={`module-${module.code}`} class="cursor-pointer font-medium">
                  {$t(module.label_key)}
                </Label>
                <span class="text-xs text-muted-foreground">
                  ({module.permissions.filter((p) => selected_permissions.has(p.code)).length}/{module.permissions.length})
                </span>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 p-4">
                {#each module.permissions as perm (perm.code)}
                  <label class="flex items-center gap-2 text-sm cursor-pointer">
                    <Checkbox
                      checked={selected_permissions.has(perm.code)}
                      onCheckedChange={() => togglePermission(perm.code)}
                      data-testid={`roles-perm-${perm.code}`}
                    />
                    <span class="font-mono text-xs">{$t(perm.label_key)}</span>
                  </label>
                {/each}
              </div>
            </div>
          {/each}
        {/if}
      </div>
    </AnchorTabsContent>
  </AnchorTabs>

  <div class="flex items-center justify-end gap-2 pt-6 border-t mt-6">
    <Button variant="outline" onclick={handleCancel} disabled={saving} data-testid="roles-form-cancel">
      {$t('app.common.cancel')}
    </Button>
    <Button onclick={handleSubmit} disabled={saving} data-testid="roles-form-submit">
      {saving ? $t('app.common.saving') : $t('system.settings.roles.create')}
    </Button>
  </div>
</AppPageScaffold>
