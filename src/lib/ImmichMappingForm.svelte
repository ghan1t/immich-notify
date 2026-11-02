<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { api } from '#lib/push-client.ts';
  let { email, immichUserId, aliases, hasApiKey = false, label = 'Immich user ID' }: { email: string; immichUserId: string | null; aliases?: string[]; hasApiKey?: boolean; label?: string } = $props();
  let busy = $state(false);
  let feedback = $state('');
  async function save(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const value = String(new FormData(form).get('immichUserId') ?? '').trim();
    busy = true; feedback = '';
    try {
      const fields = new FormData(form);
      await api('/api/immich/mappings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, immichUserId: value || null,
        apiKey: String(fields.get('apiKey') ?? '').trim(), removeApiKey: fields.has('removeApiKey'),
        ...(aliases !== undefined ? { aliases: String(new FormData(form).get('aliases') ?? '').split(/[\s,]+/).filter(Boolean) } : {}) }) });
      form.querySelector<HTMLInputElement>('[name="apiKey"]')!.value = '';
      form.querySelector<HTMLInputElement>('[name="removeApiKey"]')!.checked = false;
      await invalidateAll(); feedback = 'Saved.';
    } catch (error) { feedback = error instanceof Error ? error.message : 'Could not save mapping.'; }
    finally { busy = false; }
  }
</script>
<form onsubmit={save}>
  <label>{label}<input name="immichUserId" value={immichUserId ?? ''} placeholder="Immich user UUID" autocomplete="off" /></label>
  <label>Immich API key<input name="apiKey" type="password" autocomplete="new-password" /></label>
  <p class="help">{hasApiKey ? 'A key is saved. Leave blank to keep it.' : 'No key saved.'}</p>
  <p class="help">Permissions: user.read, album.read, activity.read, activity.statistics, asset.view, activity.create</p>
  <label><input name="removeApiKey" type="checkbox" disabled={!hasApiKey} /> Remove saved key</label>
  {#if aliases !== undefined}
    <label>Mention aliases (without @)<input name="aliases" value={aliases.join(', ')} autocomplete="off" aria-describedby={`aliases-help-${email}`} /></label>
    <p id={`aliases-help-${email}`} class="help">Comma-separated, case-insensitive.</p>
  {/if}
  <button disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
  <span role="status">{feedback}</span>
</form>
<style>
  form { margin: 16px 0; } label { display: block; font-size: 14px; } input { display: block; margin: 6px 0 10px; padding: 12px; border: 1px solid var(--line); border-radius: 6px; width: 100%; font: inherit; font-size: 16px; min-width: 0; }
  span { display: block; font-size: 12px; margin-top: 8px; }
  .help { font-size: 12px; color: var(--muted); }
  input[type="checkbox"] { display: inline; width: auto; }
</style>
