<script lang="ts">
  import ImmichLink from '#lib/ImmichLink.svelte';
  import ImmichMappingForm from '#lib/ImmichMappingForm.svelte';
  let { data } = $props();
  function albumGroup(album: (typeof data.albums)[number]) {
    const owned = album.participants.some(user => user.id === data.immichUserId && user.role === 'owner');
    const shared = album.shared || album.hasSharedLink || album.participants.some(user => user.id !== data.immichUserId);
    return !shared ? 'private' : owned ? 'owned' : 'shared';
  }
  const groups = $derived([
    { id: 'owned', title: 'Your own shared albums', albums: data.albums.filter(album => albumGroup(album) === 'owned') },
    { id: 'shared', title: 'Albums shared with you', albums: data.albums.filter(album => albumGroup(album) === 'shared') },
    { id: 'private', title: 'Your private albums', albums: data.albums.filter(album => albumGroup(album) === 'private') }
  ]);
</script>
<svelte:head><title>Config · immich notify</title></svelte:head>
<h1>Config</h1>
<section class="card account">
  <h2>Immich account</h2>
  <p class="email">{data.email}</p>
  <ImmichMappingForm email={data.email} immichUserId={data.immichUserId} aliases={data.aliases} hasApiKey={data.hasApiKey} />
</section>
<section class="card alias-directory">
  <h2>Mention aliases</h2>
  <p class="muted">Use these handles in Immich comments to notify people. The first alias is used for automatic reply mentions.</p>
  {#if data.mentionAliases.length}
    <ul>{#each data.mentionAliases as person}
      <li><strong>@{person.aliases[0]}</strong>{person.own ? ' (you)' : ''}{#if person.aliases.length > 1}<span class="muted"> · also {person.aliases.slice(1).map(alias => `@${alias}`).join(', ')}</span>{/if}</li>
    {/each}</ul>
  {:else}<p class="muted">No mention aliases configured yet.</p>{/if}
</section>
<div class="albums">
  {#if data.activityError}<p role="status" class="card muted">{data.activityError}</p>{/if}
  {#if !data.configured}<p class="card muted">Immich is not configured.</p>
  {:else if data.hasApiKey}
    {#each groups as group (group.id)}
      {#if group.albums.length}
        {@const watched = group.albums.filter(album => album.watched).length}
        <section class="card album-group" aria-labelledby={`albums-${group.id}`}>
          <h2 id={`albums-${group.id}`}>{group.title} <span class="group-count">{group.albums.length}</span></h2>
          <p class="group-subtitle muted">{watched === 0 ? 'Not watched' : watched === group.albums.length ? 'Watching mentions' : `Watching mentions · ${watched} of ${group.albums.length} albums`}</p>
          {#each group.albums as album (album.id)}
            <div class="album">
              <ImmichLink class="album-cover" href={album.immichUrl} label={`Open ${album.name} in Immich`}>
                <svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="5" y="6" width="22" height="20" rx="3" stroke="currentColor" stroke-width="1.5" /><circle cx="12" cy="12" r="2" fill="currentColor" /><path d="m6 23 8-8 5 5 4-4 4 5" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" /></svg>
                {#if album.thumbnailAssetId}<img src={`/api/immich/${album.id}/thumbnail`} alt="" width="80" height="80" loading="lazy" decoding="async" onerror={event => event.currentTarget.setAttribute('hidden', '')} />{/if}
              </ImmichLink>
              <div class="album-details">
              <div class="album-title"><ImmichLink class="album-link" href={album.immichUrl}><strong>{album.name}</strong></ImmichLink> <small class="monitoring" class:not-monitored={!album.watched}>({album.watched ? 'monitored' : 'not monitored'})</small></div>
              <span class="muted">Users: {album.participants.map(user => `${user.name} (${user.id === data.immichUserId ? 'you, ' : ''}${user.role})`).join(', ')}</span>
              <span class="muted">Shared links: {album.hasSharedLink ? 'Yes' : 'None'}</span>
              {#each album.activities as activity (activity.id)}
                <a class="activity" href={`/immich/${album.id}/${activity.id}`}>
                  {activity.assetId ? 'Photo comment' : 'Album comment'} · {new Date(activity.createdAt).toLocaleString()}
                </a>
              {/each}
              </div>
            </div>
          {/each}
        </section>
      {/if}
    {/each}
    {#if data.albums.length === 0}<p class="card muted">No albums</p>{/if}
  {/if}
</div>
<style>
  .email { overflow-wrap: anywhere; color: var(--muted); font-size: 14px; }
  .alias-directory { margin-bottom: 20px; overflow-wrap: anywhere; } .alias-directory p { font-size: 13px; } .alias-directory ul { padding-left: 20px; }
  .account { margin-bottom: 20px; } .album { display: grid; grid-template-columns: 64px minmax(0, 1fr); align-items: start; gap: 12px; border-top: 1px solid var(--line); padding: 16px 0; overflow-wrap: anywhere; } .album:last-child { padding-bottom: 0; }
  .album-details { display: grid; gap: 4px; min-width: 0; }
  :global(.album-link) { color: inherit; text-decoration: none; }
  :global(.album-cover) { display: grid; place-items: center; position: relative; width: 64px; height: 64px; border-radius: 6px; overflow: hidden; background: var(--unread); color: var(--muted); }
  :global(.album-cover) svg { width: 32px; height: 32px; }
  :global(.album-cover) img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  @media (min-width: 600px) { .album { grid-template-columns: 80px minmax(0, 1fr); gap: 16px; } :global(.album-cover) { width: 80px; height: 80px; } }
  .albums { display: grid; gap: 20px; }
  .album-group h2 { margin: 0; font-size: 21px; line-height: 1.3; font-weight: 650; }
  .group-count { color: var(--muted); font-size: 14px; font-weight: 400; margin-left: 6px; }
  .group-subtitle { font-size: 12px; margin: 3px 0 12px; }
  .monitoring { font-size: 12px; font-weight: 400; color: var(--muted); }
  .monitoring.not-monitored { color: var(--ink); font-weight: 600; }
  .album span, .activity { font-size: 12px; } .activity { margin-top: 8px; }
</style>
