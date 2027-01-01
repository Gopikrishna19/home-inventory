<script lang="ts">
  import { onMount } from 'svelte'
  import Home from './lib/Home.svelte'
  import Inventory from './lib/Inventory.svelte'
  import Cabinets from './lib/Cabinets.svelte'
  import CabinetView from './lib/CabinetView.svelte'
  import ItemEditor from './lib/ItemEditor.svelte'
  import Scanner from './lib/Scanner.svelte'
  import Admin from './lib/Admin.svelte'
  import SignIn from './lib/SignIn.svelte'
  import Recovery from './lib/Recovery.svelte'
  import { errorMessage, request, signedOutEvent, type AppSession } from './lib/api'
  import { findLocation, focusList, type Location } from './lib/location'
  import { saveAppearance, storedAppearance } from './lib/appearance'

  let appearance = $state(storedAppearance())

  let route = $state(window.location.hash.slice(1) || '/')
  let session = $state<AppSession | null>(null)
  let error = $state('')
  let signedOut = $state(false)

  $effect(() => { if (session) document.title = session.homeName })

  async function loadSession() {
    error = ''
    try {
      session = await request<AppSession>('/session')
    } catch (caught) {
      error = errorMessage(caught)
    }
  }

  async function signOut() {
    signedOut = true
    try {
      await request('/auth/logout', { method: 'POST' })
    } catch (caught) {
      error = errorMessage(caught)
      return
    }
    await loadSession()
  }

  function cabinetProps(path: string) {
    const [cabinetId, query] = path.slice('/cabinets/'.length).split('?')
    const door = new URLSearchParams(query).get('door')
    return { cabinetId, focusDoorId: door === null ? undefined : door || null }
  }

  async function openScanned(location: Location, signal: AbortSignal) {
    await findLocation(location)
    if (signal.aborted) return
    const hash = `#/cabinets/${encodeURIComponent(location.cabinetId)}?door=${encodeURIComponent(location.doorId ?? '')}`
    // Rescanning the current location fires no hashchange, so highlight it directly.
    if (window.location.hash === hash) setTimeout(() => focusList(location.doorId))
    else window.location.hash = hash
  }

  onMount(() => {
    function updateRoute() { route = window.location.hash.slice(1) || '/' }
    window.addEventListener('hashchange', updateRoute)
    window.addEventListener(signedOutEvent, loadSession)
    loadSession()
    return () => {
      window.removeEventListener('hashchange', updateRoute)
      window.removeEventListener(signedOutEvent, loadSession)
    }
  })
</script>

<header class="site-header">
  <div class="header-content">
    <a class="brand" href="#/">{session?.homeName ?? 'Home Inventory'}</a>
    {#if session?.userName && !route.split('?')[0].startsWith('/admin')}
      <span class="scan-buttons">
        <Scanner onScan={openScanned} />
        <button class="icon-action" type="button" onclick={signOut} aria-label="Sign out {session.userName}" title="Sign out {session.userName}"><span class="material-symbols-outlined" aria-hidden="true">logout</span></button>
      </span>
    {/if}
  </div>
</header>
<main>
  {#if error}
    <p class="error" role="alert">{error}</p>
    <button class="secondary" type="button" onclick={loadSession}>Try again</button>
  {/if}
  {#if !session}
    {#if !error}<p class="muted">Loading...</p>{/if}
  {:else if session.recovery}
    <Recovery {session} onChange={loadSession} />
  {:else if route.split('?')[0] === '/admin' || route.split('?')[0].startsWith('/admin/')}
    <Admin {session} {route} onChange={loadSession} />
  {:else if !session.userName}
    <SignIn homeName={session.homeName} autoPrompt={!signedOut} onSignIn={loadSession} />
  {:else}
    {#key route}
      {#if route === '/'}
        <Home />
      {:else if route === '/inventory' || route.startsWith('/inventory?')}
        <Inventory initialQuery={new URLSearchParams(route.split('?')[1] ?? '').get('q') ?? ''} />
      {:else if route === '/cabinets'}
        <Cabinets />
      {:else if route.startsWith('/cabinets/')}
        <CabinetView {...cabinetProps(route)} />
      {:else if route === '/items/new'}
        <ItemEditor />
      {:else if route.startsWith('/items/')}
        <ItemEditor itemId={route.slice('/items/'.length)} />
      {:else}
        <h1>Page not found</h1>
        <a href="#/">Return home</a>
      {/if}
    {/key}
  {/if}
</main>
<footer class="appearance">
  <label>
    Appearance
    <select bind:value={appearance} onchange={() => saveAppearance(appearance)}>
      <option value="device">Device</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  </label>
</footer>
