<script lang="ts">import ImmichLink from '#lib/ImmichLink.svelte'; import ReplyForm from '#lib/ReplyForm.svelte'; let { data } = $props();</script>
<svelte:head><title>Comment in Album: {data.album.name} · immich notify</title></svelte:head>
<article class="card">
  <span class="eyebrow">{data.baseline ? 'BASELINED COMMENT' : 'NEW COMMENT'}</span>
  <h1>{data.activity.author} commented</h1>
  <p class="muted">Album: {data.album.name} · {new Date(data.activity.createdAt).toLocaleString()}</p>
  {#if data.activity.assetId}<img src={`/api/immich/${data.album.id}/${data.activity.id}/thumbnail?size=preview`} alt="Scene referenced by this comment" />{/if}
  <blockquote>{data.activity.comment}</blockquote>
  <ReplyForm albumId={data.album.id} activityId={data.activity.id} alias={data.replyAlias} author={data.activity.author} />
  <p><ImmichLink href={data.immichUrl} browserFallback>Open in Immich</ImmichLink></p>
</article>
<style>article { overflow-wrap: anywhere; } img { width: 100%; height: auto; border-radius: 10px; margin-top: 16px; } blockquote { white-space: pre-wrap; overflow-wrap: anywhere; margin: 24px 0; padding: 16px; background: var(--unread); border-radius: 8px; }</style>
