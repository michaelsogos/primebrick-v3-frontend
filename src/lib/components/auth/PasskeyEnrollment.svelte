<script lang="ts">
  import { createLogger } from '$lib/observability/logger';
  const logger = createLogger('PasskeyEnrollment');
  import { onMount } from "svelte";
  import { authMethodsInvalidationStore, bumpAuthMethodsVersion } from "$lib/auth-methods-invalidation-store.svelte";
  import { apiFetch } from "$lib/api";
  import { pushNotification } from "$lib/errors/app-errors";
  import type { RFC7807Error } from "$lib/errors/rfc7807";
  import { Button } from '@primebrick/ui';
  import { Spinner } from "$lib/components/ui/spinner";
  import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "$lib/components/ui/card";
  import { Badge } from '@primebrick/ui';
  import { t } from "$lib/i18n";
  import { Plus } from '@primebrick/ui/vendor/lucide';
  import { Trash2 } from '@primebrick/ui/vendor/lucide';
  import { Fingerprint } from '@primebrick/ui/vendor/lucide';
  import LoadingWatermark from "./LoadingWatermark.svelte";
  import {
    decodeCredentialCreationOptions,
    encodeAuthenticatorAttestation,
    isWebauthnSupported,
  } from "$lib/webauthn/codec";
  import { lookupAaguid } from "$lib/webauthn/aaguid-registry";
  import { transportKeySuffix } from "$lib/webauthn/transports";
  import { getPlatformVersion } from "$lib/webauthn/platform-info";
  import { extJsonParse, extJsonStringify } from '$lib/api-ext';

  interface WebauthnCredentialInfo {
    id: string;
    aaguid?: string;
    transports?: string[];
    label?: string | null;
    created_at?: string;
    last_used_at?: string;
    authenticator_attachment?: string;
    user_agent?: string;
    os?: string;
    device_model?: string;
  }

  let credentials = $state<WebauthnCredentialInfo[]>([]);
  let loading = $state(true);
  let enrolling = $state(false);
  let deletingId = $state<string | null>(null);

  let supported = $state<boolean | undefined>(undefined);

  async function loadCredentials() {
    try {
      const resp = await apiFetch("/api/v1/auth/webauthn/credentials");
      if (resp.ok) {
        const data = await resp.text().then((t) => extJsonParse<{ credentials?: WebauthnCredentialInfo[] }>(t));
        credentials = (data.credentials ?? []) as WebauthnCredentialInfo[];
      }
    } catch (error) {
      logger.error("[PasskeyEnrollment] Failed to load credentials:", error);
    } finally {
      loading = false;
    }
  }

  async function addPasskey() {
    if (enrolling) return;
    enrolling = true;
    try {
      // Step 1: begin — ask the BE (→ Casdoor) for PublicKeyCredentialCreationOptions.
      const beginResp = await apiFetch("/api/v1/auth/webauthn/signup/begin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: extJsonStringify({}),
      });

      if (!beginResp.ok) {
        const err = await beginResp.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...err, toast: false });
        return;
      }

      const { nonce, options } = await beginResp.text().then((t) => extJsonParse<{ nonce: string; options: Record<string, unknown> }>(t));

      // Step 2: browser ceremony — navigator.credentials.create() shows the
      // OS passkey enrollment prompt (FaceID / TouchID / Windows Hello / security key).
      // `options` is `{ publicKey: { challenge, rp, user, ... } }` — decode the
      // inner publicKey object (base64url strings → ArrayBuffers) and pass it
      // directly to navigator.credentials.create().
      const decoded = decodeCredentialCreationOptions(options);
      const credential = await navigator.credentials.create({ publicKey: decoded.publicKey });

      if (!credential) {
        return; // User cancelled
      }

      // Step 3: finish — send the attestation to the BE (→ Casdoor) for
      // verification and storage. The BE captures the User-Agent and
      // authenticatorAttachment from the request for rich passkey display.
      // Capture the User-Agent Client Hints platformVersion (Chromium only)
      // so the BE can distinguish Windows 10 from Windows 11.
      const platformVersion = await getPlatformVersion();
      const finishResp = await apiFetch("/api/v1/auth/webauthn/signup/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: extJsonStringify({
          nonce,
          credential: encodeAuthenticatorAttestation(
            credential as PublicKeyCredential,
          ),
          ...(platformVersion ? { platform_version: platformVersion } : {}),
        }),
      });

      if (!finishResp.ok) {
        const err = await finishResp.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...err, toast: false });
        return;
      }

      pushNotification({
        impact: "NONE",
        message: $t("app.auth.passkeys.enrollment_success"),
        scope: "auth",
      });
      await loadCredentials();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return; // User cancelled — not an error
      }
      if (error instanceof DOMException && error.name === "InvalidStateError") {
        // The authenticator already contains a credential for this RP.
        // Sync Casdoor→PG so has_passkey is coherent.
        try {
          await apiFetch("/api/v1/auth/webauthn/sync-passkeys", { method: "POST" });
        } catch {
          // Best-effort
        }
        pushNotification({
          impact: "NONE",
          message: $t("app.auth.passkeys.already_enrolled"),
          scope: "auth",
        });
        await loadCredentials();
        return;
      }
      logger.error("[PasskeyEnrollment] Failed to add passkey:", error);
      pushNotification({
        impact: "HIGH",
        message: $t("app.auth.passkeys.enrollment_error"),
        scope: "auth",
      });
    } finally {
      enrolling = false;
    }
  }

  async function deletePasskey(id: string) {
    if (deletingId) return;
    deletingId = id;
    try {
      const resp = await apiFetch(`/api/v1/auth/webauthn/credentials/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!resp.ok) {
        const err = await resp.text().then((t) => extJsonParse<RFC7807Error>(t));
        pushNotification({ ...err, toast: false });
        return;
      }
      bumpAuthMethodsVersion();
      await loadCredentials();
    } catch (error) {
      logger.error("[PasskeyEnrollment] Failed to delete passkey:", error);
      pushNotification({
        impact: "HIGH",
        message: $t("app.auth.passkeys.delete_error"),
        scope: "auth",
      });
    } finally {
      deletingId = null;
    }
  }

  function formatDateTime(iso?: string): string | null {
    if (!iso) return null;
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    return d.toLocaleString();
  }

  function displayName(cred: WebauthnCredentialInfo): string {
    if (cred.label) return cred.label;
    const aaguidInfo = lookupAaguid(cred.aaguid);
    if (aaguidInfo.name) return aaguidInfo.name;
    return $t("app.auth.passkeys.unknown_passkey");
  }

  function deviceLine(cred: WebauthnCredentialInfo): string | null {
    const parts: string[] = [];
    if (cred.os) parts.push(cred.os);
    if (cred.device_model) parts.push(cred.device_model);
    if (parts.length > 0) return parts.join(" · ");
    return null;
  }

  onMount(() => {
    const webauthnSupported = isWebauthnSupported();
    supported = webauthnSupported;
    if (webauthnSupported) {
      void loadCredentials();
    } else {
      loading = false;
    }
  });

  // Live invalidation — passkey/TOTP enrollment or removal anywhere in the
  // app (e.g. the enforcer dialog over this page) reloads the list.
  let seenInvalidationVersion = $state(authMethodsInvalidationStore.version);
  $effect(() => {
    const v = authMethodsInvalidationStore.version;
    if (v !== seenInvalidationVersion) {
      seenInvalidationVersion = v;
      if (supported) void loadCredentials();
    }
  });
</script>

<Card>
  <CardHeader>
    <CardTitle class="flex items-center gap-2">
      <Fingerprint class="size-5" />
      {$t("app.auth.passkeys.title")}
    </CardTitle>
    <CardDescription>{$t("app.auth.passkeys.description")}</CardDescription>
  </CardHeader>
  <CardContent class="space-y-4">
    {#if supported === false}
      <div class="grid min-h-56 place-items-center p-3" data-testid="passkey-enrollment-unsupported">
        <div class="relative flex flex-col items-center gap-2 text-center">
          <div class="pb-watermark-empty">
            <Fingerprint class="size-20 text-muted-foreground" />
          </div>
          <div class="text-sm font-medium text-muted-foreground">
            {$t("app.auth.passkeys.not_supported")}
          </div>
        </div>
      </div>
    {:else if loading}
      <LoadingWatermark
        icon={Fingerprint}
        titleKey="app.auth.passkeys.loading_title"
        hintKey="app.auth.passkeys.loading_hint"
      />
    {:else if credentials.length === 0}
      <div class="grid min-h-56 place-items-center p-3" data-testid="passkey-enrollment-empty">
        <div class="relative flex flex-col items-center gap-2 text-center">
          <div class="pb-watermark-empty">
            <Fingerprint class="size-20 text-muted-foreground" />
          </div>
          <div class="text-sm font-medium text-muted-foreground">
            {$t("app.auth.passkeys.empty_title")}
          </div>
          <div class="text-xs text-muted-foreground">
            {$t("app.auth.passkeys.empty_hint")}
          </div>
        </div>
      </div>
    {:else}
      <ul class="space-y-2" data-testid="passkey-enrollment-list">
        {#each credentials as cred (cred.id)}
          {@const aaguidInfo = lookupAaguid(cred.aaguid)}
          {@const Icon = aaguidInfo.icon}
          {@const created = formatDateTime(cred.created_at)}
          {@const lastUsed = formatDateTime(cred.last_used_at)}
          {@const device = deviceLine(cred)}
          <li
            class="flex items-start justify-between rounded-md border-primary-gradient px-3 py-2"
            data-testid="passkey-enrollment-item"
            data-credential-id={cred.id}
          >
            <div class="flex items-start gap-2 min-w-0">
              <Icon class="size-5 text-muted-foreground shrink-0 mt-0.5" />
              <div class="flex flex-col min-w-0 gap-0.5">
                <span class="text-sm font-medium truncate">{displayName(cred)}</span>
                {#if created}
                  <span class="text-xs text-muted-foreground">{$t("app.auth.passkeys.enrolled_on", { date: created })}</span>
                {/if}
                <span class="text-xs text-muted-foreground">
                  {#if lastUsed}
                    {$t("app.auth.passkeys.last_used", { date: lastUsed })}
                  {:else}
                    {$t("app.auth.passkeys.never_used")}
                  {/if}
                </span>
                {#if cred.transports && cred.transports.length > 0}
                  <div class="flex flex-wrap gap-1 mt-1">
                    {#each cred.transports as transport (transport)}
                      {@const suffix = transportKeySuffix(transport)}
                      {#if suffix}
                        <Badge variant="secondary" class="text-xs">{$t(`app.auth.passkeys.transport.${suffix}`)}</Badge>
                      {/if}
                    {/each}
                  </div>
                {/if}
                <span class="text-xs text-muted-foreground">
                  {#if device}
                    {device}
                  {:else}
                    {$t("app.auth.passkeys.unknown_device")}
                  {/if}
                </span>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              data-testid="passkey-enrollment-delete-button"
              onclick={() => deletePasskey(cred.id)}
              disabled={deletingId === cred.id}
            >
              {#if deletingId === cred.id}
                <Spinner class="size-4" />
              {:else}
                <Trash2 class="size-4" />
              {/if}
              <span class="sr-only">{$t("app.auth.passkeys.remove")}</span>
            </Button>
          </li>
        {/each}
      </ul>
    {/if}
  </CardContent>
  <CardFooter class="bg-muted/50 border-t p-4 -mb-6 justify-end gap-2 rounded-b-xl">
    <Button
      data-testid="passkey-enrollment-add-button"
      onclick={addPasskey}
      disabled={enrolling || !supported}
    >
      {#if enrolling}
        <Spinner class="mr-2" />
      {:else}
        <Plus class="size-4 mr-2" />
      {/if}
      {$t("app.auth.passkeys.add")}
    </Button>
  </CardFooter>
</Card>
