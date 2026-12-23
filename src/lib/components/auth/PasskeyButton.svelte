<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('PasskeyButton');
  import { apiFetch } from "$lib/api";
  import { pushNotification } from "$lib/errors/app-errors";
  import type { RFC7807Error } from "$lib/errors/rfc7807";
  import { Button } from '@primebrick/ui/components/button';
  import { Spinner } from "$lib/components/ui/spinner";
  import { t } from "$lib/i18n";
  import { userProfileStore } from "$lib/user-profile-store.svelte";
  import { Fingerprint } from '@primebrick/ui/vendor/lucide';
  import {
    decodeCredentialRequestOptions,
    encodeAuthenticatorAssertion,
  } from "$lib/webauthn/codec";
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';

  // onsuccess: called after successful passkey login. Same contract as the
  // password login path in LoginForm — the parent decides what to do (redirect
  // for the login page, drain+retry for the session-expired dialog).
  // onerror: called when passkey login fails (user cancelled, no credentials,
  // network error, etc.).
  let {
    onsuccess,
    onerror,
    username,
  }: {
    onsuccess?: (data: { success: boolean; user: Record<string, unknown> }) => void;
    onerror?: () => void;
    // When the user already typed their username, forward it so Casdoor uses
    // the non-discoverable signin path — the discoverable lookup
    // (webauthnCredentials LIKE %<id>%) does not work on Postgres because the
    // column is bytea and CAST(bytea AS text) yields \x-hex, so the LIKE never
    // matches. Usernameless passkey login therefore requires the username to
    // be filled in.
    username?: string;
  } = $props();

  let loading = $state(false);

  /** Map WebAuthn internal_codes to specific translated messages — a generic
   * "login failed" hides actionable causes (e.g. passkey no longer
   * registered in the IDP after an IDP data reset). */
  function passkeyErrorMessage(err: { internal_code?: string }): { message?: string } {
    if (err.internal_code === 'webauthn_credential_not_found') {
      return { message: $t('app.auth.login.passkey.credential_not_found') };
    }
    if (err.internal_code === 'webauthn_session_expired') {
      return { message: $t('app.auth.login.passkey.session_expired') };
    }
    return {};
  }

  async function signInWithPasskey() {
    if (loading) return;
    loading = true;
    try {
      // Step 1: begin — ask the BE (→ Casdoor) for PublicKeyCredentialRequestOptions.
      // Forward the username when typed → Casdoor takes the non-discoverable
      // path (the discoverable credential lookup is broken on Postgres).
      const beginResp = await apiFetch("/api/v1/auth/webauthn/signin/begin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: extJsonStringify(username?.trim() ? { username: username.trim() } : {}),
      });

      if (!beginResp.ok) {
        const err = await beginResp.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...err, ...passkeyErrorMessage(err), toast: false });
        onerror?.();
        return;
      }

      const { nonce, options } = await beginResp.text().then((t) => extJsonParse<{ nonce: string; options: Record<string, unknown> }>(t));

      // Step 2: browser ceremony — navigator.credentials.get() shows the OS
      // passkey prompt (FaceID / TouchID / security key).
      // `options` is `{ publicKey: { challenge, rpId, ... } }` — decode the
      // inner publicKey object (base64url strings → ArrayBuffers) and pass it
      // directly to navigator.credentials.get().
      const decoded = decodeCredentialRequestOptions(options);
      const credential = await navigator.credentials.get({ publicKey: decoded.publicKey });

      if (!credential) {
        // User cancelled the OS prompt
        onerror?.();
        return;
      }

      // Step 3: finish — send the assertion to the BE (→ Casdoor) for
      // verification. On success the BE sets httpOnly cookies and returns the
      // user object, identical to the password login response shape.
      const finishResp = await apiFetch("/api/v1/auth/webauthn/signin/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: extJsonStringify({
          nonce,
          credential: encodeAuthenticatorAssertion(
            credential as PublicKeyCredential,
          ),
        }),
      });

      if (!finishResp.ok) {
        const err = await finishResp.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...err, ...passkeyErrorMessage(err), toast: false });
        onerror?.();
        return;
      }

      const data = await finishResp.text().then((t) => extJsonParse<{ success?: boolean; user?: Record<string, unknown> }>(t));
      if (data.success && data.user) {
        userProfileStore.setSession(data.user);
      }
      onsuccess?.(data as { success: boolean; user: Record<string, unknown> });
    } catch (error) {
      // AbortError = user cancelled the browser prompt — not a real error
      if (error instanceof DOMException && error.name === "AbortError") {
        onerror?.();
        return;
      }
      logger.error("[Passkey Signin Error]", error);
      pushNotification({
        impact: "HIGH",
        message: $t("app.auth.login.passkey.error"),
        scope: "auth",
      });
      onerror?.();
    } finally {
      loading = false;
    }
  }
</script>

<Button
  variant="outline"
  data-testid="login-passkey-button"
  class="w-full"
  onclick={signInWithPasskey}
  disabled={loading}
>
  {#if loading}
    <Spinner class="mr-2" />
  {:else}
    <Fingerprint class="size-4 mr-2" />
  {/if}
  {$t("app.auth.login.passkey.button")}
</Button>
