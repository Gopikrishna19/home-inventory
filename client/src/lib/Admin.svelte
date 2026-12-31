<script lang="ts">
  import { untrack } from 'svelte'
  import { errorMessage, request, type AccessUser, type AppSession } from './api'

  let { session, onChange }: { session: AppSession; onChange: () => Promise<void> } = $props()

  let password = $state('')
  let homeName = $state(untrack(() => session.homeName))
  let users = $state<AccessUser[]>([])
  let loading = $state(true)
  let busy = $state(false)
  let saved = $state(false)
  let error = $state('')

  const statusLabels = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Declined' }
  const statusOrder = { pending: 0, approved: 1, rejected: 2 }
  const sortedUsers = $derived([...users].sort((first, second) => statusOrder[first.status] - statusOrder[second.status]))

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
    if (session.admin) untrack(() => run(loadUsers))
  })
</script>

<div class="page-title">
  <h1>Admin</h1>
  {#if session.admin}<button class="secondary" type="button" disabled={busy} onclick={() => run(signOut)}>Sign out</button>{/if}
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if !session.admin}
  <form class="panel form-panel stack" onsubmit={(event) => { event.preventDefault(); run(signIn) }}>
    <label for="admin-password">Master password</label>
    <input id="admin-password" type="password" bind:value={password} autocomplete="current-password" required />
    <div class="button-row"><button type="submit" disabled={busy}>Sign in</button></div>
  </form>
{:else}
  <div class="split">
    <section class="panel">
      <h2>Settings</h2>
      <form class="stack" onsubmit={(event) => { event.preventDefault(); run(saveSettings) }}>
        <label for="home-name">Home name</label>
        <input id="home-name" bind:value={homeName} maxlength="100" pattern=".*\S.*" required oninput={() => { saved = false }} />
        <div class="button-row"><button type="submit" disabled={busy}>Save</button></div>
        {#if saved}<p class="muted" role="status">Saved.</p>{/if}
      </form>
    </section>
    <section class="panel">
      <h2>People</h2>
      {#if loading}
        {#if !error}<p class="muted">Loading people...</p>{/if}
      {:else if users.length === 0}
        <p class="muted">No one has requested access yet.</p>
      {:else}
        <ul class="cabinet-list">
          {#each sortedUsers as user (user.id)}
            <li>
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
  </div>
{/if}
<p><a href="#/">Back to inventory</a></p>
