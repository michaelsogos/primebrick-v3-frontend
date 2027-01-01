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
  import { bumpAuthMethodsVersion, authMethodsInvalidationStore } from "$lib/auth-methods-invalidation-store.svelte";
  import { authErrorKeyFor } from "$lib/auth/error-copy";
  import { authConfigState, loadAuthConfig, isMethodAvailable } from "$lib/auth-config-store.svelte";
  import { Smartphone } from '@primebrick/ui/vendor/lucide';
  import { Plus } from '@primebrick/ui/vendor/lucide';
  import { Trash2 } from '@primebrick/ui/vendor/lucide';
  import { QrCode } from '@primebrick/ui/vendor/lucide';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import { Copy } from '@primebrick/ui/vendor/lucide';
  import { Download } from '@primebrick/ui/vendor/lucide';
  import { CircleCheck } from '@primebrick/ui/vendor/lucide';
  import LoadingWatermark from "./LoadingWatermark.svelte";
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import type { RFC7807Error } from '$lib/errors/rfc7807';

  // Trigger the auth config fetch to check if MFA is enabled.
  void loadAuthConfig();
  const mfaEnabled = $derived(isMethodAvailable(authConfigState.config?.mfa_policy));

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

  // Enrollment dialog state — the custody ceremony (W3.5-A, same security
  // design as the KMS key custody ceremony): the factor activates ONLY after
  // custody of the recovery codes is proven. intro collects the identity
  // re-proof (password — the begin is a sensitive ceremony); qr shows the scan
  // surface and the codes with copy/download; verify collects the TWO proofs
  // together — the 6-digit app code and one recovery code retyped (the
  // custody echo, mandatory, never optional).
  let enrollDialogOpen = $state(false);
  let enrollStep = $state<"intro" | "qr" | "verify">("intro");
  let currentPassword = $state("");
  let enrollmentToken = $state("");
  let secret = $state("");
  let qrImageDataUri = $state("");
  let recoveryCodes = $state<string[]>([]);
  let recoveryEcho = $state("");
  let enrollLabel = $state("");
  let enrollError = $state<string | null>(null);
  let codesCopied = $state(false);
  // Auto-submit fires ONLY when both proofs of the ceremony are present —
  // the 6th digit alone never submits a half-complete ceremony.
  const otp = useOtpInput({ onSubmit: () => { if (recoveryEcho.trim()) void finishEnrollment(); }, disabled: () => enrolling });

  // Delete dialog state — factor removal re-proves identity AND the second
  // factor (ratifica A): password + a valid TOTP or recovery code.
  let deleteDialogOpen = $state(false);
  let deleteTargetUuid = $state<string | null>(null);
  let deletePassword = $state("");
  let deletePasscode = $state("");
  let deleteError = $state<string | null>(null);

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

  function openEnrollment() {
    otp.reset();
    enrollLabel = "";
    recoveryEcho = "";
    currentPassword = "";
    enrollError = null;
    codesCopied = false;
    enrollStep = "intro";
    enrollDialogOpen = true;
  }

  async function startEnrollment() {
    if (!currentPassword) {
      enrollError = $t("app.auth.mfa.password_required");
      return;
    }
    enrolling = true;
    enrollError = null;
    try {
      const resp = await apiFetch("/api/v1/auth/mfa/enroll/begin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: extJsonStringify({ current_password: currentPassword }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        enrollError = authErrorKeyFor(err) ? $t(authErrorKeyFor(err)!) : (err.detail || $t("app.auth.mfa.enrollment_error"));
        return;
      }
      const data = await resp.text().then((t) => extJsonParse<{ enrollment_token: string; secret: string; qr_image_data_uri: string; recovery_codes?: string[] }>(t));
      enrollmentToken = data.enrollment_token;
      secret = data.secret;
      qrImageDataUri = data.qr_image_data_uri;
      recoveryCodes = data.recovery_codes ?? [];
      // the password never outlives the begin — it was the identity re-proof,
      // not a session artifact.
      currentPassword = "";
      enrollStep = "qr";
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

  async function copyRecoveryCodes() {
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      codesCopied = true;
      setTimeout(() => (codesCopied = false), 2500);
    } catch {
      pushNotification({ impact: "LOW", message: $t("app.auth.mfa.copy_failed"), scope: "auth" });
    }
  }

  function downloadRecoveryCodes() {
    const blob = new Blob([recoveryCodes.join("\n") + "\n"], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "primebrick-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function finishEnrollment() {
    if (otp.code.length !== 6) {
      enrollError = $t("app.auth.mfa.code_required");
      return;
    }
    if (!recoveryEcho.trim()) {
      enrollError = $t("app.auth.mfa.recovery_echo_required");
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
          recovery_echo: recoveryEcho.trim(),
          label: enrollLabel || undefined,
        }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        enrollError = authErrorKeyFor(err) ? $t(authErrorKeyFor(err)!) : (err.detail || $t("app.auth.mfa.invalid_code"));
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
      bumpAuthMethodsVersion();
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
    deletePassword = "";
    deletePasscode = "";
    deleteError = null;
    deleteDialogOpen = true;
  }

  async function doDelete() {
    if (!deleteTargetUuid) return;
    if (!deletePassword || !deletePasscode.trim()) {
      deleteError = $t("app.auth.mfa.delete_proofs_required");
      return;
    }
    deletingUuid = deleteTargetUuid;
    deleteError = null;
    try {
      const resp = await apiFetch(`/api/v1/auth/mfa/factors/${encodeURIComponent(deleteTargetUuid)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: extJsonStringify({ current_password: deletePassword, passcode: deletePasscode.trim() }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        deleteError = err.detail || $t("app.auth.mfa.delete_error");
        return;
      }
      pushNotification({
        impact: "NONE",
        message: $t("app.auth.mfa.delete_success"),
        scope: "auth",
      });
      deleteDialogOpen = false;
      deleteTargetUuid = null;
      bumpAuthMethodsVersion();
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

  // Live invalidation — an enrollment/removal anywhere in the app (e.g. the
  // auth-method enforcer dialog completing over this very page) bumps the
  // shared version; every mounted surface reloads, no manual refresh needed.
  let seenInvalidationVersion = $state(authMethodsInvalidationStore.version);
  $effect(() => {
    const v = authMethodsInvalidationStore.version;
    if (v !== seenInvalidationVersion) {
      seenInvalidationVersion = v;
      if (mfaEnabled) void loadFactors();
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
    <Button onclick={openEnrollment} disabled={enrolling || !mfaEnabled} data-testid="mfa-enroll-button">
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
          {#if enrollStep === "intro"}
            {$t("app.auth.mfa.enroll_step_intro")}
          {:else if enrollStep === "qr"}
            {$t("app.auth.mfa.enroll_step_qr")}
          {:else}
            {$t("app.auth.mfa.enroll_step_verify")}
          {/if}
        </DialogDescription>
      </DialogHeader>

      {#if enrollStep === "intro"}
        <!-- Identity re-proof — the enrollment is a sensitive ceremony: the
             password opens it (never stored, never reused beyond the begin). -->
        <div class="space-y-4">
          <div class="space-y-2">
            <Label for="mfa-enroll-password">{$t("app.auth.mfa.current_password")}</Label>
            <TextInput
              id="mfa-enroll-password"
              data-testid="mfa-enroll-password-input"
              type="password"
              autocomplete="current-password"
              bind:value={currentPassword}
              disabled={enrolling}
            />
            <p class="text-xs text-muted-foreground">{$t("app.auth.mfa.current_password_help")}</p>
          </div>
          {#if enrollError}
            <p class="text-sm text-destructive" data-testid="mfa-enroll-error">{enrollError}</p>
          {/if}
          <Button onclick={startEnrollment} disabled={enrolling || !currentPassword} class="w-full" data-testid="mfa-enroll-begin-button">
            {#if enrolling}
              <Spinner class="size-4 mr-2" />
            {/if}
            {$t("app.auth.mfa.enroll_button")}
          </Button>
        </div>
      {:else if enrollStep === "qr"}
        <div class="space-y-4">
          <div class="flex justify-center">
            <!-- In-perimeter QR: the engine emits the image itself as a
                 data-uri — rendered directly, never re-encoded, never
                 transiting third parties. -->
            <img
              src={qrImageDataUri}
              alt="OTP QR Code®"
              class="rounded-lg border bg-white p-2"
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
              <div class="bg-muted rounded p-2 grid grid-cols-2 gap-x-4 gap-y-1" data-testid="mfa-recovery-codes">
                {#each recoveryCodes as code (code)}
                  <code class="block text-xs font-mono">{code}</code>
                {/each}
              </div>
              <div class="flex gap-2">
                <Button variant="outline" size="sm" onclick={copyRecoveryCodes} data-testid="mfa-copy-codes-button">
                  {#if codesCopied}
                    <CircleCheck class="size-4 mr-1.5 text-emerald-500" />
                    {$t("app.auth.mfa.codes_copied")}
                  {:else}
                    <Copy class="size-4 mr-1.5" />
                    {$t("app.auth.mfa.copy_codes")}
                  {/if}
                </Button>
                <Button variant="outline" size="sm" onclick={downloadRecoveryCodes} data-testid="mfa-download-codes-button">
                  <Download class="size-4 mr-1.5" />
                  {$t("app.auth.mfa.download_codes")}
                </Button>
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
          <!-- The custody echo — the second proof of the ceremony: one recovery
               code retyped verbatim. Mandatory, never optional: the factor
               activates only after custody is proven (abort-harmless on
               mismatch — nothing commits). -->
          <div class="space-y-2">
            <Label for="mfa-enroll-echo">{$t("app.auth.mfa.recovery_echo")}</Label>
            <TextInput
              id="mfa-enroll-echo"
              data-testid="mfa-enroll-echo-input"
              type="text"
              autocomplete="off"
              placeholder={$t("app.auth.mfa.recovery_echo_placeholder")}
              bind:value={recoveryEcho}
              disabled={enrolling}
            />
            <p class="text-xs text-muted-foreground">{$t("app.auth.mfa.recovery_echo_help")}</p>
          </div>
          {#if enrollError}
            <p class="text-sm text-destructive" data-testid="mfa-enroll-error">{enrollError}</p>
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

  <!-- Delete Confirmation Dialog — factor removal re-proves identity AND the
       second factor (ratifica A): the password plus a valid TOTP or recovery
       code. Removing the factor also retires its recovery codes — they die
       together, never orphaned. -->
  <BorderedDialog bind:open={deleteDialogOpen} severity="destructive" class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{$t("app.auth.mfa.delete_dialog_title")}</DialogTitle>
        <DialogDescription>{$t("app.auth.mfa.delete_dialog_description")}</DialogDescription>
      </DialogHeader>
      <div class="space-y-4">
        <p class="text-xs text-muted-foreground">{$t("app.auth.mfa.delete_codes_warning")}</p>
        <div class="space-y-2">
          <Label for="mfa-delete-password">{$t("app.auth.mfa.current_password")}</Label>
          <TextInput
            id="mfa-delete-password"
            data-testid="mfa-delete-password-input"
            type="password"
            autocomplete="current-password"
            bind:value={deletePassword}
            disabled={deletingUuid !== null}
          />
        </div>
        <div class="space-y-2">
          <Label for="mfa-delete-passcode">{$t("app.auth.mfa.delete_passcode")}</Label>
          <TextInput
            id="mfa-delete-passcode"
            data-testid="mfa-delete-passcode-input"
            type="text"
            autocomplete="off"
            placeholder={$t("app.auth.mfa.delete_passcode_placeholder")}
            bind:value={deletePasscode}
            disabled={deletingUuid !== null}
          />
          <p class="text-xs text-muted-foreground">{$t("app.auth.mfa.delete_passcode_help")}</p>
        </div>
        {#if deleteError}
          <p class="text-sm text-destructive">{deleteError}</p>
        {/if}
      </div>
      <DialogFooter>
        <Button variant="outline" onclick={() => (deleteDialogOpen = false)} data-testid="mfa-delete-cancel-button">
          {$t("app.common.cancel")}
        </Button>
        <Button variant="destructive" onclick={doDelete} disabled={deletingUuid !== null} data-testid="mfa-delete-confirm-button">
          {#if deletingUuid !== null}
            <Spinner class="size-4 mr-2" />
          {/if}
          {$t("app.auth.mfa.delete")}
        </Button>
      </DialogFooter>
  </BorderedDialog>
