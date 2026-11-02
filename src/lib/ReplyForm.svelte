<script lang="ts">
  import { tick } from 'svelte';
  import { api } from '#lib/push-client.ts';
  let { albumId, activityId, alias, author }: { albumId: string; activityId: string; alias: string | null; author: string } = $props();
  const prefix = $derived(alias ? `@${alias} ` : '');
  let text = $state('');
  let busy = $state(false);
  let feedback = $state('');
  let replies = $state<{ text: string; createdAt: string }[]>([]);
  let textarea: HTMLTextAreaElement;
  let context = $state('');
  const canSend = $derived(!busy && !!text.trim() && text.trim() !== prefix.trim());
  $effect(() => {
    const key = `${albumId}/${activityId}`;
    if (context !== key) { context = key; text = prefix; feedback = ''; replies = []; }
  });
  function shortcut(event: KeyboardEvent) {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat && canSend) textarea.form?.requestSubmit();
  }
  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!canSend) return;
    const submittedText = text.trim();
    const submittedContext = context;
    const nextPrefix = prefix;
    busy = true; feedback = '';
    try {
      const result = await api<{ message: string }>(`/api/immich/${albumId}/${activityId}/reply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ comment: submittedText })
      });
      if (context !== submittedContext) return;
      replies.push({ text: submittedText, createdAt: new Date().toISOString() });
      text = nextPrefix;
      feedback = result.message;
      await tick();
      textarea.focus();
      textarea.setSelectionRange(text.length, text.length);
    } catch (cause) {
      if (context === submittedContext) feedback = cause instanceof Error ? cause.message : 'Could not send reply.';
    } finally { busy = false; }
  }
</script>
{#if replies.length}
  <section class="replies" aria-label="Your sent replies" aria-live="polite" aria-relevant="additions">
    {#each replies as reply}
      <article class="reply">
        <p class="muted meta">You · <time datetime={reply.createdAt}>{new Date(reply.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></p>
        <p class="reply-text">{reply.text}</p>
      </article>
    {/each}
  </section>
{/if}
<form onsubmit={send}>
  <label for="reply">Reply to {author}</label>
  {#if !alias}<p class="muted help">This user has no monitored alias. Your reply will be posted without an automatic mention.</p>{/if}
  <textarea id="reply" bind:this={textarea} bind:value={text} onkeydown={shortcut} rows="3" maxlength="4000" required readonly={busy} aria-describedby="reply-help" aria-keyshortcuts="Meta+Enter Control+Enter"></textarea>
  <p id="reply-help" class="muted help">Posts to the same photo or album in Immich using your account. ⌘Enter or Ctrl+Enter to send.</p>
  <button class="primary" disabled={!canSend}>{busy ? 'Sending…' : 'Send reply'}</button>
  <p role="status">{feedback}</p>
</form>
<style>
  .replies { display: grid; gap: 12px; margin-bottom: 24px; }
  .reply { padding: 16px; border: 1px solid var(--line); border-radius: 8px; }
  .meta { font-size: 12px; margin: 0 0 8px; }
  .reply-text { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
  form { margin: 0 0 24px; } label { display: block; font-weight: 600; margin-bottom: 8px; }
  textarea { display: block; width: 100%; resize: vertical; padding: 12px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--ink); font: inherit; font-size: 16px; }
  textarea:focus-visible { outline: 3px solid var(--pine); outline-offset: 3px; }
  .help { font-size: 12px; } button { margin-top: 8px; }
</style>
