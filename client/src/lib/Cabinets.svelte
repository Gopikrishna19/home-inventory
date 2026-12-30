<script lang="ts">
  import { onMount } from 'svelte'
  import { errorMessage, request, type Cabinet } from './api'

  let cabinets = $state<Cabinet[]>([])
  let editingId = $state<string | null>(null)
  let name = $state('')
  let notes = $state('')
  let loading = $state(true)
  let saving = $state(false)
  let error = $state('')

  async function loadCabinets() {
    try {
      cabinets = await request<Cabinet[]>('/cabinets')
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      loading = false
    }
  }

  function reset() {
    editingId = null
    name = ''
    notes = ''
    error = ''
  }

  function edit(cabinet: Cabinet) {
    editingId = cabinet.id
    name = cabinet.name
    notes = cabinet.notes ?? ''
    error = ''
  }

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!name.trim()) {
      error = 'Enter a cabinet name.'
      return
    }
    saving = true
    error = ''
    try {
      await request(editingId ? `/cabinets/${editingId}` : '/cabinets', {
        method: editingId ? 'PUT' : 'POST',
        body: JSON.stringify({ name, notes: notes || null }),
      })
      reset()
      await loadCabinets()
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      saving = false
    }
  }

  async function remove(cabinet: Cabinet) {
    if (!window.confirm(`Delete "${cabinet.name}"? Cabinets containing items cannot be deleted.`)) return
    error = ''
    try {
      await request(`/cabinets/${cabinet.id}`, { method: 'DELETE' })
      if (editingId === cabinet.id) reset()
      await loadCabinets()
    } catch (caught) {
      error = errorMessage(caught)
    }
  }

  onMount(loadCabinets)
</script>

<div class="page-title">
  <div><p class="eyebrow">Storage locations</p><h1>Cabinets</h1></div>
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}
<div class="split">
  <section class="panel">
    <h2>{editingId ? 'Edit cabinet' : 'Add a cabinet'}</h2>
    <form class="stack" onsubmit={save}>
      <label for="cabinet-name">Name</label>
      <input id="cabinet-name" bind:value={name} maxlength="200" required />
      <label for="cabinet-notes">Notes <span class="muted">(optional)</span></label>
      <textarea id="cabinet-notes" bind:value={notes} maxlength="2000" rows="3"></textarea>
      <div class="button-row">
        <button type="submit" disabled={saving}>{saving ? 'Saving...' : editingId ? 'Save changes' : 'Add cabinet'}</button>
        {#if editingId}<button class="secondary" type="button" onclick={reset}>Cancel</button>{/if}
      </div>
    </form>
  </section>
  <section class="panel">
    <h2>Your cabinets</h2>
    {#if loading}
      <p class="muted">Loading cabinets...</p>
    {:else if cabinets.length === 0 && !error}
      <p class="muted">No cabinets yet. Add one to get started.</p>
    {:else}
      <ul class="cabinet-list">
        {#each cabinets as cabinet (cabinet.id)}
          <li>
            <div><strong>{cabinet.name}</strong><p class="muted">{cabinet._count?.items ?? 0} items{cabinet.notes ? ` · ${cabinet.notes}` : ''}</p></div>
            <div class="button-row">
              <button class="icon-action" type="button" onclick={() => edit(cabinet)} aria-label="Edit {cabinet.name}" title="Edit {cabinet.name}"><span class="material-symbols-outlined" aria-hidden="true">edit</span></button>
              <button class="icon-action" type="button" onclick={() => remove(cabinet)} aria-label="Delete {cabinet.name}" title="Delete {cabinet.name}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>
