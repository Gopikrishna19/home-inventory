<script lang="ts">
  import { onDestroy } from 'svelte'
  import QRCode from 'qrcode'
  import { errorMessage } from './api'
  import { createLink } from './location'
  import { writeTag } from './nfc'

  let { cabinetId, cabinetName, doorId, title }: {
    cabinetId: string
    cabinetName: string
    doorId: string | null
    title: string
  } = $props()

  let dialog: HTMLDialogElement
  let qrImage = $state('')
  let status = $state('')
  let error = $state('')
  let writing = $state(false)
  let session: AbortController | null = null
  let printLabel: HTMLElement | null = null

  let locationUri = $state('')

  export async function open() {
    dialog.showModal()
    if (locationUri) return
    try {
      locationUri = await createLink({ cabinetId, doorId })
    } catch (caught) {
      error = errorMessage(caught)
    }
  }

  function reset() {
    session?.abort()
    session = null
    printLabel?.remove()
    printLabel = null
    qrImage = ''
    status = ''
    error = ''
    writing = false
  }

  async function writeNfc() {
    session?.abort()
    const current = new AbortController()
    session = current
    writing = true
    error = ''
    status = 'Hold your phone near the tag. This replaces what is on it.'
    try {
      await writeTag(locationUri, current.signal)
      if (!current.signal.aborted) status = 'Tag written.'
    } catch (caught) {
      if (!current.signal.aborted) {
        status = ''
        error = errorMessage(caught)
      }
    } finally {
      if (session === current) writing = false
    }
  }

  async function showQr() {
    error = ''
    try {
      qrImage = await QRCode.toDataURL(locationUri, { width: 512, margin: 2 })
    } catch (caught) {
      error = errorMessage(caught)
    }
  }

  function print() {
    printLabel?.remove()
    printLabel = document.createElement('figure')
    printLabel.className = 'print-label'
    const image = document.createElement('img')
    image.src = qrImage
    image.alt = ''
    const caption = document.createElement('figcaption')
    const doorName = document.createElement('strong')
    doorName.textContent = title
    caption.append(doorName, cabinetName)
    printLabel.append(image, caption)
    document.body.append(printLabel)
    image.decode().then(() => window.print(), (caught) => { error = errorMessage(caught) })
  }

  async function copyLink() {
    error = ''
    status = ''
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Copy is unavailable here. Select the link and copy it manually.')
      await navigator.clipboard.writeText(locationUri)
      status = 'Link copied.'
    } catch (caught) {
      error = errorMessage(caught)
    }
  }

  onDestroy(reset)
</script>

<dialog bind:this={dialog} aria-labelledby="location-title-{doorId ?? 'default'}" onclose={reset}>
  <div class="location-dialog">
    <div class="list-card-heading">
      <h2 id="location-title-{doorId ?? 'default'}">{title}</h2>
      <button class="icon-action" type="button" onclick={() => dialog.close()} aria-label="Close" title="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
    </div>
    <label for="location-link-{doorId ?? 'default'}">{doorId ? 'Door link' : 'Cabinet link'}</label>
    <input id="location-link-{doorId ?? 'default'}" readonly value={locationUri} onclick={(event) => event.currentTarget.select()} />
    <div class="location-actions">
      <button type="button" onclick={writeNfc} disabled={writing || !locationUri}><span class="material-symbols-outlined" aria-hidden="true">nfc</span> Write NFC</button>
      <button type="button" onclick={showQr} disabled={!locationUri}><span class="material-symbols-outlined" aria-hidden="true">qr_code_2</span> QR code</button>
      <button class="secondary" type="button" onclick={copyLink} disabled={!locationUri}><span class="material-symbols-outlined" aria-hidden="true">content_copy</span> Copy link</button>
    </div>
    {#if error}<p class="row-error" role="alert">{error}</p>{/if}
    {#if status}<p class="muted" role="status">{status}</p>{/if}
    {#if qrImage}
      <img class="qr-image" src={qrImage} alt="QR code for {cabinetName}, {title}" />
      <button type="button" onclick={print}><span class="material-symbols-outlined" aria-hidden="true">print</span> Print label</button>
    {/if}
  </div>
</dialog>
