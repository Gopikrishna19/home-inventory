<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { downloadFile, errorMessage, request, type AccessUser, type AppSession, type BackupStatus, type GoogleConnection } from './api'

  let { session, route, onChange }: { session: AppSession; route: string; onChange: () => Promise<void> } = $props()

  let password = $state('')
  let homeName = $state(untrack(() => session.homeName))
  let users = $state<AccessUser[]>([])
  let loading = $state(true)
  let busy = $state(false)
  let saved = $state(false)
  let error = $state('')
  let google = $state<GoogleConnection | null>(null)
  let clientId = $state('')
  let clientSecret = $state('')
  let googleMessage = $state('')
  let backup = $state<BackupStatus | null>(null)
  let uploadFile = $state<File | null>(null)
  let uploadMessage = $state('')
  let uploadLimitMiB = $state<number | undefined>()
  let uploadLimitSaved = $state(false)

  const statusLabels = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Declined' }
  const statusOrder = { pending: 0, approved: 1, rejected: 2 }
  const sortedUsers = $derived([...users].sort((first, second) => statusOrder[first.status] - statusOrder[second.status]))
  const pendingCount = $derived(users.filter((user) => user.status === 'pending').length)
  const page = $derived(route.split('?')[0])
  const section = $derived(page.startsWith('/admin/backup') ? 'backup' : page === '/admin/users' ? 'users' : 'application')

  async function run(action: () => Promise<void>) {
    busy = true
    saved = false
    error = ''
    try {
      await action()
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      busy = false
    }
  }

  async function loadUsers() {
    users = await request<AccessUser[]>('/admin/users')
    loading = false
  }

  async function loadAdmin() {
    await loadUsers()
    google = await request<GoogleConnection>('/admin/google')
    clientId = google.clientId
    backup = await request<BackupStatus>('/admin/backup')
    uploadLimitMiB = backup.uploadLimitMiB
  }

  async function setAutomaticBackup(enabled: boolean) {
    backup = await request<BackupStatus>('/admin/backup', { method: 'PUT', body: JSON.stringify({ enabled }) })
  }

  async function saveUploadLimit() {
    if (uploadLimitMiB === undefined || !Number.isInteger(uploadLimitMiB) || uploadLimitMiB < 1 || uploadLimitMiB > 1024) {
      throw new Error('Enter an upload limit between 1 and 1024 MiB.')
    }
    backup = await request<BackupStatus>('/admin/backup/upload-limit', {
      method: 'PUT', body: JSON.stringify({ uploadLimitMiB }),
    })
    uploadLimitMiB = backup.uploadLimitMiB
    uploadLimitSaved = true
  }

  async function checkBackup() {
    backup = await request<BackupStatus>('/admin/backup/check', { method: 'POST' })
  }

  async function backupNow() {
    if (!backup) return
    const conflict = backup.syncState === 'conflict'
    if (conflict && !window.confirm('Replace the Drive backup with this local inventory? The Drive backup may contain newer changes.')) return
    const override = conflict ? { fileId: backup.remoteFile?.id ?? null, modifiedTime: backup.remoteFile?.modifiedTime ?? null } : undefined
    try {
      backup = await request<BackupStatus>('/admin/backup/now', { method: 'POST', body: JSON.stringify({ override }) })
    } finally {
      backup = await request<BackupStatus>('/admin/backup')
    }
  }

  async function restoreBackup() {
    const file = backup?.remoteFile
    if (!file) return
    if (!window.confirm('Replace this local inventory with the Drive backup? A copy of the current database will be kept on the server.')) return
    await request('/admin/backup/restore', { method: 'POST', body: JSON.stringify(file) })
    await onChange()
    await loadAdmin()
    googleMessage = 'Inventory restored from Google Drive.'
  }

  async function uploadBackup() {
    if (!uploadFile) return
    uploadMessage = ''
    if (backup && uploadFile.size > backup.uploadLimitMiB * 1024 * 1024) {
      throw new Error(`Database exceeds the ${backup.uploadLimitMiB} MiB upload limit.`)
    }
    const options = { method: 'POST', headers: { 'Content-Type': 'application/vnd.sqlite3' }, body: uploadFile }
    await request('/admin/backup/upload/validate', options)
    if (!window.confirm('Replace this inventory with the selected database? A copy of the current database will be kept on the server.')) return
    await request('/admin/backup/upload', options)
    uploadFile = null
    await onChange()
    await loadAdmin()
    uploadMessage = 'Database restored. Check Google Drive backup status before uploading.'
  }

  async function saveGoogle() {
    await request('/admin/google', { method: 'PUT', body: JSON.stringify({ clientId, clientSecret }) })
    clientSecret = ''
    google = await request<GoogleConnection>('/admin/google')
    googleMessage = 'Credentials saved. Connect to Google to finish setup.'
  }

  async function connectGoogle() {
    const result = await request<{ url: string }>('/admin/google/connect', { method: 'POST' })
    window.location.assign(result.url)
  }

  async function removeGoogle() {
    if (!window.confirm('Remove the saved Google credentials and disconnect this app? Existing Drive files will not be deleted.')) return
    await request('/admin/google', { method: 'DELETE' })
    google = await request<GoogleConnection>('/admin/google')
    clientId = ''
    clientSecret = ''
    googleMessage = 'Google credentials removed. Existing Drive files were not deleted.'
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

  async function saveSettings() {
    await request('/admin/settings', { method: 'PUT', body: JSON.stringify({ homeName }) })
    await onChange()
    saved = true
  }

  async function setStatus(user: AccessUser, status: AccessUser['status']) {
    await request(`/admin/users/${user.id}`, { method: 'PATCH', body: JSON.stringify({ status }) })
    await loadUsers()
  }

  async function remove(user: AccessUser) {
    if (!window.confirm(`Remove "${user.name}"? They will have to request access again with a new passkey.`)) return
    await request(`/admin/users/${user.id}`, { method: 'DELETE' })
    await loadUsers()
  }

  $effect(() => {
    if (!session.admin) return
    untrack(() => run(loadAdmin))
    const interval = setInterval(() => {
      request<BackupStatus>('/admin/backup').then((result) => { backup = result }).catch((caught) => { error = errorMessage(caught) })
      loadUsers().catch((caught) => { error = errorMessage(caught) })
    }, 15_000)
    return () => clearInterval(interval)
  })

  onMount(() => {
    const result = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('google')
    if (result === 'connected') googleMessage = 'Google Drive connected.'
    if (result === 'failed') googleMessage = 'Could not connect to Google Drive. Check the client credentials, redirect URI and Drive API, then try again.'
    if (result) window.location.hash = '#/admin/backup'
  })
</script>

<div class="page-title">
  <h1>Admin</h1>
  <div class="location-actions">
    <a class="button secondary" href="#/">Back to inventory</a>
    {#if session.admin}<button class="secondary" type="button" disabled={busy} onclick={() => run(signOut)}>Sign out</button>{/if}
  </div>
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if !session.admin}
  <form class="panel form-panel stack" onsubmit={(event) => { event.preventDefault(); run(signIn) }}>
    <label for="admin-password">Master password</label>
    <input id="admin-password" type="password" bind:value={password} autocomplete="current-password" required />
    <div class="button-row"><button type="submit" disabled={busy}>Sign in</button></div>
  </form>
{:else}
  <nav class="admin-nav" aria-label="Admin">
    <a href="#/admin" aria-current={section === 'application' ? 'page' : undefined}>Application</a>
    <a href="#/admin/backup" aria-current={section === 'backup' ? 'page' : undefined}>Backup</a>
    <a href="#/admin/users" aria-current={section === 'users' ? 'page' : undefined}>
      Users{#if pendingCount}<span class="approval-badge" aria-label="{pendingCount} pending approvals">{pendingCount}</span>{/if}
    </a>
  </nav>
  {#if section === 'application'}
    <section class="panel form-panel">
      <h2>Application name</h2>
      <form class="stack" onsubmit={(event) => { event.preventDefault(); run(saveSettings) }}>
        <label for="home-name">Home name</label>
        <input id="home-name" bind:value={homeName} maxlength="100" pattern=".*\S.*" required oninput={() => { saved = false }} />
        <div class="button-row"><button type="submit" disabled={busy}>Save</button></div>
        {#if saved}<p class="muted" role="status">Saved.</p>{/if}
      </form>
    </section>
  {:else if section === 'backup'}
    <div class="backup-sections">
      <section class="panel form-panel">
        <h2>Backup settings</h2>
        <p class="muted">Changes are grouped for up to five minutes before uploading. Failed uploads are retried.</p>
        {#if backup}
          <p>Automatic backups: {!backup.enabled ? 'Off' : backup.syncState === 'conflict' || backup.syncState === 'unavailable' ? 'Paused' : !backup.connected ? 'On (Google Drive not connected)' : 'On'}</p>
          <button class="secondary" type="button" disabled={busy} onclick={() => run(() => setAutomaticBackup(!backup?.enabled))}>{backup.enabled ? 'Pause automatic backups' : 'Enable automatic backups'}</button>
          <form class="stack upload-form" onsubmit={(event) => { event.preventDefault(); run(saveUploadLimit) }}>
            <label for="upload-limit">Database upload limit (MiB)</label>
            <input id="upload-limit" type="number" min="1" max="1024" step="1" bind:value={uploadLimitMiB} oninput={() => { uploadLimitSaved = false }} required />
            <p class="muted">Larger uploads use more server memory. Choose between 1 and 1024 MiB.</p>
            <div class="button-row"><button type="submit" disabled={busy}>Save upload limit</button></div>
            {#if uploadLimitSaved}<p class="muted" role="status">Upload limit saved.</p>{/if}
          </form>
        {/if}
      </section>
      <section class="panel form-panel">
        <h2>Manual backup</h2>
        <p class="muted">Download the current inventory or restore a previously downloaded database.{#if backup} Upload limit: {backup.uploadLimitMiB} MiB.{/if}</p>
        <div class="button-row"><button class="secondary" type="button" disabled={busy} onclick={() => run(() => downloadFile('/admin/backup/download', 'home-inventory.db'))}>Download database</button></div>
        <form class="stack upload-form" onsubmit={(event) => { event.preventDefault(); run(uploadBackup) }}>
          <label for="backup-file">Database to restore</label>
          <input id="backup-file" type="file" accept=".db,application/vnd.sqlite3" onchange={(event) => { uploadFile = event.currentTarget.files?.[0] ?? null; uploadMessage = '' }} />
          <div class="button-row"><button type="submit" disabled={busy || !uploadFile}>Upload database</button></div>
        </form>
        {#if uploadMessage}<p role="status">{uploadMessage}</p>{/if}
      </section>
    <section class="panel form-panel">
      <h2>Google Drive</h2>
      <p class="muted">Connect Google Drive to store backups.</p>
      {#if googleMessage}<p role="status">{googleMessage}</p>{/if}
      {#if backup}
        {#if backup.inProgress}<p role="status">Backup in progress...</p>
        {:else if backup.pending}<p role="status">Changes waiting for backup.</p>{/if}
        {#if backup.syncState === 'checking'}<p role="status">Checking Drive backup...</p>{/if}
        {#if backup.syncError}<p class="error" role="alert">{backup.syncError}</p>{/if}
        {#if backup.lastSuccessAt}<p class="muted">Last backup: {new Date(backup.lastSuccessAt).toLocaleString()}</p>{/if}
        {#if backup.lastError}<p class="error" role="alert">{backup.lastError}</p>{/if}
        <div class="button-row">
          <button type="button" disabled={busy || !backup.connected || backup.syncState === 'checking' || backup.syncState === 'unavailable'} onclick={() => run(backupNow)}>Back up now</button>
          <button class="secondary" type="button" disabled={busy || !backup.remoteFile || backup.syncState === 'checking'} onclick={() => run(restoreBackup)}>Restore from Drive</button>
          {#if backup.syncState === 'unavailable'}<button class="secondary" type="button" disabled={busy} onclick={() => run(checkBackup)}>Retry Drive check</button>{/if}
        </div>
      {/if}
      {#if google}
        {#if google.connected}
          <p>Connected as {google.account}.</p>
        {:else}
          <p class="muted">{google.configured ? 'Credentials saved; not connected.' : 'Not configured.'}</p>
        {/if}
        <form class="stack" onsubmit={(event) => { event.preventDefault(); run(saveGoogle) }}>
          <label for="google-client-id">Client ID</label>
          <input id="google-client-id" bind:value={clientId} autocomplete="off" required />
          <label for="google-client-secret">Client secret</label>
          <input id="google-client-secret" type="password" bind:value={clientSecret} autocomplete="off" required />
          {#if google.configured}<p class="muted">Saving new credentials disconnects the current account.</p>{/if}
          <div class="button-row"><button type="submit" disabled={busy}>Save credentials</button></div>
        </form>
        {#if google.configured}
          <div class="button-row">
            <button type="button" disabled={busy} onclick={() => run(connectGoogle)}>{google.connected ? 'Reconnect' : 'Connect to Google'}</button>
            <button class="danger" type="button" disabled={busy} onclick={() => run(removeGoogle)}>Remove credentials</button>
          </div>
        {/if}
      {/if}
    </section>
    </div>
  {:else}
  <section>
    <h2>Users</h2>
    {#if loading}
      {#if !error}<p class="muted">Loading people...</p>{/if}
    {:else if users.length === 0}
      <p class="muted">No one has requested access yet.</p>
    {:else}
      <ul class="user-cards">
        {#each sortedUsers as user (user.id)}
          <li class="panel">
            <div><strong>{user.name}</strong><p class="muted">{statusLabels[user.status]} · {new Date(user.createdAt).toLocaleString()}</p></div>
            <div class="button-row">
              {#if user.status !== 'approved'}<button class="small" type="button" disabled={busy} onclick={() => run(() => setStatus(user, 'approved'))}>Approve</button>{/if}
              {#if user.status === 'pending'}<button class="danger small" type="button" disabled={busy} onclick={() => run(() => setStatus(user, 'rejected'))}>Decline</button>{/if}
              {#if user.status === 'approved'}<button class="danger small" type="button" disabled={busy} onclick={() => run(() => setStatus(user, 'rejected'))}>Revoke</button>{/if}
              {#if user.status === 'rejected'}<button class="icon-action" type="button" disabled={busy} onclick={() => run(() => remove(user))} aria-label="Remove {user.name}" title="Remove {user.name}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>{/if}
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
  {/if}
{/if}
