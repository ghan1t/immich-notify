<script lang="ts">import ImmichMappingForm from '#lib/ImmichMappingForm.svelte'; let { data } = $props();</script>
<svelte:head><title>Admin · immich notify</title></svelte:head>
<h1>Admin</h1>
<h2>User mappings</h2>
<div class="users">
  {#each data.mappings as user (user.email)}
    <section class="card"><h2>{user.email}</h2><ImmichMappingForm email={user.email} immichUserId={user.immichUserId} aliases={user.aliases ?? []} hasApiKey={user.hasApiKey} label="Immich user ID" /></section>
  {:else}<p class="muted">No users</p>{/each}
</div>
<style>.users { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 20px; margin-top: 20px; } h2 { overflow-wrap: anywhere; }</style>
