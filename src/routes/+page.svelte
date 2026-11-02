<script lang="ts">
  let { data } = $props();
  const unread = $derived(data.mentions.filter(item => !item.readAt).length);
</script>
<svelte:head><title>Inbox · immich notify</title></svelte:head>
<div class="page-heading"><h1>Inbox</h1>{#if unread}<span class="count">{unread} unread</span>{/if}</div>
<section class="inbox" aria-label="Mentions">
  {#each data.mentions as mention (mention.id)}
    <a class="inbox-item" class:unread={!mention.readAt} href={`/mentions/${mention.id}`}>
      <div class="item-heading"><strong>{mention.author} mentioned you</strong>{#if !mention.readAt}<span class="unread-label"><span></span>Unread</span>{:else}<span class="read-label">Read</span>{/if}</div>
      <span class="comment">{mention.comment}</span>
      <span class="metadata">Album: {mention.album}<time datetime={mention.createdAt}>{new Date(mention.createdAt).toLocaleString()}</time></span>
    </a>
  {:else}<p class="empty muted">No mentions</p>{/each}
</section>
<style>
  .page-heading { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; } h1 { margin: 0; }
  .count { border-radius: 4px; padding: 3px 8px; font-size: 12px; color: var(--ink); background: var(--apricot); margin-left: auto; font-weight: 600; }
  .inbox { border-top: 1px solid var(--line); overflow: hidden; }
  .inbox-item { display: grid; gap: 5px; padding: 14px 12px; border-left: 3px solid transparent; text-decoration: none; color: inherit; overflow-wrap: anywhere; }
  .inbox-item + .inbox-item { border-top: 1px solid var(--line); }
  .inbox-item.unread { background: var(--unread); border-left-color: var(--pine); }
  .inbox-item:hover { background: var(--hover); }
  .item-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
  strong { font-weight: 500; } .unread strong { font-weight: 700; }
  .unread-label { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--pine-dark); white-space: nowrap; }
  .read-label { font-size: 11px; color: var(--muted); }
  .inbox-item:not(.unread) .comment { color: var(--muted); }
  .unread-label span { height: 6px; width: 6px; border-radius: 50%; background: currentColor; }
  .comment { white-space: pre-wrap; display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .metadata { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
  .empty { padding: 36px 20px; text-align: center; margin: 0; }
  @media (min-width: 600px) { .inbox-item { padding: 14px 16px; } .metadata { flex-direction: row; justify-content: space-between; gap: 16px; } }
</style>
