<script lang="ts">
  import { onMount } from 'svelte'
  import Home from './lib/Home.svelte'
  import Inventory from './lib/Inventory.svelte'
  import Cabinets from './lib/Cabinets.svelte'
  import ItemEditor from './lib/ItemEditor.svelte'

  let route = $state(window.location.hash.slice(1) || '/')

  onMount(() => {
    function updateRoute() { route = window.location.hash.slice(1) || '/' }
    window.addEventListener('hashchange', updateRoute)
    return () => window.removeEventListener('hashchange', updateRoute)
  })
</script>

<header class="site-header">
  <div class="header-content">
    <a class="brand" href="#/">Home Inventory</a>
    <nav aria-label="Main navigation">
      <a href="#/" aria-current={route === '/' ? 'page' : undefined}>Home</a>
      <a href="#/inventory" aria-current={route.startsWith('/inventory') ? 'page' : undefined}>Inventory</a>
      <a href="#/cabinets" aria-current={route === '/cabinets' ? 'page' : undefined}>Cabinets</a>
    </nav>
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
