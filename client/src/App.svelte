<script lang="ts">
  import { onMount } from 'svelte'
  import Home from './lib/Home.svelte'
  import Inventory from './lib/Inventory.svelte'
  import Cabinets from './lib/Cabinets.svelte'
  import CabinetView from './lib/CabinetView.svelte'
  import ItemEditor from './lib/ItemEditor.svelte'
  import Scanner from './lib/Scanner.svelte'
  import { findLocation, focusList, type Location } from './lib/location'

  let route = $state(window.location.hash.slice(1) || '/')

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
    return () => window.removeEventListener('hashchange', updateRoute)
  })
</script>

<header class="site-header">
  <div class="header-content">
    <a class="brand" href="#/">Home Inventory</a>
    <Scanner onScan={openScanned} />
  </div>
</header>
<main>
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
</main>
