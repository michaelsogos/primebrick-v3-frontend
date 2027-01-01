<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('LoginForm');
  import { z } from 'zod';
  import { superForm, defaults, setError } from 'sveltekit-superforms';
  import { zod4 } from 'sveltekit-superforms/adapters';
  import { apiFetch } from '$lib/api';
  import { mapRFC7807ToMessageKey } from '$lib/errors/rfc7807-mapper';
  import type { RFC7807Error } from '$lib/errors/rfc7807';
  import { pushNotification } from '$lib/errors/app-errors';
  import { userProfileStore } from '$lib/user-profile-store.svelte';
  import { Button } from '@primebrick/ui/components/button';
  import TextInput from '@primebrick/ui/components/input/text-input';
  import { FormField, FormLabel, FormControl, FormFieldErrors } from '@primebrick/ui/components/forms';
  import { Alert, AlertDescription } from '$lib/components/ui/alert';
  import { Spinner } from '$lib/components/ui/spinner';
  import * as Password from '$lib/components/ui/password';
  import { t } from '$lib/i18n';
  import { ShieldAlert } from '@primebrick/ui/vendor/lucide';
  import PasskeyButton from './PasskeyButton.svelte';
  import MfaChallenge from './MfaChallenge.svelte';
  import { isWebauthnSupported } from '$lib/webauthn/codec';
  import { authConfigState, loadAuthConfig, isMethodAvailable } from '$lib/auth-config-store.svelte';
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';

  // Trigger the auth config fetch during component initialization.
  void loadAuthConfig();

  // Read $state directly — same pattern as userProfileState in the profile page.
  const passkeyAvailable = $derived(isMethodAvailable(authConfigState.config?.passkey_policy));

  // MFA challenge state — when login returns mfa_required, swap the form for
  // the MFA challenge UI. The user enters a TOTP code; on success, onsuccess
  // is called (same contract as a normal login).
  let mfaChallenge = $state<{
    mfa_challenge_token: string;
    available_factors: Array<{ factor_id: string; factor_type: string; label: string | null }>;
  } | null>(null);

  function clearMfaChallenge() {
    mfaChallenge = null;
  }

  const loginSchema = z.object({
    username: z.string().min(1, 'Username is required'),
    password: z.string().min(1, 'Password is required'),
  });

  // onsuccess: called after successful login. Login page redirects; dialog closes + retries.
  // onerror: called when login fails (bad credentials, network error, etc.).
  let {
    onsuccess,
    onerror,
  }: {
    onsuccess?: (data: { success: boolean; user: Record<string, unknown> }) => void;
    onerror?: () => void;
  } = $props();

  const superFormObj = superForm(
    defaults(zod4(loginSchema)),
    {
      SPA: true,
      validators: zod4(loginSchema),
      invalidateAll: false,
      async onUpdate({ form: updateForm, cancel }) {
        if (!updateForm.valid) return;
        try {
          const response = await apiFetch('/api/v1/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: extJsonStringify(updateForm.data),
          });

          if (!response.ok) {
            const errorData = await response.text().then((t) => extJsonParse<RFC7807Error & { issues?: Array<{ path: string[]; message: string }> }>(t));
            pushNotification({ ...errorData, toast: false });

            if (response.status === 401) {
              const mappedError = mapRFC7807ToMessageKey({
                status: response.status,
                internal_code: errorData.internal_code,
                detail: errorData.detail
              });
              let errorMsg = errorData.detail || 'Invalid credentials';
              if (mappedError) {
                let translatedMsg = $t(mappedError.key);
                if (mappedError.minutes !== undefined) {
                  translatedMsg = translatedMsg.replace('{minutes}', mappedError.minutes.toString());
                }
                errorMsg = translatedMsg;
              }
              message.set(errorMsg);
            } else if (response.status === 400 && errorData.issues) {
              for (const issue of errorData.issues) {
                const fieldName = issue.path[0] as 'username' | 'password';
                setError(updateForm, fieldName, issue.message);
              }
              message.set(errorData.detail || 'Validation error');
            } else {
              message.set(errorData.detail || 'Login failed');
            }
            onerror?.();
            cancel();
            return;
          }

          const data = await response.text().then((t) => extJsonParse<{ success?: boolean; user?: Record<string, unknown>; mfa_required?: boolean; mfa_challenge_token?: string; available_factors?: Array<{ factor_id: string; factor_type: string; label: string | null }> }>(t));
          if (data.mfa_required) {
            // MFA challenge required — swap form for MFA challenge UI.
            // Do NOT set cookies or call onsuccess yet — the user must verify
            // a TOTP code first via the MfaChallenge component.
            mfaChallenge = {
              mfa_challenge_token: data.mfa_challenge_token ?? '',
              available_factors: data.available_factors ?? [],
            };
            cancel();
            return;
          }
          if (data.success && data.user) {
            userProfileStore.setSession(data.user);
          }
          onsuccess?.(data as { success: boolean; user: Record<string, unknown> });
        } catch (error) {
          logger.error('[Login Error]', error);
          message.set('Errore di connessione o login fallito.');
          onerror?.();
          cancel();
        }
      }
    }
  );

  const { form, message, enhance, submitting } = superFormObj;
</script>

<form use:enhance>
  <div class="space-y-4">
    {#if mfaChallenge}
      <MfaChallenge
        mfa_challenge_token={mfaChallenge.mfa_challenge_token}
        available_factors={mfaChallenge.available_factors}
        {onsuccess}
        oncancel={clearMfaChallenge}
      />
    {:else}
    <FormField form={superFormObj} name="username">
      <FormControl>
        {#snippet children({ props })}
          <div class="space-y-2">
            <FormLabel for={props.id}>{$t('app.auth.login.username')}</FormLabel>
            <TextInput
              type="text"
              data-testid="login-username-input"
              placeholder={$t('app.auth.login.username_placeholder')}
              bind:value={$form.username}
              {...props}
            />
            <FormFieldErrors />
          </div>
        {/snippet}
      </FormControl>
    </FormField>

    <FormField form={superFormObj} name="password">
      <FormControl>
        {#snippet children({ props })}
          <div class="space-y-2">
            <FormLabel for={props.id}>{$t('app.auth.login.password')}</FormLabel>
            <Password.PasswordInput
              data-testid="login-password-input"
              placeholder={$t('app.auth.login.password_placeholder')}
              bind:value={$form.password}
              {...props}
            />
            <FormFieldErrors />
          </div>
        {/snippet}
      </FormControl>
    </FormField>

    <Button type="submit" data-testid="login-submit-button" class="w-full" disabled={$submitting}>
      {#if $submitting}
        <Spinner class="mr-2" />
      {/if}
      {$submitting ? $t('app.auth.login.button_loading') : $t('app.auth.login.button')}
    </Button>
    {/if}

    {#if !mfaChallenge && passkeyAvailable && isWebauthnSupported()}
      <div class="relative my-2">
        <div class="absolute inset-0 flex items-center">
          <span class="w-full border-t border-border"></span>
        </div>
        <div class="relative flex justify-center text-xs uppercase">
          <span class="bg-card px-2 text-muted-foreground">{$t('app.auth.login.or')}</span>
        </div>
      </div>
      <PasskeyButton {onsuccess} {onerror} username={$form.username} />
    {/if}

    {#if !mfaChallenge && $message}
      <Alert variant="destructive" class="mt-4">
        <ShieldAlert class="size-4" />
        <AlertDescription>{$message}</AlertDescription>
      </Alert>
    {/if}
  </div>
</form>
