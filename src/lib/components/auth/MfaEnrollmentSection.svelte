<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('MfaEnrollmentSection');
  import { Button } from '@primebrick/ui';
  import { Spinner } from '$lib/components/ui/spinner';
  import { TextInput } from '@primebrick/ui';
  import { OtpInput } from '@primebrick/ui';
  import { useOtpInput } from '@primebrick/ui';
  import { Label } from '@primebrick/ui';
  import { t } from '$lib/i18n';
  import { apiFetch } from '$lib/api';
  import { pushNotification } from '$lib/errors/app-errors';
  import type { RFC7807Error } from '$lib/errors/rfc7807';
  import { userProfileStore } from '$lib/user-profile-store.svelte';
  import { ShieldCheck } from '@primebrick/ui/vendor/lucide';
  import { Smartphone } from '@primebrick/ui/vendor/lucide';
  import { TriangleAlert } from '@primebrick/ui/vendor/lucide';
  import { Copy } from '@primebrick/ui/vendor/lucide';
  import { Download } from '@primebrick/ui/vendor/lucide';
  import { CircleCheck } from '@primebrick/ui/vendor/lucide';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';
  import { bumpAuthMethodsVersion } from '$lib/auth-methods-invalidation-store.svelte';
  import { authErrorKeyFor } from '$lib/auth/error-copy';

  // ─── Props ─────────────────────────────────────────────────────────────────
  let { oncomplete }: { oncomplete: () => void } = $props();

  // ─── State ──────────────────────────────────────────────────────────────────
  // The ceremony (W3.5-A — same security design as the KMS key custody
  // ceremony): the factor activates ONLY after custody of the recovery codes
  // is proven. intro collects the identity re-proof (password — the begin is
  // a sensitive ceremony); qr shows the scan surface and the codes with copy/
  // download; verify collects the TWO proofs together — the 6-digit app code
  // and one recovery code retyped (the custody echo, mandatory, never
  // optional).
  let enrolling = $state(false);
  let enrollStep = $state<"intro" | "qr" | "verify">("intro");
  let currentPassword = $state("");
  let enrollmentToken = $state("");
  let secret = $state("");
  let qrImageDataUri = $state("");
  let recoveryCodes = $state<string[]>([]);
  let recoveryEcho = $state("");
  let enrollLabel = $state("");
  // Auto-submit fires ONLY when both proofs of the ceremony are present —
  // the 6th digit alone never submits a half-complete ceremony.
  const otp = useOtpInput({ onSubmit: () => { if (recoveryEcho.trim()) void finishEnrollment(); }, disabled: () => enrolling });
  let enrollError = $state<string | null>(null);
  let codesCopied = $state(false);

  // ─── Derived ────────────────────────────────────────────────────────────────
  const profile = $derived(userProfileStore.current);

  // ─── Actions ────────────────────────────────────────────────────────────────
  async function startEnrollment() {
    if (!currentPassword) {
      enrollError = $t('app.auth.mfa.password_required');
      return;
    }
    enrolling = true;
    enrollError = null;
    try {
      const resp = await apiFetch('/api/v1/auth/mfa/enroll/begin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({ current_password: currentPassword }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        enrollError = authErrorKeyFor(err) ? $t(authErrorKeyFor(err)!) : (err.detail || $t('app.auth.mfa.enrollment_error'));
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
      enrollStep = 'qr';
    } catch (error) {
      logger.error('[MfaEnrollmentSection] Failed to start enrollment:', error);
      pushNotification({
        impact: 'HIGH',
        message: $t('app.auth.mfa.enrollment_error'),
        scope: 'auth',
      });
    } finally {
      enrolling = false;
    }
  }

  async function copyRecoveryCodes() {
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      codesCopied = true;
      setTimeout(() => (codesCopied = false), 2500);
    } catch {
      pushNotification({ impact: 'LOW', message: $t('app.auth.mfa.copy_failed'), scope: 'auth' });
    }
  }

  function downloadRecoveryCodes() {
    const blob = new Blob([recoveryCodes.join('\n') + '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'primebrick-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function finishEnrollment() {
    if (otp.code.length !== 6) {
      enrollError = $t('app.auth.mfa.code_required');
      return;
    }
    if (!recoveryEcho.trim()) {
      enrollError = $t('app.auth.mfa.recovery_echo_required');
      return;
    }
    enrolling = true;
    enrollError = null;
    try {
      const resp = await apiFetch('/api/v1/auth/mfa/enroll/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: extJsonStringify({
          enrollment_token: enrollmentToken,
          passcode: otp.code,
          recovery_echo: recoveryEcho.trim(),
          label: enrollLabel || undefined,
        }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        enrollError = authErrorKeyFor(err) ? $t(authErrorKeyFor(err)!) : (err.detail || $t('app.auth.mfa.invalid_code'));
        otp.reset();
        return;
      }

      // Update the store — user now has MFA
      if (profile) {
        userProfileStore.set({ ...profile, has_mfa: true });
      }

      // Invalidate every mounted management surface — the credentials page
      // may be open underneath the enforcer dialog and must reflect the new
      // factor without a manual reload.
      bumpAuthMethodsVersion();

      pushNotification({
        impact: 'NONE',
        message: $t('app.auth.mfa.enrollment_success'),
        scope: 'auth',
      });

      // Clear the OTP before oncomplete() re-renders: bits-ui PinInput
      // re-fires onComplete during the effect flush while the bound value is
      // still complete → duplicate enroll/finish with a consumed token.
      otp.reset();
      enrollmentToken = "";
      oncomplete();
    } catch (error) {
      logger.error('[MfaEnrollmentSection] Failed to finish enrollment:', error);
      enrollError = $t('app.auth.mfa.connection_error');
    } finally {
      enrolling = false;
    }
  }
</script>

{#if enrollStep === 'intro'}
  <!-- Benefits — mirrors the established prompt dialog visual language -->
  <div class="space-y-2.5">
    <div class="flex items-start gap-2">
      <ShieldCheck class="size-4 text-emerald-500 mt-0.5 shrink-0" />
      <p class="text-sm italic text-muted-foreground">
        <span class="not-italic text-foreground/80">
          {$t('app.auth.auth_method_enforcer.benefit_security').split(' — ')[0]}
        </span>
        <br />
        <span class="text-muted-foreground/80">— {$t('app.auth.auth_method_enforcer.benefit_security').split(' — ')[1]}</span>
      </p>
    </div>
    <div class="flex items-start gap-2">
      <Smartphone class="size-4 text-primary mt-0.5 shrink-0" />
      <p class="text-sm italic text-muted-foreground">
        <span class="not-italic text-foreground/80">
          {$t('app.auth.auth_method_enforcer.benefit_convenience_mfa').split(' — ')[0]}
        </span>
        <br />
        <span class="text-muted-foreground/80">— {$t('app.auth.auth_method_enforcer.benefit_convenience_mfa').split(' — ')[1]}</span>
      </p>
    </div>
  </div>

  <!-- Warning — destructive tone (not primary) -->
  <div class="rounded-md bg-destructive/10 border border-destructive/20 p-3">
    <div class="flex items-start gap-2">
      <TriangleAlert class="size-4 text-destructive mt-0.5 shrink-0" />
      <p class="text-xs text-muted-foreground">
        {$t('app.auth.auth_method_enforcer.warning_mfa')}
      </p>
    </div>
  </div>

  <!-- Identity re-proof — the enrollment is a sensitive ceremony: the password
       is required to open it (never stored, never reused beyond the begin). -->
  <div class="space-y-2 pt-2">
    <Label for="mfa-enroller-password">{$t('app.auth.mfa.current_password')}</Label>
    <TextInput
      id="mfa-enroller-password"
      data-testid="mfa-enroller-password-input"
      type="password"
      autocomplete="current-password"
      bind:value={currentPassword}
    />
    <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.current_password_help')}</p>
  </div>

  {#if enrollError}
    <p class="text-sm text-destructive">{enrollError}</p>
  {/if}

  {#if enrolling}
    <div class="flex items-center justify-center py-4">
      <Spinner class="size-6" />
      <span class="ml-2 text-sm text-muted-foreground">{$t('app.auth.auth_method_enforcer.enrolling')}</span>
    </div>
  {/if}

  <!-- Primary CTA — right-aligned, default width, with icon -->
  <div class="flex justify-end pt-2">
    <Button
      data-testid="auth-method-enforcer-enroll-mfa-button"
      onclick={startEnrollment}
      disabled={enrolling || !currentPassword}
    >
      <ShieldCheck class="size-4 mr-2" />
      {$t('app.auth.auth_method_enforcer.enroll_mfa_button')}
    </Button>
  </div>
{:else if enrollStep === 'qr'}
  <div class="space-y-4 py-2">
    <div class="flex justify-center">
      <!-- In-perimeter QR: the engine emits the image itself as a data-uri —
           rendered directly, never re-encoded, never transiting third parties. -->
      <img
        src={qrImageDataUri}
        alt="OTP QR Code®"
        class="rounded-lg border bg-white p-2"
        width="200"
        height="200"
      />
    </div>
    <div class="space-y-2">
      <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.manual_entry')}:</p>
      <code class="block bg-muted px-2 py-1 rounded text-xs font-mono break-all" data-testid="mfa-enroller-secret">{secret}</code>
    </div>
    {#if recoveryCodes.length > 0}
      <div class="space-y-2">
        <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.recovery_codes')}</p>
        <div class="bg-muted rounded p-2 grid grid-cols-2 gap-x-4 gap-y-1" data-testid="mfa-recovery-codes">
          {#each recoveryCodes as code (code)}
            <code class="block text-xs font-mono">{code}</code>
          {/each}
        </div>
        <div class="flex gap-2">
          <Button variant="outline" size="sm" onclick={copyRecoveryCodes} data-testid="mfa-copy-codes-button">
            {#if codesCopied}
              <CircleCheck class="size-4 mr-1.5 text-emerald-500" />
              {$t('app.auth.mfa.codes_copied')}
            {:else}
              <Copy class="size-4 mr-1.5" />
              {$t('app.auth.mfa.copy_codes')}
            {/if}
          </Button>
          <Button variant="outline" size="sm" onclick={downloadRecoveryCodes} data-testid="mfa-download-codes-button">
            <Download class="size-4 mr-1.5" />
            {$t('app.auth.mfa.download_codes')}
          </Button>
        </div>
        <p class="text-xs text-destructive">{$t('app.auth.mfa.recovery_codes_warning')}</p>
      </div>
    {/if}
    <div class="flex justify-end">
      <Button onclick={() => (enrollStep = 'verify')} data-testid="mfa-ceremony-continue-button">
        {$t('app.auth.mfa.continue')}
      </Button>
    </div>
  </div>
{:else if enrollStep === 'verify'}
  <div class="space-y-4 py-2">
    <div class="space-y-2">
      <Label for="mfa-enroller-label">{$t('app.auth.mfa.label')}</Label>
      <TextInput
        id="mfa-enroller-label"
        type="text"
        maxlength={100}
        placeholder={$t('app.auth.mfa.label_placeholder')}
        bind:value={enrollLabel}
      />
    </div>
    <div class="space-y-2">
      <Label for="mfa-enroller-code">{$t('app.auth.mfa.verify_code')}</Label>
      <OtpInput
        id="mfa-enroller-code"
        data-testid="mfa-enroller-code-input"
        bind:value={otp.code}
        onsubmit={otp.requestSubmit}
        disabled={enrolling}
      />
    </div>
    <!-- The custody echo — the second proof of the ceremony: one recovery code
         retyped verbatim. Mandatory, never optional: the factor activates only
         after custody is proven (abort-harmless on mismatch — nothing commits). -->
    <div class="space-y-2">
      <Label for="mfa-enroller-echo">{$t('app.auth.mfa.recovery_echo')}</Label>
      <TextInput
        id="mfa-enroller-echo"
        data-testid="mfa-enroller-echo-input"
        type="text"
        autocomplete="off"
        placeholder={$t('app.auth.mfa.recovery_echo_placeholder')}
        bind:value={recoveryEcho}
        disabled={enrolling}
      />
      <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.recovery_echo_help')}</p>
    </div>
    {#if enrollError}
      <p class="text-sm text-destructive">{enrollError}</p>
    {/if}
    <div class="flex justify-end">
      <Button onclick={finishEnrollment} disabled={enrolling} data-testid="mfa-enroller-finish-button">
        {#if enrolling}
          <Spinner class="size-4 mr-2" />
        {/if}
        {$t('app.auth.mfa.verify_and_enable')}
      </Button>
    </div>
  </div>
{/if}
