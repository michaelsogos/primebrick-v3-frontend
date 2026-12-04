<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('MfaManagement');
  import { onMount } from "svelte";
  import { apiFetch } from "$lib/api";
  import { pushNotification } from "$lib/errors/app-errors";
  import { Button } from '@primebrick/ui';
  import { TextInput } from "@primebrick/ui";
  import { OtpInput } from '@primebrick/ui';
  import { useOtpInput } from '@primebrick/ui';
  import { Label } from "@primebrick/ui";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "$lib/components/ui/card";
  import { DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@primebrick/ui';
  import { BorderedDialog } from '@primebrick/ui';
  import { t } from "$lib/i18n";
  import { authConfigState, loadAuthConfig } from "$lib/auth-config-store.svelte";
  import { Smartphone } from '@primebrick/ui/vendor/lucide';
  import { Plus } from '@primebrick/ui/vendor/lucide';
  import { Trash2 } from '@primebrick/ui/vendor/lucide';
  import { QrCode } from '@primebrick/ui/vendor/lucide';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import LoadingWatermark from "./LoadingWatermark.svelte";
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import type { RFC7807Error } from '$lib/errors/rfc7807';

  // Trigger the auth config fetch to check if MFA is enabled.
  void loadAuthConfig();
  const mfaEnabled = $derived(authConfigState.config?.enable_mfa ?? false);

  interface MfaFactorInfo {
    uuid: string;
    factor_type: string;
    label: string | null;
    is_enabled: boolean;
    is_preferred: boolean;
    last_used_at: string | null;
    created_at: string;
  }

  let factors = $state<MfaFactorInfo[]>([]);
  let loading = $state(false);
  let enrolling = $state(false);
  let deletingUuid = $state<string | null>(null);

  // Enrollment dialog state
  let enrollDialogOpen = $state(false);
  let enrollStep = $state<"qr" | "verify">("qr");
  let enrollmentToken = $state("");
  let secret = $state("");
  let qrCodeUrl = $state("");
  let recoveryCodes = $state<string[]>([]);
  let enrollLabel = $state("");
  let enrollError = $state<string | null>(null);
  const otp = useOtpInput({ onSubmit: () => finishEnrollment(), disabled: () => enrolling });

  // Delete dialog state
  let deleteDialogOpen = $state(false);
  let deleteTargetUuid = $state<string | null>(null);

  async function loadFactors() {
    loading = true;
    try {
      const resp = await apiFetch("/api/v1/auth/mfa/factors");
      if (resp.ok) {
        const data = await resp.text().then((t) => extJsonParse<{ factors?: MfaFactorInfo[] }>(t));
        factors = (data.factors ?? []) as MfaFactorInfo[];
      }
    } catch (error) {
      logger.error("[MfaManagement] Failed to load factors:", error);
    } finally {
      loading = false;
    }
  }

  async function startEnrollment() {
    enrolling = true;
    enrollError = null;
    otp.reset();
    enrollLabel = "";
    try {
      const resp = await apiFetch("/api/v1/auth/mfa/enroll/begin", { method: "POST" });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...err, toast: false });
        return;
      }
      const data = await resp.text().then((t) => extJsonParse<{ enrollment_token: string; secret: string; qr_code_url: string; recovery_codes?: string[] }>(t));
      enrollmentToken = data.enrollment_token;
      secret = data.secret;
      qrCodeUrl = data.qr_code_url;
      recoveryCodes = data.recovery_codes ?? [];
      enrollStep = "qr";
      enrollDialogOpen = true;
    } catch (error) {
      logger.error("[MfaManagement] Failed to start enrollment:", error);
      pushNotification({
        impact: "HIGH",
        message: $t("app.auth.mfa.enrollment_error"),
        scope: "auth",
      });
    } finally {
      enrolling = false;
    }
  }

  async function finishEnrollment() {
    if (otp.code.length !== 6) {
      enrollError = $t("app.auth.mfa.code_required");
      return;
    }
    enrolling = true;
    enrollError = null;
    try {
      const resp = await apiFetch("/api/v1/auth/mfa/enroll/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: extJsonStringify({
          enrollment_token: enrollmentToken,
          passcode: otp.code,
          label: enrollLabel || undefined,
        }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        enrollError = err.detail || $t("app.auth.mfa.invalid_code");
        otp.reset();
        return;
      }
      pushNotification({
        impact: "NONE",
        message: $t("app.auth.mfa.enrollment_success"),
        scope: "auth",
      });
      enrollDialogOpen = false;
      // Clear the OTP before loadFactors() re-renders: bits-ui PinInput
      // re-fires onComplete during the effect flush when the bound value is
      // still complete, which would submit a second enroll/finish with the
      // already-consumed token (MFA_ENROLLMENT_TOKEN_INVALID).
      otp.reset();
      enrollmentToken = "";
      await loadFactors();
    } catch (error) {
      logger.error("[MfaManagement] Failed to finish enrollment:", error);
      enrollError = $t("app.auth.mfa.connection_error");
    } finally {
      enrolling = false;
    }
  }

  function confirmDelete(uuid: string) {
    deleteTargetUuid = uuid;
    deleteDialogOpen = true;
  }

  async function doDelete() {
    if (!deleteTargetUuid) return;
    deletingUuid = deleteTargetUuid;
    try {
      const resp = await apiFetch(`/api/v1/auth/mfa/factors/${encodeURIComponent(deleteTargetUuid)}`, {
        method: "DELETE",
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...err, toast: false });
        return;
      }
      pushNotification({
        impact: "NONE",
        message: $t("app.auth.mfa.delete_success"),
        scope: "auth",
      });
      await loadFactors();
    } catch (error) {
      logger.error("[MfaManagement] Failed to delete factor:", error);
      pushNotification({
        impact: "HIGH",
        message: $t("app.auth.mfa.delete_error"),
        scope: "auth",
      });
    } finally {
      deletingUuid = null;
      deleteDialogOpen = false;
      deleteTargetUuid = null;
    }
  }

  let factorsLoaded = $state(false);

  onMount(() => {
    if (mfaEnabled) {
      factorsLoaded = true;
      void loadFactors();
    } else {
      loading = false;
    }
  });

  // Load factors once when MFA becomes enabled (e.g. auth config loaded after mount)
  $effect(() => {
    if (mfaEnabled && !factorsLoaded && !loading) {
      factorsLoaded = true;
      void loadFactors();
    }
  });
</script>

<Card>
  <CardHeader>
    <CardTitle class="flex items-center gap-2">
      <ShieldCheck class="size-5" />
      {$t("app.auth.mfa.title")}
    </CardTitle>
    <CardDescription>{$t("app.auth.mfa.description")}</CardDescription>
  </CardHeader>
  <CardContent class="space-y-4">
    {#if !authConfigState.loaded || loading || (mfaEnabled && !factorsLoaded)}
      <LoadingWatermark
        icon={ShieldCheck}
        titleKey="app.auth.mfa.loading_title"
        hintKey="app.auth.mfa.loading_hint"
      />
    {:else if !mfaEnabled}
      <div class="grid min-h-56 place-items-center p-3" data-testid="mfa-management-disabled">
        <div class="relative flex flex-col items-center gap-2 text-center">
          <div class="pb-watermark-empty">
            <ShieldCheck class="size-20 text-muted-foreground" />
          </div>
          <div class="text-sm font-medium text-muted-foreground">
            {$t("app.auth.mfa.disabled_title")}
          </div>
          <div class="text-xs text-muted-foreground">
            {$t("app.auth.mfa.disabled_hint")}
          </div>
        </div>
      </div>
    {:else if factors.length === 0}
      <div class="grid min-h-56 place-items-center p-3" data-testid="mfa-management-empty">
        <div class="relative flex flex-col items-center gap-2 text-center">
          <div class="pb-watermark-empty">
            <ShieldCheck class="size-20 text-muted-foreground" />
          </div>
          <div class="text-sm font-medium text-muted-foreground">
            {$t("app.auth.mfa.empty_title")}
          </div>
          <div class="text-xs text-muted-foreground">
            {$t("app.auth.mfa.empty_hint")}
          </div>
        </div>
      </div>
    {:else}
      <ul class="space-y-2" data-testid="mfa-management-list">
        {#each factors as factor (factor.uuid)}
          <li
            class="flex items-start justify-between rounded-md border-primary-gradient px-3 py-2"
            data-testid="mfa-management-item"
            data-factor-uuid={factor.uuid}
          >
            <div class="flex items-start gap-2 min-w-0">
              <Smartphone class="size-5 text-muted-foreground shrink-0 mt-0.5" />
              <div class="flex flex-col min-w-0">
                <span class="text-sm font-medium truncate">
                  {factor.label || $t("app.auth.mfa.default_label")}
                </span>
                <span class="text-xs text-muted-foreground">
                  {$t("app.auth.mfa.factor_type")}: {factor.factor_type.toUpperCase()}
                  {#if factor.is_preferred}
                    <span class="ml-1 text-primary">• {$t("app.auth.mfa.preferred")}</span>
                  {/if}
                </span>
                {#if factor.last_used_at}
                  <span class="text-xs text-muted-foreground">
                    {$t("app.auth.mfa.last_used")}: {new Date(factor.last_used_at).toLocaleDateString()}
                  </span>
                {/if}
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onclick={() => confirmDelete(factor.uuid)}
              disabled={deletingUuid === factor.uuid}
              data-testid="mfa-delete-button"
              aria-label={$t("app.auth.mfa.delete")}
            >
              {#if deletingUuid === factor.uuid}
                <Spinner class="size-4" />
              {:else}
                <Trash2 class="size-4" />
              {/if}
              <span class="sr-only">{$t("app.auth.mfa.delete")}</span>
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
  </CardContent>
  <CardFooter class="bg-muted/50 border-t p-4 -mb-6 justify-end gap-2 rounded-b-xl">
    <Button onclick={startEnrollment} disabled={enrolling || !mfaEnabled} data-testid="mfa-enroll-button">
      {#if enrolling}
        <Spinner class="mr-2" />
      {:else}
        <Plus class="size-4 mr-2" />
      {/if}
      {$t("app.auth.mfa.enroll_button")}
    </Button>
  </CardFooter>
</Card>

  <!-- Enrollment Dialog -->
  <BorderedDialog bind:open={enrollDialogOpen} severity="primary" tone="soft" class="sm:max-w-md"
    onOpenAutoFocus={(e: Event) => {
      // Focus the OTP hidden input so the user can type/paste without the mouse.
      e.preventDefault();
      document.querySelector<HTMLElement>('[data-pin-input-input]')?.focus();
    }}>
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <QrCode class="size-5" />
          {$t("app.auth.mfa.enroll_dialog_title")}
        </DialogTitle>
        <DialogDescription>
          {#if enrollStep === "qr"}
            {$t("app.auth.mfa.enroll_step_qr")}
          {:else}
            {$t("app.auth.mfa.enroll_step_verify")}
          {/if}
        </DialogDescription>
      </DialogHeader>

      {#if enrollStep === "qr"}
        <div class="space-y-4">
          <div class="flex justify-center">
            <img
              src={`https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qrCodeUrl)}`}
              alt="OTP QR Code®"
              class="rounded-lg border"
              width="200"
              height="200"
            />
          </div>
          <div class="space-y-2">
            <p class="text-xs text-muted-foreground">{$t("app.auth.mfa.manual_entry")}:</p>
            <code class="block bg-muted px-2 py-1 rounded text-xs font-mono break-all" data-testid="mfa-enroll-secret">{secret}</code>
          </div>
          {#if recoveryCodes.length > 0}
            <div class="space-y-2">
              <p class="text-xs text-muted-foreground">{$t("app.auth.mfa.recovery_codes")}:</p>
              <div class="bg-muted rounded p-2 space-y-1">
                {#each recoveryCodes as code (code)}
                  <code class="block text-xs font-mono">{code}</code>
                {/each}
              </div>
              <p class="text-xs text-destructive">{$t("app.auth.mfa.recovery_codes_warning")}</p>
            </div>
          {/if}
          <Button onclick={() => (enrollStep = "verify")} class="w-full" data-testid="mfa-enroll-continue-button">
            {$t("app.auth.mfa.continue")}
          </Button>
        </div>
      {:else}
        <div class="space-y-4">
          <div class="space-y-2">
            <Label for="mfa-enroll-label">{$t("app.auth.mfa.label")}</Label>
            <TextInput
              id="mfa-enroll-label"
              type="text"
              maxlength={100}
              placeholder={$t("app.auth.mfa.label_placeholder")}
              bind:value={enrollLabel}
              data-testid="mfa-enroll-label-input"
            />
          </div>
          <div class="space-y-2">
            <Label for="mfa-enroll-code">{$t("app.auth.mfa.verify_code")}</Label>
            <OtpInput
              id="mfa-enroll-code"
              data-testid="mfa-enroll-code-input"
              bind:value={otp.code}
              onsubmit={otp.requestSubmit}
              disabled={enrolling}
            />
          </div>
          {#if enrollError}
            <p class="text-sm text-destructive">{enrollError}</p>
          {/if}
          <Button onclick={finishEnrollment} disabled={enrolling} class="w-full" data-testid="mfa-enroll-finish-button">
            {#if enrolling}
              <Spinner class="size-4 mr-2" />
            {/if}
            {$t("app.auth.mfa.verify_and_enable")}
          </Button>
        </div>
      {/if}
  </BorderedDialog>

  <!-- Delete Confirmation Dialog -->
  <BorderedDialog bind:open={deleteDialogOpen} severity="destructive" class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{$t("app.auth.mfa.delete_dialog_title")}</DialogTitle>
        <DialogDescription>{$t("app.auth.mfa.delete_dialog_description")}</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="outline" onclick={() => (deleteDialogOpen = false)} data-testid="mfa-delete-cancel-button">
          {$t("app.common.cancel")}
        </Button>
        <Button variant="destructive" onclick={doDelete} data-testid="mfa-delete-confirm-button">
          {$t("app.auth.mfa.delete")}
        </Button>
      </DialogFooter>
  </BorderedDialog>
