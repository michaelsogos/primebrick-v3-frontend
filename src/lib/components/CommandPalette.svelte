<script lang="ts">
  import { browser } from '$app/environment';
  import { tick, onMount } from 'svelte';
  import { Command } from '@primebrick/ui/vendor/bits-ui';
  import { cn } from '$lib/utils';
  import { Divider, commandMenuItemClassName } from '@primebrick/ui';
  import { t } from '$lib/i18n';
  import { Calculator as CalculatorIcon } from '@primebrick/ui/vendor/lucide';
  import { Calendar as CalendarIcon } from '@primebrick/ui/vendor/lucide';
  import { CreditCard as CreditCardIcon } from '@primebrick/ui/vendor/lucide';
  import { Settings as SettingsIcon } from '@primebrick/ui/vendor/lucide';
  import { Smile as SmileIcon } from '@primebrick/ui/vendor/lucide';
  import { User as UserIcon } from '@primebrick/ui/vendor/lucide';
  import { Command as CommandKeyGlyph } from '@primebrick/ui/vendor/lucide';
  import { Kbd } from '@primebrick/ui';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  const listDomId = 'pb-command-palette-list';

  let rootEl = $state<HTMLDivElement | null>(null);
  let inputRef = $state<HTMLInputElement | null>(null);
  let listRef = $state<HTMLElement | null>(null);

  /** Subpixel / border-box rounding often makes scrollHeight > clientHeight by 1–2px with overflow-y-auto → useless scrollbar. */
  const LIST_SCROLL_TOLERANCE_PX = 2;

  function syncCommandListOverflow(el: HTMLElement) {
    const needScroll = el.scrollHeight > el.clientHeight + LIST_SCROLL_TOLERANCE_PX;
    el.style.overflowY = needScroll ? 'auto' : 'hidden';
  }

  function isAppleOs(): boolean {
    if (!browser) return false;
    return /Mac|iPhone|iPad/i.test(navigator.userAgent);
  }

  function modShortcut(key: string): string {
    return `${isAppleOs() ? '⌘' : 'Ctrl+'}${key}`;
  }

  function close() {
    open = false;
  }

  function onGlobalKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      open = !open;
      return;
    }

    if (e.altKey && (e.key === '\\' || e.code === 'Backslash')) {
      const el = e.target;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      open = !open;
    }
  }

  $effect(() => {
    if (open && inputRef) {
      void tick().then(() => inputRef?.focus());
    }
  });

  $effect(() => {
    if (!browser || !listRef) return;

    if (!open) {
      listRef.style.removeProperty('overflow-y');
      return;
    }

    const el = listRef;
    const run = () => {
      requestAnimationFrame(() => {
        if (!el.isConnected) return;
        syncCommandListOverflow(el);
      });
    };

    run();
    const ro = new ResizeObserver(run);
    ro.observe(el);
    return () => {
      ro.disconnect();
      el.style.removeProperty('overflow-y');
    };
  });

  onMount(() => {
    const onDocPointerDown = (e: PointerEvent) => {
      if (!open) return;
      const t = e.target;
      if (t instanceof Node && rootEl?.contains(t)) return;
      close();
    };
    document.addEventListener('pointerdown', onDocPointerDown, true);
    return () => document.removeEventListener('pointerdown', onDocPointerDown, true);
  });
</script>

<svelte:window onkeydown={onGlobalKeydown} />

<div class="relative w-full max-w-xs sm:max-w-sm" bind:this={rootEl}>
  <Command.Root
    class="w-full"
    label={$t('app.command_palette.title')}
  >
    <div class="relative">
      <!-- Real search field: always visible, never covered by the dropdown -->
      <!-- Chrome matches `$lib/components/ui/input` (wrapper carries border/bg/hover/focus; inner `Command.Input` is borderless). -->
      <div
        class={cn(
          'relative flex h-8 w-full items-center rounded-md shadow-xs transition-all',
          'focus-within:outline-none focus-within:ring-0 focus-within:ring-offset-0 focus-within:shadow-none',
          open
            ? 'z-10 rounded-b-none border-primary-gradient-popover border-b-0 shadow-md'
            : 'border-primary-gradient hover:brightness-105'
        )}
      >
        <span
          class="pointer-events-none absolute left-2 top-1/2 z-1 -translate-y-1/2 rounded-sm bg-background/70 px-1 text-xs text-muted-foreground"
          aria-hidden="true"
        >
          \
        </span>
        {#if browser}
          <div
            class="pointer-events-none absolute right-2 top-1/2 z-1 flex -translate-y-1/2 items-center gap-0.5"
            aria-hidden="true"
          >
            {#if isAppleOs()}
              <Kbd size="icon" title="⌘K">
                <CommandKeyGlyph class="size-3.5" strokeWidth={2} />
              </Kbd>
              <Kbd size="key">K</Kbd>
            {:else}
              <Kbd size="modifier">Ctrl</Kbd>
              <Kbd size="key">K</Kbd>
            {/if}
          </div>
        {/if}
        <Command.Input
          bind:ref={inputRef}
          id="pb-command-palette-input"
          class={cn(
            'h-full min-h-0 w-full border-0 bg-transparent pl-8 pr-3 text-sm font-medium text-foreground outline-none',
            browser && 'pr-21',
            'placeholder:text-muted-foreground',
            'selection:bg-primary selection:text-primary-foreground',
            'focus:outline-none focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0 focus:ring-0 focus:ring-offset-0'
          )}
          placeholder={$t('app.search.placeholder')}
          aria-expanded={open}
          aria-controls={open ? listDomId : undefined}
          aria-autocomplete="list"
          oninput={() => {
            open = true;
          }}
          onpointerdown={() => {
            open = true;
          }}
        />
      </div>

      <!-- Detached panel: overlays page below the top bar; input stays uncovered -->
      <div
        class={cn(
          'pointer-events-none absolute left-0 right-0 top-full z-130 -mt-px pt-0',
          open && 'pointer-events-auto'
        )}
        style="perspective: 1100px; perspective-origin: 50% 0%;"
        aria-hidden={!open}
      >
        <div
          id={listDomId}
          class={cn('pb-cube-panel border-primary-gradient-popover border-t-0 text-popover-foreground shadow-xl')}
          data-state={open ? 'open' : 'closed'}
        >
          <Command.List
            bind:ref={listRef}
            class="max-h-[min(50vh,18rem)] overflow-x-hidden overflow-y-hidden p-2"
          >
            <Command.Empty class="py-6 text-center text-sm text-muted-foreground">
              {$t('app.command_palette.empty')}
            </Command.Empty>

            <Command.Group value="suggestions" class="overflow-hidden p-1 text-foreground">
              <Command.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                {$t('app.command_palette.group_suggestions')}
              </Command.GroupHeading>
              <Command.GroupItems>
                <Command.Item value="calendar" class={commandMenuItemClassName}>
                  <CalendarIcon />
                  <span>{$t('app.command_palette.item_calendar')}</span>
                </Command.Item>
                <Command.Item value="emoji" class={commandMenuItemClassName}>
                  <SmileIcon />
                  <span>{$t('app.command_palette.item_search_emoji')}</span>
                </Command.Item>
                <Command.Item value="calculator" disabled class={commandMenuItemClassName}>
                  <CalculatorIcon />
                  <span>{$t('app.command_palette.item_calculator')}</span>
                </Command.Item>
              </Command.GroupItems>
            </Command.Group>

            <Divider orientation="horizontal" tone="muted" class="mx-2 my-1" />

            <Command.Group value="settings" class="overflow-hidden p-1 text-foreground">
              <Command.GroupHeading class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                {$t('app.command_palette.group_settings')}
              </Command.GroupHeading>
              <Command.GroupItems>
                <Command.Item value="profile" class={commandMenuItemClassName}>
                  <UserIcon />
                  <span>{$t('app.command_palette.item_profile')}</span>
                  <span class="ms-auto text-xs text-muted-foreground">{modShortcut('P')}</span>
                </Command.Item>
                <Command.Item value="billing" class={commandMenuItemClassName}>
                  <CreditCardIcon />
                  <span>{$t('app.command_palette.item_billing')}</span>
                  <span class="ms-auto text-xs text-muted-foreground">{modShortcut('B')}</span>
                </Command.Item>
                <Command.Item value="app-settings" class={commandMenuItemClassName}>
                  <SettingsIcon />
                  <span>{$t('app.command_palette.item_settings')}</span>
                  <span class="ms-auto text-xs text-muted-foreground">{modShortcut('S')}</span>
                </Command.Item>
              </Command.GroupItems>
            </Command.Group>
          </Command.List>
        </div>
      </div>
    </div>
  </Command.Root>
</div>

<style>
  /* Vertical “card flip” — list hinges from the top like a cube face */
  .pb-cube-panel {
    transform-origin: top center;
    border-radius: 0 0 calc(var(--radius) - 2px) calc(var(--radius) - 2px);
    transform: rotateX(-86deg) translate3d(0, -6px, 0);
    opacity: 0;
    filter: blur(0.5px);
    transition:
      transform 420ms cubic-bezier(0.22, 1, 0.32, 1),
      opacity 260ms ease,
      filter 260ms ease;
    will-change: transform, opacity;
    backface-visibility: hidden;
    -webkit-backface-visibility: hidden;
  }

  .pb-cube-panel[data-state='open'] {
    transform: rotateX(0deg) translate3d(0, 0, 0);
    opacity: 1;
    filter: blur(0);
  }

  .pb-cube-panel[data-state='closed'] {
    pointer-events: none;
  }
</style>
