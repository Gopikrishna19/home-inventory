<script lang="ts">
  import { onMount } from 'svelte'
  import { errorMessage, request, type Cabinet, type CabinetDetail, type Item } from './api'

  let { itemId }: { itemId?: string } = $props()
  let cabinets = $state<Cabinet[]>([])
  let name = $state('')
  let notes = $state('')
  let quantity = $state<number | undefined>(1)
  let cabinetId = $state('')
  let originalCabinetId = $state('')
  let originalItemName = $state('')
  let originalCabinet = $derived(cabinets.find((cabinet) => cabinet.id === originalCabinetId))
  let doors = $state<CabinetDetail['doors']>([])
  let doorId = $state('')
  let loading = $state(true)
  let loadFailed = $state(false)
  let saving = $state(false)
  let error = $state('')

  onMount(async () => {
    try {
      cabinets = await request<Cabinet[]>('/cabinets')
      if (itemId) {
        const item = await request<Item>(`/items/${encodeURIComponent(itemId)}`)
        name = item.name
        notes = item.notes ?? ''
        quantity = item.quantity
        cabinetId = item.cabinetId
        originalCabinetId = item.cabinetId
        originalItemName = item.name
        doorId = item.doorId ?? ''
      } else {
        cabinetId = cabinets[0]?.id ?? ''
      }
      if (cabinetId) doors = (await request<CabinetDetail>(`/cabinets/${encodeURIComponent(cabinetId)}`)).doors
    } catch (caught) {
      error = errorMessage(caught)
      loadFailed = true
    } finally {
      loading = false
    }
  })

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!name.trim() || !cabinetId || quantity === undefined || !Number.isInteger(quantity) || quantity < 0) {
      error = 'Enter a name, cabinet, and a non-negative quantity.'
      return
    }
    saving = true
    error = ''
    try {
      await request(itemId ? `/items/${encodeURIComponent(itemId)}` : '/items', {
        method: itemId ? 'PUT' : 'POST',
        body: JSON.stringify({ name, notes: notes || null, quantity, cabinetId, doorId: doorId || null }),
      })
      window.location.hash = `/cabinets/${cabinetId}`
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      saving = false
    }

  }

  async function changeCabinet(event: Event) {
    const selectedCabinetId = (event.currentTarget as HTMLSelectElement).value
    cabinetId = selectedCabinetId
    doorId = ''
    try {
      const selectedDoors = (await request<CabinetDetail>(`/cabinets/${encodeURIComponent(selectedCabinetId)}`)).doors
      if (cabinetId === selectedCabinetId) doors = selectedDoors
    } catch (caught) {
      if (cabinetId === selectedCabinetId) {
        doors = []
        error = errorMessage(caught)
      }
    }
  }

  async function remove() {
    if (!itemId || !window.confirm(`Delete "${name}"? This cannot be undone.`)) return
    saving = true
    error = ''
    try {
      await request(`/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' })
      window.location.hash = `/cabinets/${cabinetId}`
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      saving = false
    }
  }
</script>

<nav class="breadcrumbs" aria-label="Breadcrumb">
  <ol>
    <li><a href="#/">Home</a></li>
    {#if originalCabinet}
      <li><a href="#/cabinets/{originalCabinet.id}">{originalCabinet.name}</a></li>
    {/if}
    <li aria-current="page">{itemId ? (originalItemName || 'Item') : 'Add item'}</li>
  </ol>
</nav>
<div class="page-title">
  <h1>{itemId ? 'Edit item' : 'Add an item'}</h1>
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if loading}
  <p class="muted">Loading...</p>
{:else if loadFailed}
  <p>Unable to load this page. Please try again.</p>
{:else if cabinets.length === 0}
  <div class="empty"><h2>Add a cabinet first</h2><p>Items need a place to live.</p><a class="button" href="#/cabinets">Manage cabinets</a></div>
{:else}
  <section class="panel form-panel">
    <form class="stack" onsubmit={save}>
      <label for="item-name">Name</label>
      <input id="item-name" bind:value={name} maxlength="200" required />
      <label for="item-cabinet">Cabinet</label>
      <select id="item-cabinet" bind:value={cabinetId} onchange={changeCabinet} required>
        {#each cabinets as cabinet (cabinet.id)}<option value={cabinet.id}>{cabinet.name}</option>{/each}
      </select>
      <label for="item-door">Door</label>
      <select id="item-door" bind:value={doorId}>
        <option value="">No door</option>
        {#each doors as door (door.id)}<option value={door.id}>{door.label}</option>{/each}
      </select>
      <label for="item-quantity">Quantity</label>
      <input id="item-quantity" type="number" bind:value={quantity} min="0" max="1000000" step="1" required />
      <label for="item-notes">Placement notes <span class="muted">(optional)</span></label>
      <textarea id="item-notes" bind:value={notes} maxlength="2000" rows="3" placeholder="For example: top shelf, behind the blender"></textarea>
      <div class="button-row">
        <button type="submit" disabled={saving}>{saving ? 'Saving...' : itemId ? 'Save changes' : 'Add item'}</button>
        {#if itemId}<button class="danger" type="button" disabled={saving} onclick={remove}>Delete item</button>{/if}
      </div>
    </form>
  </section>
{/if}
