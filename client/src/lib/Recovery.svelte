<script lang="ts">
  import { errorMessage, request, type AppSession, type GoogleConnection } from './api'

  let { session, onChange }: { session: AppSession; onChange: () => Promise<void> } = $props()
  let password = $state('')
  let clientId = $state('')
  let clientSecret = $state('')
  let google = $state<GoogleConnection | null>(null)
  let error = $state('')
  let busy = $state(false)
  let message = $state('')
  let uploadFile = $state<File | null>(null)

  async function run(action: () => Promise<void>) {
    busy = true
    error = ''
    try {
      await action()
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      busy = false
    }
  }

  async function loadGoogle() {
    google = await request<GoogleConnection>('/admin/google')
    clientId = google.clientId
  }

  async function signIn() {
    await request('/admin/login', { method: 'POST', body: JSON.stringify({ password }) })
    password = ''
    await onChange()
  }

  async function signOut() {
    await request('/admin/logout', { method: 'POST' })
    await onChange()
  }

  async function saveGoogle() {
    await request('/admin/google', { method: 'PUT', body: JSON.stringify({ clientId, clientSecret }) })
    clientSecret = ''
    await loadGoogle()
    message = 'Credentials saved. Connect to Google to continue.'
  }

  async function connectGoogle() {
    const result = await request<{ url: string }>('/admin/google/connect', { method: 'POST' })
    window.location.assign(result.url)
  }

  async function startNew() {
    if (!window.confirm('Start a new empty inventory? If you have an existing backup, restore it instead.')) return
    await request('/admin/recovery/new', { method: 'POST' })
    await onChange()
  }

  async function restore() {
    await request('/admin/recovery/restore', { method: 'POST' })
    await onChange()
  }

  async function restoreFile() {
    if (!uploadFile) return
    await request('/admin/recovery/upload', { method: 'POST', headers: { 'Content-Type': 'application/vnd.sqlite3' }, body: uploadFile })
    await onChange()
  }

  $effect(() => {
    if (session.admin && !session.completed) run(loadGoogle)
  })

  const result = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('google')
  if (result === 'connected') message = 'Google Drive connected.'
  if (result === 'failed') message = 'Could not connect to Google Drive. Check the credentials and try again.'
  if (result) history.replaceState(null, '', '#/admin')
</script>

<div class="page-title">
  <h1>Inventory recovery</h1>
  {#if session.admin}<button class="secondary" type="button" disabled={busy} onclick={() => run(signOut)}>Sign out</button>{/if}
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if !session.admin}
  <p>No local database was found. Sign in to restore a backup or create a new inventory.</p>
  <form class="panel form-panel stack" onsubmit={(event) => { event.preventDefault(); run(signIn) }}>
    <label for="recovery-password">Master password</label>
    <input id="recovery-password" type="password" bind:value={password} autocomplete="current-password" required />
    <div class="button-row"><button type="submit" disabled={busy}>Sign in</button></div>
  </form>
{:else if session.completed}
  <p role="status">The database is ready. Restart the app to continue.</p>
{:else}
  {#if session.recoveryError}<p class="error" role="alert">{session.recoveryError}</p>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  <div class="backup-sections">
    <section class="panel">
      <h2>Restore from Google Drive</h2>
      <p>Connect the same Google account and client used for the backup. No backup will be uploaded during recovery.</p>
      {#if google}
        {#if google.connected}<p>Connected as {google.account}.</p>{/if}
        <form class="stack" onsubmit={(event) => { event.preventDefault(); run(saveGoogle) }}>
          <label for="recovery-client-id">Client ID</label>
          <input id="recovery-client-id" bind:value={clientId} autocomplete="off" required />
          <label for="recovery-client-secret">Client secret</label>
          <input id="recovery-client-secret" type="password" bind:value={clientSecret} autocomplete="off" required />
          <div class="button-row"><button type="submit" disabled={busy}>Save credentials</button></div>
        </form>
        <div class="button-row">
          {#if google.configured}<button type="button" disabled={busy} onclick={() => run(connectGoogle)}>{google.connected ? 'Reconnect' : 'Connect to Google'}</button>{/if}
          <button type="button" disabled={busy || !google.connected} onclick={() => run(restore)}>Restore backup</button>
        </div>
      {/if}
    </section>
    <section class="panel">
      <h2>Restore from a file</h2>
      <p>Upload a database you downloaded from this app.</p>
      <form class="stack" onsubmit={(event) => { event.preventDefault(); run(restoreFile) }}>
        <label for="recovery-file">Database to restore</label>
        <input id="recovery-file" type="file" accept=".db,application/vnd.sqlite3" onchange={(event) => { uploadFile = event.currentTarget.files?.[0] ?? null }} />
        <div class="button-row"><button type="submit" disabled={busy || !uploadFile}>Upload database</button></div>
      </form>
    </section>
    <section class="panel">
      <h2>New inventory</h2>
      <p>Only choose this if you do not need to restore an existing inventory.</p>
      <button class="secondary" type="button" disabled={busy} onclick={() => run(startNew)}>Start a new inventory</button>
    </section>
  </div>
{/if}
