<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import QrScanner from 'qr-scanner'
  import { errorMessage } from './api'
  import { parseCode, resolveCode, type Location } from './location'
  import { readTags } from './nfc'

  let { onScan, labelled = false, disabled = false }: {
    onScan: (location: Location, signal: AbortSignal) => Promise<void>
    labelled?: boolean
    disabled?: boolean
  } = $props()

  let dialog: HTMLDialogElement
  let video: HTMLVideoElement
  let mode = $state<'qr' | 'nfc'>('qr')
  let error = $state('')
  let scanned = $state<string | null>(null)
  let session: AbortController | null = null

  function stop() {
    session?.abort()
    session = null
  }

  async function start(nextMode: 'qr' | 'nfc') {
    stop()
    const current = new AbortController()
    session = current
    const { signal } = current
    let handling = false
    let lastCode = ''
    mode = nextMode
    error = ''
    scanned = null
    dialog.showModal()

    async function handle(text: string) {
      if (handling || signal.aborted) return
      scanned = text
      const code = parseCode(text)
      if (!code) {
        error = 'That is not a Home Inventory location.'
        return
      }
      handling = true
      error = ''
      try {
        const location = await resolveCode(code)
        if (signal.aborted) return
        await onScan(location, signal)
        if (!signal.aborted) dialog.close()
      } catch (caught) {
        if (!signal.aborted) error = errorMessage(caught)
      } finally {
        handling = false
      }
    }

    try {
      if (nextMode === 'nfc') {
        await readTags(handle, (message) => { error = message }, signal)
        return
      }
      await tick()
      const camera = new QrScanner(video, ({ data }) => {
        // The camera reports the same code on every frame.
        if (data === lastCode) return
        lastCode = data
        handle(data)
      }, { returnDetailedScanResult: true, highlightScanRegion: true, preferredCamera: 'environment' })
      signal.addEventListener('abort', () => camera.destroy())
      await camera.start()
      if (signal.aborted) camera.destroy()
    } catch (caught) {
      if (!signal.aborted) error = typeof caught === 'string' ? caught : errorMessage(caught)
    }
  }

  onDestroy(stop)
</script>

<span class="scan-buttons">
  <button class={labelled ? 'secondary' : 'icon-action'} type="button" {disabled} onclick={() => start('qr')} aria-label="Scan QR code" title="Scan QR code">
    <span class="material-symbols-outlined" aria-hidden="true">qr_code_scanner</span>{#if labelled} Scan QR{/if}
  </button>
  <button class={labelled ? 'secondary' : 'icon-action'} type="button" {disabled} onclick={() => start('nfc')} aria-label="Scan NFC tag" title="Scan NFC tag">
    <span class="material-symbols-outlined" aria-hidden="true">nfc</span>{#if labelled} Scan NFC{/if}
  </button>
</span>

<dialog bind:this={dialog} aria-label={mode === 'qr' ? 'Scan QR code' : 'Scan NFC tag'} onclose={stop}>
  <div class="location-dialog">
    <div class="list-card-heading">
      <h2>{mode === 'qr' ? 'Scan QR code' : 'Scan NFC tag'}</h2>
      <button class="icon-action" type="button" onclick={() => dialog.close()} aria-label="Close" title="Close"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
    </div>
    <div class="scan-video" hidden={mode !== 'qr'}>
      <!-- svelte-ignore a11y_media_has_caption -->
      <video bind:this={video}></video>
    </div>
    {#if mode === 'nfc' && !error}<p class="muted" role="status">Hold your phone near the tag.</p>{/if}
    {#if error}
      <p class="row-error" role="alert">{error}</p>
      {#if scanned !== null}<p class="muted">Scanned: {scanned || '(nothing readable)'}</p>{/if}
    {/if}
  </div>
</dialog>
