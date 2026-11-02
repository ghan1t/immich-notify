<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { page } from '$app/state';
  import { startAutomaticEnrollment } from '#lib/push-client.ts';
  import LocalUserSwitcher from '#lib/LocalUserSwitcher.svelte';
  onMount(startAutomaticEnrollment);
  let { children, data }: { children: Snippet; data: { hosted: boolean; user: string; localUsers: string[]; isAdmin: boolean } } = $props();
  const tabs = $derived([{ href: '/', label: 'Inbox', active: page.url.pathname === '/' || page.url.pathname.startsWith('/mentions') },
    { href: '/config', label: 'Config', active: page.url.pathname.startsWith('/config') || page.url.pathname.startsWith('/immich') },
    { href: '/devices', label: 'Devices', active: page.url.pathname === '/devices' },
    ...(data.isAdmin ? [{ href: '/admin', label: 'Admin', active: page.url.pathname.startsWith('/admin') }] : [])]);
</script>

<div class="shell" class:admin={page.url.pathname.startsWith('/admin')}>
  <header>
    <div class="header-top">
      <a class="brand" href="/"><img src="/icon.svg" width="34" height="34" alt="" />immich notify</a>
      <div class="identity">
        <span>{data.user.split('@')[0]}</span>
      </div>
    </div>
    <nav aria-label="Main navigation">
      {#each tabs as tab}<a href={tab.href} aria-current={tab.active ? 'page' : undefined}>{tab.label}</a>{/each}
    </nav>
  </header>
  <main>{@render children()}</main>
  {#if __LOCAL_AUTH__ && !data.hosted}
    <footer>
      <LocalUserSwitcher users={data.localUsers} current={data.user} />
    </footer>
  {/if}
</div>

<style>
  :global(:root) {
    --paper: #f4f1e9;
    --surface: #faf8f2;
    --ink: #243e32;
    --pine: #2f624c;
    --nav-active: #e2eadc;
    --pine-dark: #244d3c;
    --apricot: #e8aa76;
    --unread: #dde7d5;
    --hover: #d3dfca;
    --line: #cfd5c6;
    --muted: #596c5e;
  }
  :global(*) { box-sizing: border-box; }
  :global(body) { margin: 0; background: var(--paper); color: var(--ink); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 15px; line-height: 1.5; }
  :global(a) { color: var(--pine); text-underline-offset: 4px; }
  :global(button) { font: inherit; cursor: pointer; border-radius: 6px; min-height: 44px; padding: 10px 16px; font-weight: 600; border: 1px solid var(--line); background: var(--surface); color: var(--ink); }
  :global(button.primary) { background: var(--pine); border-color: var(--pine); color: white; }
  :global(button:hover:not(:disabled)) { background: var(--hover); }
  :global(button.primary:hover:not(:disabled)) { background: var(--pine-dark); }
  :global(button:focus-visible), :global(a:focus-visible), :global(input:focus-visible) { outline: 3px solid var(--pine); outline-offset: 3px; }
  :global(button:disabled) { cursor: default; opacity: .45; }
  :global(h1) { font-family: Georgia, serif; font-size: 28px; letter-spacing: -.7px; line-height: 1.2; margin: 0 0 18px; font-weight: 500; }
  :global(h2) { font-size: 17px; letter-spacing: -.2px; margin: 0; font-weight: 600; }
  :global(p) { margin: 10px 0; }
  :global(.eyebrow) { font-size: 11px; letter-spacing: 1px; font-weight: 600; color: var(--muted); }
  :global(.muted) { color: var(--muted); }
  :global(.card) { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 20px; }
  .shell { min-height: 100dvh; display: flex; flex-direction: column; max-width: 840px; margin: 0 auto; padding: 0 16px; }
  .shell.admin { max-width: 1200px; }
  header { border-top: 3px solid var(--pine); border-bottom: 1px solid var(--line); }
  .header-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 56px; padding: 8px 0 4px; }
  .brand { display: inline-flex; gap: 10px; align-items: center; color: var(--ink); font-size: 19px; font-weight: 650; text-decoration: none; white-space: nowrap; }
  .identity { display: flex; align-items: center; gap: 10px; font-size: 12px; min-width: 0; max-width: 35%; margin-left: auto; }
  .identity span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  footer { border-top: 1px solid var(--line); padding: 16px 0; }
  nav { display: flex; gap: 3px; }
  nav a { position: relative; text-align: center; padding: 10px 10px; min-width: 0; min-height: 44px; color: var(--muted); font-weight: 550; font-size: 14px; text-decoration: none; border-radius: 2px 2px 0 0; border-bottom: 0; flex: 1; }
  nav a[aria-current="page"] { color: var(--pine); background: var(--nav-active); font-weight: 650; }
  nav a[aria-current="page"]::after { content: ''; position: absolute; bottom: -1px; left: 0; right: 0; height: 3px; background: var(--pine); }
  nav a:hover:not([aria-current="page"]) { color: var(--pine-dark); background: var(--hover); }
  main { flex: 1; padding: 18px 0 28px; }
  @media (min-width: 600px) { .shell { padding: 0 28px; } nav a { flex: initial; padding-inline: 22px; } main { padding-top: 20px; } :global(.card) { padding: 24px; } }
</style>
