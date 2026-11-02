<script lang="ts">
  import ImmichLink from '#lib/ImmichLink.svelte';
  import ReplyForm from '#lib/ReplyForm.svelte';
  import { invalidateAll } from '$app/navigation';
  import { api } from '#lib/push-client.ts';
  let { data } = $props();
  let busy = $state(false);
  let feedback = $state('');
  $effect(() => {
    const id = data.mention.id;
    if (!data.mention.readAt) void markRead(id);
  });
  async function markRead(id: string) {
    busy = true;
    try { await api(`/api/mentions/${id}`, { method: 'PATCH' }); await invalidateAll(); }
    catch (error) { feedback = error instanceof Error ? error.message : 'Could not mark as read.'; }
    finally { busy = false; }
  }

</script>
<svelte:head><title>{data.mention.author} mentioned you · immich notify</title></svelte:head>
<article class="card">
  <span class="eyebrow">MENTION · {data.mention.readAt ? 'READ' : 'UNREAD'}</span>
  <h1>{data.mention.author} mentioned you</h1>
  <p class="muted">Album: {data.mention.album} · {new Date(data.mention.createdAt).toLocaleString()}</p>
  {#if data.mention.source && data.mention.assetId}<img src={`/api/mentions/${data.mention.id}/thumbnail?size=preview`} alt="Subject of the comment" decoding="async" />{/if}
  <blockquote>{data.mention.comment}</blockquote>
  {#if data.reply}<ReplyForm albumId={data.reply.albumId} activityId={data.reply.activityId} alias={data.reply.alias} author={data.mention.author} />{/if}
  {#if data.immichUrl}<p><ImmichLink href={data.immichUrl} browserFallback>Open in Immich</ImmichLink></p>
  {/if}
  {#if feedback && !data.mention.readAt}<button onclick={() => markRead(data.mention.id)} disabled={busy}>Retry marking as read</button>{/if}
  <p role="status">{feedback}</p>
</article>
<style>
  article { overflow-wrap: anywhere; } img { width: 100%; height: auto; border-radius: 10px; margin-top: 16px; }
  blockquote { white-space: pre-wrap; margin: 24px 0; padding: 16px; background: var(--unread); border-radius: 8px; }
  button { margin-right: 8px; }
</style>
