<script lang="ts">
  import { pauseEnrollment, supported, api } from '#lib/push-client.ts';
  let { users, current }: { users: string[]; current: string } = $props();
  let switching = $state(false);
  let switchError = $state('');
  async function switchUser(email: string) {
    if (email === current || switching) return;
    switching = true; switchError = '';
    try {
      await pauseEnrollment();
      if (supported()) {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager.getSubscription();
        if (subscription && !await subscription.unsubscribe()) throw new Error('Could not disconnect notifications. Reload and try again.');
      }
      await api('/api/local/identity', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: email }) });
      location.href = '/';
    } catch (cause) {
      switchError = cause instanceof Error ? cause.message : 'Could not switch accounts.';
      switching = false;
    }
  }
</script>
      <label for="local-test-user">Local test user</label>
      <select id="local-test-user" value={current} disabled={switching} onchange={event => void switchUser(event.currentTarget.value)}>
        {#each users as email}<option value={email}>{email}</option>{/each}
      </select>
      {#if switchError}<p role="alert">{switchError} Reload to resume notification enrollment.</p>{/if}
<style>
  label { display: block; font-size: 12px; margin-bottom: 6px; }
  select { font: inherit; width: 100%; max-width: 420px; min-height: 44px; padding: 8px; color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 6px; }
</style>
