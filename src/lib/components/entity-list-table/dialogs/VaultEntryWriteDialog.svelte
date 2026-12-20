<script lang="ts" generics="TRow extends Record<string, unknown>">
  /**
   * VaultEntryWriteDialog — the vault write ceremony (arch-object-storage
   * lane S-VAULT). Birth and rotation are ONE operation (write IS rotation,
   * ratified design D-V3-1): the same surface serves both — opened bare it
   * is a birth, opened from a row it is a rotation with scope+key LOCKED
   * (a typo can never splinter a new key).
   *
   * The ceremony posts the governed `write_vault_entry` action — never the
   * naked entity CRUD (physically unregistered): the server seals the value
   * BEFORE persistence and no shape ever serves it back. With the generate
   * option the server mints a high-entropy value returned exactly once in
   * the response — the dialog swaps to the display-once reveal (the value
   * exists in this dialog alone in the universe, never in the list, never
   * in the audit, never retrievable again).
   */
  import { t } from '$lib/i18n';
  import { Button, Label, Dialog, BorderedDialog, Checkbox, TextInput } from '@primebrick/ui';
  import * as Password from '$lib/components/ui/password';
  import { pushNotification } from '$lib/errors/app-errors';
  import { apiFetch } from '$lib/api';
  import type { RFC7807Error } from '$lib/errors/rfc7807';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import { actionColorButtonVariant } from '@primebrick/ui';
  import type { ActionChrome } from '../types';

  interface VaultEntryWriteDialogProps<TRow extends Record<string, unknown>> {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    /** The row being rotated — null means BIRTH mode (new key authored). */
    row: TRow | null;
    /** Broadcast channel the owning list listens on — a successful write
     *  refreshes the browse (the new current revision must appear). */
    syncChannel: string;
    chrome?: ActionChrome;
  }

  let {
    open = $bindable(),
    onOpenChange,
    row,
    syncChannel,
    chrome,
  }: VaultEntryWriteDialogProps<TRow> = $props();

  let severity = $derived(chrome?.color ?? 'warning');
  let rotating = $derived(row !== null);

  let scope = $state('global');
  let key = $state('');
  let secretValue = $state('');
  let generate = $state(false);
  let isSubmitting = $state(false);
  /** The display-once reveal — populated ONLY from the write response when
   *  the server generated the value; its presence swaps the dialog face. */
  let revealedValue = $state<string | null>(null);
  let copied = $state(false);

  $effect(() => {
    if (open) {
      scope = rotating ? String((row as Record<string, unknown>).scope ?? 'global') : 'global';
      key = rotating ? String((row as Record<string, unknown>).key ?? '') : '';
      secretValue = '';
      generate = false;
      revealedValue = null;
      copied = false;
    }
  });

  let canSubmit = $derived(
    !isSubmitting &&
    scope.trim().length > 0 &&
    key.trim().length >= 2 &&
    (generate || secretValue.length > 0)
  );

  async function handleSubmit() {
    if (!canSubmit) return;
    isSubmitting = true;
    try {
      const entity: Record<string, unknown> = { key: key.trim(), scope: scope.trim() };
      if (generate) entity.generate = true;
      else entity.ciphertext = secretValue;

      // One machinery, two intent declarations: rotation rides the rotate
      // endpoint (the row action's backing route — the server rejects birth
      // through it, so a typo can never splinter), birth rides write.
      const endpoint = rotating
        ? '/svc/avalon/api/v1/actions/rotate_vault_entry'
        : '/svc/avalon/api/v1/actions/write_vault_entry';
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({ entity }),
      });

      if (!res.ok) {
        const errData = await res.text().then((text) => extJsonParse<unknown>(text)) as RFC7807Error & Record<string, unknown>;
        pushNotification(errData);
        return;
      }

      const out = await res.text().then((text) => extJsonParse<Record<string, unknown>>(text));
      try {
        new BroadcastChannel(syncChannel).postMessage('refresh');
      } catch { /* channel is a courtesy — never block the ceremony */ }

      if (typeof out?.generated_value === 'string' && out.generated_value.length > 0) {
        // Display-once — the value exists in exactly this dialog face. The
        // success toast is deliberately NOT fired here: the reveal IS the
        // outcome, a toast would be noise next to it.
        revealedValue = out.generated_value;
        return;
      }

      pushNotification({
        impact: 'NONE',
        messageKey: 'avalon.vault.write.success',
        scope: $t('avalon.entities.vault_entry.singular'),
        toast: true,
      });
      closeDialog();
    } catch (e) {
      pushNotification({
        impact: 'HIGH',
        message: e instanceof Error ? e.message : String(e),
        scope: $t('avalon.entities.vault_entry.singular'),
        toast: true,
      });
    } finally {
      isSubmitting = false;
    }
  }

  async function copyRevealed() {
    if (!revealedValue) return;
    try {
      await navigator.clipboard.writeText(revealedValue);
      copied = true;
    } catch { /* clipboard permission — the value stays selectable */ }
  }

  function closeDialog() {
    open = false;
    onOpenChange?.(false);
  }
</script>

<BorderedDialog bind:open={open} {onOpenChange} {severity} class="sm:max-w-md" showCloseButton={false}>
  {#if revealedValue === null}
    <Dialog.Header class="pb-4">
      <Dialog.Title>
        {$t(rotating ? 'avalon.vault.write.title_rotate' : 'avalon.vault.write.title_new')}
      </Dialog.Title>
      <Dialog.Description>
        {$t(rotating ? 'avalon.vault.write.description_rotate' : 'avalon.vault.write.description_new', rotating ? { key } : undefined)}
      </Dialog.Description>
    </Dialog.Header>
    <div class="space-y-4 py-2">
      <div class="space-y-2">
        <Label for="vault-write-scope" class="text-sm font-medium leading-none">
          {$t('avalon.entities.vault_entry.fields.scope')}
          <span class="text-destructive">*</span>
        </Label>
        <TextInput
          id="vault-write-scope"
          name="scope"
          bind:value={scope}
          disabled={isSubmitting || rotating}
          readonly={rotating}
        />
      </div>
      <div class="space-y-2">
        <Label for="vault-write-key" class="text-sm font-medium leading-none">
          {$t('avalon.entities.vault_entry.fields.key')}
          <span class="text-destructive">*</span>
        </Label>
        <TextInput
          id="vault-write-key"
          name="key"
          bind:value={key}
          disabled={isSubmitting || rotating}
          readonly={rotating}
        />
      </div>
      <div class="flex items-start gap-3 pt-1">
        <Checkbox
          id="vault-write-generate"
          checked={generate}
          onCheckedChange={(checked) => { generate = checked === true; }}
          disabled={isSubmitting}
          class="mt-1"
        />
        <div class="min-w-0">
          <Label for="vault-write-generate" class="text-sm font-medium leading-none">
            {$t('avalon.vault.write.generate_label')}
          </Label>
          <p class="text-sm text-muted-foreground mt-1">{$t('avalon.vault.write.generate_help')}</p>
        </div>
      </div>
      {#if !generate}
        <div class="space-y-2">
          <Label for="vault-write-value" class="text-sm font-medium leading-none">
            {$t('avalon.entities.vault_entry.fields.ciphertext')}
            <span class="text-destructive">*</span>
          </Label>
          <Password.PasswordInput
            id="vault-write-value"
            name="ciphertext"
            bind:value={secretValue}
            placeholder={$t('avalon.vault.write.value_placeholder')}
            disabled={isSubmitting}
            autocomplete="off"
          />
        </div>
      {/if}
    </div>
    <Dialog.Footer class="gap-2 sm:space-x-0">
      <Button
        variant="secondary-outline"
        class="hover:scale-105 transition-all"
        onclick={closeDialog}
        disabled={isSubmitting}
      >
        {$t('app.common.cancel')}
      </Button>
      <Button
        variant={actionColorButtonVariant(severity)}
        class="hover:scale-105 transition-all"
        onclick={handleSubmit}
        disabled={!canSubmit}
      >
        {#if isSubmitting}
          {$t('app.common.saving')}
        {:else}
          {$t(rotating ? 'avalon.vault.write.submit_rotate' : 'avalon.vault.write.submit')}
        {/if}
      </Button>
    </Dialog.Footer>
  {:else}
    <Dialog.Header class="pb-4">
      <Dialog.Title>{$t('avalon.vault.reveal.title')}</Dialog.Title>
      <Dialog.Description>{$t('avalon.vault.reveal.warning')}</Dialog.Description>
    </Dialog.Header>
    <div class="space-y-4 py-2">
      <div class="rounded-md border border-warning/40 bg-warning/10 p-3">
        <code class="block break-all font-mono text-sm select-all">{revealedValue}</code>
      </div>
    </div>
    <Dialog.Footer class="gap-2 sm:space-x-0">
      <Button
        variant="secondary-outline"
        class="hover:scale-105 transition-all"
        onclick={copyRevealed}
      >
        {copied ? $t('avalon.vault.reveal.copied') : $t('app.common.copy')}
      </Button>
      <Button
        variant={actionColorButtonVariant(severity)}
        class="hover:scale-105 transition-all"
        onclick={closeDialog}
      >
        {$t('app.common.close')}
      </Button>
    </Dialog.Footer>
  {/if}
</BorderedDialog>
