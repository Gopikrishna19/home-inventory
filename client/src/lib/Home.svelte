<script lang="ts">
  import { onMount } from 'svelte'
  import { errorMessage, request, type Cabinet, type Item } from './api'

  let cabinets = $state<Cabinet[]>([])
  let items = $state<Item[]>([])
  let query = $state('')
  let newName = $state('')
  let adding = $state(false)
  let saving = $state(false)
  let loading = $state(true)
  let searching = $state(false)
  let error = $state('')
  let searchError = $state('')
  let searchVersion = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined

  onMount(() => {
    void loadCabinets()
    return () => { clearTimeout(searchTimer); searchVersion += 1 }
  })

  async function loadCabinets() {
    try {
      cabinets = await request<Cabinet[]>('/cabinets')
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      loading = false
    }
  }

  function search() {
    clearTimeout(searchTimer)
    const version = ++searchVersion
    const searchText = query.trim()
    searchError = ''
    if (!searchText) {
      items = []
      searching = false
      return
    }
    searching = true
    searchTimer = setTimeout(async () => {
      try {
        const results = await request<Item[]>(`/items?q=${encodeURIComponent(searchText)}`)
        if (version === searchVersion) items = results
      } catch (caught) {
        if (version === searchVersion) searchError = errorMessage(caught)
      } finally {
        if (version === searchVersion) searching = false
      }
    }, 200)
  }

  async function addCabinet(event: SubmitEvent) {
    event.preventDefault()
    if (!newName.trim()) {
      error = 'Enter a cabinet name.'
      return
    }
    saving = true
    error = ''
    try {
      const cabinet = await request<Cabinet>('/cabinets', {
        method: 'POST', body: JSON.stringify({ name: newName }),
      })
      window.location.hash = `/cabinets/${cabinet.id}`
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      saving = false
    }
  }
</script>

<div class="home-heading">
  <h1>Inventory</h1>
  <button type="button" onclick={() => { adding = !adding }}><span class="material-symbols-outlined" aria-hidden="true">add</span> Add cabinet</button>
</div>
<label class="sr-only" for="global-search">Search all items and notes</label>
<input id="global-search" class="global-search" type="search" bind:value={query} oninput={search} placeholder="Search items and notes" />

{#if adding}
  <form class="inline-form add-cabinet" onsubmit={addCabinet}>
    <label class="sr-only" for="new-cabinet">Cabinet name</label>
    <input id="new-cabinet" {@attach (input: HTMLInputElement) => input.focus()} bind:value={newName} placeholder="Cabinet name" maxlength="200" required />
    <button type="submit" disabled={saving}>{saving ? 'Adding...' : 'Add'}</button>
    <button class="secondary" type="button" onclick={() => { adding = false }}>Cancel</button>
  </form>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}

{#if query.trim()}
  <h2>Search results</h2>
  {#if searchError}<p class="error" role="alert">{searchError}</p>
  {:else if searching}<p class="muted">Searching...</p>
  {:else if items.length === 0}<p class="muted">No matching items.</p>
  {:else}
    <div class="table-wrap">
      <table>
        <thead><tr><th>Item</th><th>Cabinet</th><th>Door / area</th><th>Quantity</th></tr></thead>
        <tbody>
          {#each items as item (item.id)}
            <tr>
              <td><a href="#/cabinets/{item.cabinetId}">{item.name}</a></td>
              <td>{item.cabinet.name}</td>
              <td>{item.door?.label ?? item.cabinet.defaultListName}</td>
              <td>{item.quantity === 0 ? 'Out of stock' : item.quantity}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
{:else}
  <h2>Cabinets</h2>
  {#if loading}<p class="muted">Loading cabinets...</p>
  {:else if cabinets.length === 0 && !error}<p class="muted">Add a cabinet to get started.</p>
  {:else}
    <div class="card-grid">
      {#each cabinets as cabinet (cabinet.id)}
        <a class="cabinet-card" href="#/cabinets/{cabinet.id}">
          <strong>{cabinet.name}</strong>
          <span>{#if cabinet._count?.doors}{cabinet._count.doors} {cabinet._count.doors === 1 ? 'door' : 'doors'} · {/if}{cabinet._count?.items ?? 0} {cabinet._count?.items === 1 ? 'item' : 'items'}</span>
        </a>
      {/each}
    </div>
  {/if}
{/if}
