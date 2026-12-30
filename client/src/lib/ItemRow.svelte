<script lang="ts">
  import { untrack } from 'svelte'
  import { errorMessage, request, type Item } from './api'

  let { item, selected, onSelect, onUpdate, onDelete }: {
    item: Item
    selected: boolean
    onSelect: (itemId: string, checked: boolean) => void
    onUpdate: (item: Item) => void
    onDelete: (itemId: string) => void
  } = $props()
  let draft = $state(untrack(() => item.name))
  let saving = $state(false)
  let saveAgain = false
  let error = $state('')

  async function saveName() {
    const name = draft.trim()
    if (saving) {
      saveAgain = true
      return
    }
    if (name === item.name) return
    if (!name) {
      error = 'The item name cannot be empty.'
      return
    }
    saving = true
    error = ''
    try {
      const updated = await request<Item>(`/items/${encodeURIComponent(item.id)}/name`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      })
      onUpdate(updated)
      if (draft.trim() === name) draft = updated.name
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      saving = false
      if (saveAgain) {
        saveAgain = false
        void saveName()
      }
    }
  }

  async function remove() {
    if (!window.confirm(`Delete "${item.name}"?`)) return
    saving = true
    error = ''
    try {
      await request(`/items/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
      onDelete(item.id)
    } catch (caught) {
      error = errorMessage(caught)
    } finally {
      saving = false
    }
  }

  function keydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      event.currentTarget instanceof HTMLInputElement && event.currentTarget.blur()
    }
  }
</script>

<li class="list-row-wrap">
  <div class="list-row">
    <label class="check-target">
      <input class="check" type="checkbox" checked={selected} aria-label="Select {item.name}" onchange={(event) => onSelect(item.id, event.currentTarget.checked)} />
    </label>
    <input class={['item-name', { 'out-of-stock': item.quantity === 0 }]} aria-label="Name of {item.name}{item.quantity === 0 ? ', out of stock' : ''}" bind:value={draft} onblur={saveName} onkeydown={keydown} maxlength="200" />
    {#if item.quantity === 0}
      <span class="stock-label">Out of stock</span>
    {:else if item.quantity > 1}
      <span class="stock-label" aria-label="Quantity {item.quantity}">×{item.quantity}</span>
    {/if}
    <a class="icon-action" href="#/items/{item.id}" aria-label="Edit details for {item.name}" title="Item details"><span class="material-symbols-outlined" aria-hidden="true">edit_note</span></a>
    <button class="icon-action" type="button" disabled={saving} onclick={remove} aria-label="Delete {item.name}" title="Delete item"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>
  </div>
  {#if item.notes}<p class="item-note">{item.notes}</p>{/if}
  {#if error}<p class="row-error" role="alert">{error}</p>{/if}
</li>
