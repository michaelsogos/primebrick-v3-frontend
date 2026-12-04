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
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';

  // ─── Props ─────────────────────────────────────────────────────────────────
  let { oncomplete }: { oncomplete: () => void } = $props();

  // ─── State ──────────────────────────────────────────────────────────────────
  let enrolling = $state(false);
  let enrollStep = $state<"intro" | "qr" | "verify">("intro");
  let enrollmentToken = $state("");
  let secret = $state("");
  let qrCodeUrl = $state("");
  let recoveryCodes = $state<string[]>([]);
  let enrollLabel = $state("");
  const otp = useOtpInput({ onSubmit: () => finishEnrollment(), disabled: () => enrolling });
  let enrollError = $state<string | null>(null);

  // ─── Derived ────────────────────────────────────────────────────────────────
  const profile = $derived(userProfileStore.current);

  // ─── Actions ────────────────────────────────────────────────────────────────
  async function startEnrollment() {
    enrolling = true;
    enrollError = null;
    try {
      const resp = await apiFetch('/api/v1/auth/mfa/enroll/begin', { method: 'POST' });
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

  async function finishEnrollment() {
    if (otp.code.length !== 6) {
      enrollError = $t('app.auth.mfa.code_required');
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
          label: enrollLabel || undefined,
        }),
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        enrollError = err.detail || $t('app.auth.mfa.invalid_code');
        otp.reset();
        return;
      }

      // Update the store — user now has MFA
      if (profile) {
        userProfileStore.set({ ...profile, has_mfa: true });
      }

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
      disabled={enrolling}
    >
      <ShieldCheck class="size-4 mr-2" />
      {$t('app.auth.auth_method_enforcer.enroll_mfa_button')}
    </Button>
  </div>
{:else if enrollStep === 'qr'}
  <div class="space-y-4 py-2">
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
      <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.manual_entry')}:</p>
      <code class="block bg-muted px-2 py-1 rounded text-xs font-mono break-all">{secret}</code>
    </div>
    {#if recoveryCodes.length > 0}
      <div class="space-y-2">
        <p class="text-xs text-muted-foreground">{$t('app.auth.mfa.recovery_codes')}</p>
        <div class="bg-muted rounded p-2 space-y-1">
          {#each recoveryCodes as code (code)}
            <code class="block text-xs font-mono">{code}</code>
          {/each}
        </div>
        <p class="text-xs text-destructive">{$t('app.auth.mfa.recovery_codes_warning')}</p>
      </div>
    {/if}
    <div class="flex justify-end">
      <Button onclick={() => (enrollStep = 'verify')}>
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
    {#if enrollError}
      <p class="text-sm text-destructive">{enrollError}</p>
    {/if}
    <div class="flex justify-end">
      <Button onclick={finishEnrollment} disabled={enrolling}>
        {#if enrolling}
          <Spinner class="size-4 mr-2" />
        {/if}
        {$t('app.auth.mfa.verify_and_enable')}
      </Button>
    </div>
  </div>
{/if}
