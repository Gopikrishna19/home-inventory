<script lang="ts">
  import { errorMessage, request, type Item } from './api'
  import ItemRow from './ItemRow.svelte'

  let { cabinetId, doorId, title, items, selectedIds, disabled, onAdd, onUpdate, onDelete, onSelect, onRename, onRemove }: {
    cabinetId: string
    doorId: string | null
    title: string
    items: Item[]
    selectedIds: string[]
    disabled: boolean
    onAdd: (items: Item[]) => void
    onUpdate: (item: Item) => void
    onDelete: (itemId: string) => void
    onSelect: (itemId: string, checked: boolean) => void
    onRename: (doorId: string | null, label: string) => Promise<void>
    onRemove: (doorId: string) => Promise<void>
  } = $props()

  let draft = $state('')
  let pasteDraft = $state('')
  let pending = $state(false)
  let error = $state('')
  let locationDialog: HTMLDialogElement
  let copied = $state(false)
  let copyError = $state('')

  const locationUri = $derived.by(() => {
    const url = new URL('inventory://home.shelf/')
    url.searchParams.set('cabinet', cabinetId)
    if (doorId) url.searchParams.set('door', doorId)
    return url.toString()
  })

  function openLocation() {
    if (!disabled) locationDialog.showModal()
  }

  function openLocationFromCard(event: MouseEvent) {
    if (event.target instanceof Element && event.target.closest('button, a, input, textarea, select, label, dialog')) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    openLocation()
  }

  async function copyLocation() {
    copied = false
    copyError = ''
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Copy is unavailable here. Select the link and copy it manually.')
      await navigator.clipboard.writeText(locationUri)
      copied = true
    } catch (caught) {
      copyError = errorMessage(caught)
    }
  }

  async function addItems(names: string[]) {
    const cleaned = names.map((name) => name.trim()).filter(Boolean)
    if (!cleaned.length) return
    if (cleaned.length > 100 || cleaned.some((name) => name.length > 200)) {
      error = 'Add up to 100 items at a time; each name must be 200 characters or fewer.'
      return
    }
    if (pending) {
      error = 'Wait for the current items to finish saving.'
      return
    }
    pending = true
    error = ''
    try {
      const added = await request<Item[]>('/items/bulk', {
        method: 'POST',
        body: JSON.stringify({ items: cleaned.map((name) => ({ name, cabinetId, doorId, quantity: 1 })) }),
      })
      onAdd(added)
      return true
    } catch (caught) {
      error = errorMessage(caught)
      return false
    } finally {
      pending = false
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    const value = draft
    if (await addItems([value]) && draft === value) draft = ''
  }

  async function paste(event: ClipboardEvent) {
    const text = event.clipboardData?.getData('text') ?? ''
    if (!/[\r\n]/.test(text)) return
    event.preventDefault()
    if (pasteDraft) {
      pasteDraft += `\n${text}`
      error = 'Review the unsaved pasted items below before adding them.'
      return
    }
    pasteDraft = text
    await retryPaste()
  }

  async function retryPaste() {
    if (draft.trim()) {
      error = 'Finish the current item before adding the pasted items.'
      return
    }

    if (pending) {
      error = 'Wait for the current items to finish saving.'
      return
    }
    if (await addItems(pasteDraft.split(/\r?\n/))) pasteDraft = ''
  }

  function navigateList(event: KeyboardEvent) {
    if (event.key !== 'Backspace' || draft || !(event.currentTarget instanceof HTMLInputElement)) return
    const card = event.currentTarget.closest('.list-card')
    const inputs = card?.querySelectorAll<HTMLInputElement>('.item-name')
    const previous = inputs?.item(inputs.length - 1)
    if (previous) {
      event.preventDefault()
      previous.focus()
      previous.setSelectionRange(previous.value.length, previous.value.length)
    }
  }

  async function rename() {
    const value = window.prompt('List name', title)
    if (value === null || value.trim() === title) return
    if (!value.trim()) {
      error = 'Enter a list name.'
      return
    }
    error = ''
    try { await onRename(doorId, value.trim()) } catch (caught) { error = errorMessage(caught) }
  }

  async function remove() {
    if (!doorId || !window.confirm(`Delete "${title}"? Its items will move to the doorless list.`)) return
    error = ''
    try { await onRemove(doorId) } catch (caught) { error = errorMessage(caught) }
  }
</script>

<section class="list-card" role="presentation" onclick={openLocationFromCard}>
  <div class="list-card-heading">
    <h2><button class="list-card-title" type="button" onclick={openLocation} aria-label="Share link for {title}">{title}</button></h2>
    <div class="list-actions">
      <button class="icon-action" type="button" onclick={rename} aria-label="Rename {title}" title="Rename {title}"><span class="material-symbols-outlined" aria-hidden="true">edit</span></button>
      {#if doorId}<button class="icon-action" type="button" onclick={remove} aria-label="Delete {title}" title="Delete {title}"><span class="material-symbols-outlined" aria-hidden="true">delete</span></button>{/if}
    </div>
  </div>
  {#if error}<p class="row-error" role="alert">{error}</p>{/if}
  <ul class="item-list">
    {#each items as item (item.id)}
      <ItemRow {item} selected={selectedIds.includes(item.id)} {onSelect} {onUpdate} {onDelete} />
    {/each}
  </ul>
  <form onsubmit={submit}>
    <label class="sr-only" for="add-{doorId ?? 'default'}">Add item to {title}</label>
    <input id="add-{doorId ?? 'default'}" class="new-item" bind:value={draft} onpaste={paste} onkeydown={navigateList} enterkeyhint="next" placeholder="+ List item" maxlength="200" />
  </form>
  {#if pasteDraft}
    <label for="paste-{doorId ?? 'default'}">Unsaved pasted items</label>
    <textarea id="paste-{doorId ?? 'default'}" bind:value={pasteDraft} disabled={pending} rows="3"></textarea>
    <button class="secondary small" type="button" disabled={pending} onclick={retryPaste}>Add pasted items</button>
  {/if}
  <dialog bind:this={locationDialog} aria-labelledby="location-title-{doorId ?? 'default'}" onclose={() => { copied = false; copyError = '' }}>
    <div class="location-dialog">
      <div class="list-card-heading">
        <h2 id="location-title-{doorId ?? 'default'}">{title}</h2>
        <button class="icon-action" type="button" onclick={() => locationDialog.close()} aria-label="Close" title="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
      </div>
      <label for="location-link-{doorId ?? 'default'}">{doorId ? 'Door link' : 'Cabinet link'}</label>
      <input id="location-link-{doorId ?? 'default'}" readonly value={locationUri} onclick={(event) => event.currentTarget.select()} />
      {#if copyError}<p class="row-error" role="alert">{copyError}</p>{/if}
      {#if copied}<p class="muted" role="status">Link copied.</p>{/if}
      <button type="button" onclick={copyLocation}><span class="material-symbols-outlined" aria-hidden="true">content_copy</span> Copy link</button>
    </div>
  </dialog>
</section>
