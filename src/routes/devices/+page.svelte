<script lang="ts">
  import { onMount } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { api, pauseEnrollment, readyWorker, supported } from '#lib/push-client.ts';
  let { data } = $props();
  let busy = $state(false);
  let feedback = $state('');
  let permission = $state('Checking…');
  let worker = $state('Checking…');
  let subscription = $state('Checking…');
  onMount(() => {
    let active = true;
    let running = false;
    let refreshAgain = false;
    async function refresh() {
      if (document.visibilityState !== 'visible') return;
      if (running) { refreshAgain = true; return; }
      running = true;
      try {
        if (!supported()) {
          permission = 'Notification' in window ? Notification.permission : 'Unsupported';
          worker = 'serviceWorker' in navigator ? 'Unavailable' : 'Unsupported';
          subscription = 'Unsupported';
          return;
        }
        const registration = await readyWorker();
        const enrolled = await registration.pushManager.getSubscription();
        if (active) {
          permission = Notification.permission;
          worker = registration.active ? 'Ready' : 'Waiting';
          subscription = enrolled ? 'Present' : 'None';
          await invalidateAll();
        }
      } catch (error) {
        if (active) {
          permission = 'Notification' in window ? Notification.permission : 'Unsupported';
          worker = 'Unavailable'; subscription = 'Unavailable';
          feedback = error instanceof Error ? error.message : 'Could not check this browser.';
        }
      } finally {
        running = false;
        if (active && refreshAgain) { refreshAgain = false; void refresh(); }
      }
    }
    const update = () => { void refresh(); };
    update();
    const enrollmentChanged = (event: Event) => {
      feedback = event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : '';
      update();
    };
    window.addEventListener('push-status-change', enrollmentChanged);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      active = false;
      window.removeEventListener('push-status-change', enrollmentChanged);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  });
  async function remove(id: string, current: boolean) {
    busy = true; feedback = '';
    try {
      if (current) {
        await pauseEnrollment();
        const registration = await readyWorker();
        const subscription = await registration.pushManager.getSubscription();
        if (subscription && !await subscription.unsubscribe()) throw new Error('The browser could not unsubscribe. Try again.');
      }
      await api(`/api/push/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await invalidateAll();
      if (current) subscription = 'None';
      feedback = 'Device removed. Reopening the site enrolls it again.';
    } catch (error) { feedback = error instanceof Error ? error.message : 'Could not remove device.'; }
    finally { busy = false; }
  }
</script>
<svelte:head><title>Devices · immich notify</title></svelte:head>
<h1>Devices</h1>
<section class="card browser">
  <h2>This browser</h2>
  <dl aria-live="polite">
    <div><dt>Browser permission</dt><dd>{permission}</dd></div>
    <div><dt>Service worker</dt><dd>{worker}</dd></div>
    <div><dt>Browser subscription</dt><dd>{subscription}</dd></div>
    <div><dt>Server enrollment</dt><dd>{data.devices.some(device => device.current) ? 'Registered' : 'Missing'}</dd></div>
  </dl>
  {#if permission === 'granted' && !data.devices.some(device => device.current)}<p class="muted">Notification permission is granted, but this browser is not registered with the server. Automatic enrollment will try to reconnect; if it fails, reload to try again.</p>{/if}
  {#if permission === 'denied'}<p class="muted">Allow notifications in this site’s browser settings.</p>{/if}
  {#if permission === 'default'}<p class="muted">Allow the browser’s notification prompt to connect.</p>{/if}
</section>
<section class="card"><h2>Enrolled devices</h2>
  {#each data.devices as device (device.id)}
    <div class="device">
      <div><strong>{device.label}{device.current ? ' · This browser' : ''}</strong>
        <small>Device {device.id.slice(0, 8)} · Enrolled {new Date(device.enrolledAt).toLocaleString()}</small>
        <small>Last connected {new Date(device.lastSeenAt).toLocaleString()}</small></div>
      <button disabled={busy} onclick={() => remove(device.id, device.current)}>Remove device</button>
    </div>
  {:else}<p class="muted">No enrolled devices</p>{/each}
</section>
<p role="status">{feedback}</p>
<style>
  .browser { margin-bottom: 20px; } dl { margin: 16px 0 0; font-size: 13px; } dl div { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-top: 1px solid var(--line); } dt { color: var(--muted); } dd { margin: 0; font-weight: 600; text-transform: capitalize; }
  small { overflow-wrap: anywhere; } .device > div { min-width: 0; } .device button { flex-shrink: 0; }

  .device { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 16px 0; }
  .device + .device { border-top: 1px solid var(--line); } small { display: block; color: var(--muted); }
  @media (max-width: 600px) { .device { align-items: start; flex-direction: column; } }
</style>
