<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { immichLink } from './immich-link';
  let { href, children, class: className, label, browserFallback = false }: { href: string; children: Snippet; class?: string; label?: string; browserFallback?: boolean } = $props();
  let agent = $state('');
  const appHref = $derived(immichLink(href, agent));
  onMount(() => { agent = navigator.userAgent; });
</script>
<a href={appHref} class={className} aria-label={label} target={/Android/i.test(agent) ? undefined : '_blank'} rel="noreferrer">{@render children()}</a>
{#if browserFallback && appHref !== href}
  · <a href={href} target="_blank" rel="noreferrer">Open in browser</a>
{/if}
