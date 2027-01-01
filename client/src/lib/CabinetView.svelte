<script lang="ts">
  import { onMount, tick } from 'svelte'
  import ListCard from './ListCard.svelte'
  import Scanner from './Scanner.svelte'
  import { findLocation, focusList, type Location } from './location'
  import { errorMessage, request, type Cabinet, type CabinetDetail, type Door, type Item } from './api'

  let { cabinetId, focusDoorId }: { cabinetId: string; focusDoorId?: string | null } = $props()
  let notice = $state('')
  let cabinet = $state<CabinetDetail | null>(null)
  let selectedIds = $state<string[]>([])
  let doorName = $state('')
  let addingDoor = $state(false)
  let saving = $state(false)
  let loading = $state(true)
  let error = $state('')
  let moveOpen = $state(false)
  let loadingDestination = $state(false)
  let moving = $state(false)
  let destinations = $state<Cabinet[]>([])
  let destinationCabinetId = $state('')
  let destinationDoorId = $state('')
  let destination = $state<CabinetDetail | null>(null)
  let destinationRequest = 0

  onMount(async () => {
    try {
      cabinet = await request<CabinetDetail>(`/cabinets/${encodeURIComponent(cabinetId)}`)
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      loading = false
    }
    if (cabinet && focusDoorId !== undefined) {
      await tick()
      focusList(focusDoorId)
    }
  })

  function addItems(items: Item[]) {
    if (cabinet) cabinet.items = [...cabinet.items, ...items]
  }

  function updateItem(item: Item) {
    if (cabinet) cabinet.items = cabinet.items.map((current) => current.id === item.id ? { ...current, name: item.name } : current)
  }

  function deleteItem(itemId: string) {
    if (cabinet) cabinet.items = cabinet.items.filter((item) => item.id !== itemId)
    selectedIds = selectedIds.filter((selectedId) => selectedId !== itemId)
  }

  function selectItem(itemId: string, checked: boolean) {
    selectedIds = checked ? [...selectedIds, itemId] : selectedIds.filter((selectedId) => selectedId !== itemId)
  }

  async function openMove() {
    if (!cabinet) return
    const requestId = ++destinationRequest
    moveOpen = true
    notice = ''
    loadingDestination = true
    destinationCabinetId = cabinetId
    destinationDoorId = ''
    destination = cabinet
    destinations = []
    error = ''
    try {
      const cabinets = await request<Cabinet[]>('/cabinets')
      if (requestId === destinationRequest) destinations = cabinets
    } catch (caught) {
      if (requestId === destinationRequest) error = errorMessage(caught)
    } finally {
      if (requestId === destinationRequest) loadingDestination = false
    }
  }

  function closeMove() {
    destinationRequest++
    moveOpen = false
    destination = null
    error = ''
  }

  async function changeDestination() {
    const requestId = ++destinationRequest
    destinationDoorId = ''
    destination = null
    loadingDestination = true
    error = ''
    try {
      const detail = await request<CabinetDetail>(`/cabinets/${encodeURIComponent(destinationCabinetId)}`)
      if (requestId === destinationRequest) destination = detail
    } catch (caught) {
      if (requestId === destinationRequest) error = errorMessage(caught)
    } finally {
      if (requestId === destinationRequest) loadingDestination = false
    }
  }

  async function moveItems(event: SubmitEvent) {
    event.preventDefault()
    if (!destination || loadingDestination) return
    try {
      await moveTo(destinationCabinetId, destinationDoorId || null)
    } catch (caught) {
      error = errorMessage(caught)
    }
  }

  async function moveToScanned(location: Location, signal: AbortSignal) {
    const target = await findLocation(location)
    if (signal.aborted || !moveOpen || moving) return
    destinationRequest++
    loadingDestination = false
    destination = target
    destinationCabinetId = location.cabinetId
    destinationDoorId = location.doorId ?? ''
    const count = selectedIds.length
    const listName = target.doors.find((door) => door.id === location.doorId)?.label ?? target.defaultListName
    await moveTo(location.cabinetId, location.doorId)
    notice = `Moved ${count} ${count === 1 ? 'item' : 'items'} to ${target.name} · ${listName}.`
  }

  async function moveTo(targetCabinetId: string, targetDoorId: string | null) {
    if (!cabinet || moving) return
    moving = true
    error = ''
    try {
      const result = await request<{ items: Item[] }>('/items/move', {
        method: 'POST',
        body: JSON.stringify({
          itemIds: selectedIds,
          sourceCabinetId: cabinetId,
          destinationCabinetId: targetCabinetId,
          destinationDoorId: targetDoorId,
        }),
      })
      const movedItems = new Map(result.items.map((item) => [item.id, item]))
      cabinet.items = targetCabinetId === cabinetId
        ? cabinet.items.map((item) => movedItems.get(item.id) ?? item)
        : cabinet.items.filter((item) => !movedItems.has(item.id))
      selectedIds = []
      closeMove()
    } finally {
      moving = false
    }
  }

  async function addDoor(event: SubmitEvent) {
    event.preventDefault()
    if (!cabinet || !doorName.trim()) {
      error = 'Enter a door name.'
      return
    }
    saving = true
    error = ''
    try {
      const door = await request<Door>(`/cabinets/${encodeURIComponent(cabinetId)}/doors`, {
        method: 'POST', body: JSON.stringify({ label: doorName }),
      })
      cabinet.doors = [...cabinet.doors, door]
      doorName = ''
      addingDoor = false
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      saving = false
    }
  }

  async function renameList(doorId: string | null, label: string) {
    if (!cabinet) return
    if (doorId) {
      const door = await request<Door>(`/cabinets/${encodeURIComponent(cabinetId)}/doors/${encodeURIComponent(doorId)}`, {
        method: 'PUT', body: JSON.stringify({ label }),
      })
      cabinet.doors = cabinet.doors.map((current) => current.id === doorId ? door : current)
    } else {
      const updated = await request<Cabinet>(`/cabinets/${encodeURIComponent(cabinetId)}/default-list`, {
        method: 'PATCH', body: JSON.stringify({ label }),
      })
      cabinet.defaultListName = updated.defaultListName
    }
  }

  async function removeDoor(doorId: string) {
    if (!cabinet) return
    await request(`/cabinets/${encodeURIComponent(cabinetId)}/doors/${encodeURIComponent(doorId)}`, { method: 'DELETE' })
    cabinet.doors = cabinet.doors.filter((door) => door.id !== doorId)
    cabinet.items = cabinet.items.map((item) => item.doorId === doorId ? { ...item, doorId: null, door: null } : item)
  }

  async function renameCabinet() {
    if (!cabinet) return
    const name = window.prompt('Cabinet name', cabinet.name)
    if (name === null || name.trim() === cabinet.name) return
    if (!name.trim()) {
      error = 'Enter a cabinet name.'
      return
    }
    error = ''
    try {
      const updated = await request<Cabinet>(`/cabinets/${encodeURIComponent(cabinetId)}`, {
        method: 'PUT', body: JSON.stringify({ name, notes: cabinet.notes }),
      })
      cabinet.name = updated.name
    } catch (caught) {
      error = errorMessage(caught)
    }
  }

  async function removeCabinet() {
    if (!cabinet || !window.confirm(`Delete "${cabinet.name}"? Cabinets containing items cannot be deleted.`)) return
    error = ''
    try {
      await request(`/cabinets/${encodeURIComponent(cabinetId)}`, { method: 'DELETE' })
      window.location.hash = '/'
    } catch (caught) {
      error = errorMessage(caught)
    }
  }
</script>

<nav class="breadcrumbs" aria-label="Breadcrumb">
  <ol>
    <li><a href="#/">Home</a></li>
    {#if cabinet}<li aria-current="page">{cabinet.name}</li>{/if}
  </ol>
</nav>
{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if loading}
  <p class="muted">Loading cabinet...</p>
{:else if cabinet}
  <div class="page-title">
    <h1>{cabinet.name}</h1>
    <div class="button-row">
      <button class="icon-action" type="button" onclick={renameCabinet} aria-label="Rename cabinet" title="Rename cabinet"><span class="material-symbols-outlined" aria-hidden="true">edit</span></button>
      <button class="icon-action" type="button" onclick={removeCabinet} aria-label="Delete cabinet" title="Delete cabinet"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
      <button type="button" onclick={() => { addingDoor = !addingDoor }}><span class="material-symbols-outlined" aria-hidden="true">add</span> Add door</button>
    </div>
  </div>
  {#if addingDoor}
    <form class="inline-form add-cabinet" onsubmit={addDoor}>
      <label class="sr-only" for="new-door">Door name</label>
      <input id="new-door" {@attach (input: HTMLInputElement) => input.focus()} bind:value={doorName} placeholder="Door name" maxlength="200" required />
      <button type="submit" disabled={saving}>{saving ? 'Adding...' : 'Add'}</button>
      <button class="secondary" type="button" onclick={() => { addingDoor = false }}>Cancel</button>
    </form>
  {/if}
  {#if notice}<p class="muted" role="status">{notice}</p>{/if}
  {#if selectedIds.length}
    <div class="selection-bar" role="status">
      {selectedIds.length} selected
      <button type="button" onclick={openMove} disabled={moveOpen}><span class="material-symbols-outlined" aria-hidden="true">drive_file_move</span> Move</button>
      <button class="icon-action" type="button" onclick={() => { selectedIds = [] }} disabled={moveOpen} aria-label="Clear selection" title="Clear selection"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
    </div>
  {/if}
  {#if moveOpen}
    <form class="panel move-form stack" onsubmit={moveItems}>
      <h2>Move {selectedIds.length} {selectedIds.length === 1 ? 'item' : 'items'}</h2>
      <p class="muted">Scan the destination to move right away, or pick it below.</p>
      <Scanner labelled disabled={moving} onScan={moveToScanned} />
      <label for="destination-cabinet">Cabinet</label>
      <select id="destination-cabinet" bind:value={destinationCabinetId} onchange={changeDestination} disabled={moving || loadingDestination}>
        {#each destinations as option (option.id)}
          <option value={option.id}>{option.name}</option>
        {/each}
      </select>
      <label for="destination-door">List</label>
      <select id="destination-door" bind:value={destinationDoorId} disabled={moving || loadingDestination || !destination}>
        {#if destination}
          <option value="">{destination.defaultListName}</option>
          {#each destination.doors as door (door.id)}
            <option value={door.id}>{door.label}</option>
          {/each}
        {/if}
      </select>
      <div class="button-row">
        <button type="submit" disabled={moving || loadingDestination || !destination || destinations.length === 0}>{moving ? 'Moving...' : 'Move items'}</button>
        <button type="button" class="secondary" disabled={moving} onclick={closeMove}>Cancel</button>
      </div>
    </form>
  {/if}
  <fieldset class="card-grid list-grid" disabled={moveOpen} aria-label="Cabinet lists">
    <ListCard {cabinetId} cabinetName={cabinet.name} doorId={null} title={cabinet.defaultListName}
      items={cabinet.items.filter((item) => item.doorId === null)} {selectedIds} disabled={moveOpen}
      onAdd={addItems} onUpdate={updateItem} onDelete={deleteItem} onSelect={selectItem} onRename={renameList} onRemove={removeDoor} />
    {#each cabinet.doors as door (door.id)}
      <ListCard {cabinetId} cabinetName={cabinet.name} doorId={door.id} title={door.label}
        items={cabinet.items.filter((item) => item.doorId === door.id)} {selectedIds} disabled={moveOpen}
        onAdd={addItems} onUpdate={updateItem} onDelete={deleteItem} onSelect={selectItem} onRename={renameList} onRemove={removeDoor} />
    {/each}
  </fieldset>
{/if}
