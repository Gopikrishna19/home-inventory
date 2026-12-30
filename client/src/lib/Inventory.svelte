<script lang="ts">
  import { onMount } from 'svelte'
  import { errorMessage, request, type Item } from './api'

  let { initialQuery = '' }: { initialQuery?: string } = $props()
  let query = $state('')
  let items = $state<Item[]>([])
  let loading = $state(true)
  let error = $state('')

  async function loadItems() {
    loading = true
    error = ''
    try {
      items = await request<Item[]>(`/items?q=${encodeURIComponent(query.trim())}`)
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      loading = false
    }
  }

  function search(event: SubmitEvent) {
    event.preventDefault()
    void loadItems()
  }

  onMount(() => {
    query = initialQuery
    void loadItems()
  })
</script>

<div class="page-title">
  <div><p class="eyebrow">Everything in its place</p><h1>Inventory</h1></div>
  <a class="button" href="#/items/new">Add item</a>
</div>
<form class="search-form" onsubmit={search}>
  <label class="sr-only" for="inventory-search">Search items and notes</label>
  <input id="inventory-search" type="search" bind:value={query} placeholder="Search items and notes" />
  <button type="submit">Search</button>
</form>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if loading}
  <p class="muted">Loading inventory...</p>
{:else if !error && items.length === 0}
  <div class="empty"><h2>No items found</h2><p>Add an item or try a different search.</p></div>
{:else if !error}
  <div class="table-wrap">
    <table>
      <thead><tr><th>Item</th><th>Cabinet</th><th>Quantity</th><th>Notes</th></tr></thead>
      <tbody>
        {#each items as item (item.id)}
          <tr>
            <td><a href="#/items/{item.id}">{item.name}</a></td>
            <td>{item.cabinet.name}</td>
            <td>{item.quantity}</td>
            <td>{item.notes || '—'}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
