<script lang="ts">
  let query = $state('')

  function search(event: SubmitEvent) {
    event.preventDefault()
    window.location.hash = `/inventory?q=${encodeURIComponent(query.trim())}`
  }
</script>

<section class="page-heading">
  <p class="eyebrow">Your home, in order</p>
  <h1>Find what you need.</h1>
  <p>Keep track of your things and where they belong.</p>
</section>

<section class="panel home-search">
  <h2>Search your inventory</h2>
  <form class="search-form" onsubmit={search}>
    <label class="sr-only" for="home-search">Search items and notes</label>
    <input id="home-search" type="search" bind:value={query} placeholder="Try batteries, tools, or a note" />
    <button type="submit">Search</button>
  </form>
</section>

<div class="action-grid">
  <a class="action-card" href="#/items/new"><strong>Add an item</strong><span>Give something a place in your home.</span></a>
  <a class="action-card" href="#/inventory"><strong>Browse inventory</strong><span>See everything in one place.</span></a>
  <a class="action-card" href="#/cabinets"><strong>Manage cabinets</strong><span>Add or update your storage locations.</span></a>
</div>
