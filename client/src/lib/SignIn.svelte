<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import {
    browserSupportsWebAuthn, startAuthentication, startRegistration, WebAuthnAbortService,
    type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON,
  } from '@simplewebauthn/browser'
  import { errorMessage, request, type AccessStatus } from './api'

  let { homeName, autoPrompt, onSignIn }: { homeName: string; autoPrompt: boolean; onSignIn: () => Promise<void> } = $props()

  // Only prompt on open where a passkey was used before; a new visitor would get a confusing empty prompt.
  const usedHereKey = 'passkey-used-here'
  const supported = browserSupportsWebAuthn()

  let requesting = $state(false)
  let name = $state('')
  let busy = $state(false)
  let error = $state('')
  let notice = $state('')

  const notices = {
    pending: 'Your request is waiting for the admin. Once it is approved, sign in again.',
    rejected: 'Your last request was declined, so the admin has been asked again.',
  }

  function describe(caught: unknown) {
    // Browsers report a dismissed prompt, a timeout, and a missing passkey the same way.
    if (caught instanceof Error && caught.name === 'NotAllowedError') return 'No passkey was used. Try again, or request access if you are new here.'
    return errorMessage(caught)
  }

  async function run(action: () => Promise<void>) {
    busy = true
    error = ''
    notice = ''
    try {
      await action()
    } catch (caught) {
      error = describe(caught)
    } finally {
      busy = false
    }
  }

  async function signIn() {
    const optionsJSON = await request<PublicKeyCredentialRequestOptionsJSON>('/auth/login/options', { method: 'POST' })
    const credential = await startAuthentication({ optionsJSON })
    const { status } = await request<{ status: AccessStatus }>('/auth/login', { method: 'POST', body: JSON.stringify(credential) })
    localStorage.setItem(usedHereKey, 'yes')
    if (status === 'approved') await onSignIn()
    else notice = notices[status]
  }

  async function requestAccess() {
    const optionsJSON = await request<PublicKeyCredentialCreationOptionsJSON>('/auth/register/options', {
      method: 'POST', body: JSON.stringify({ name }),
    })
    const credential = await startRegistration({ optionsJSON })
    await request('/auth/register', { method: 'POST', body: JSON.stringify(credential) })
    localStorage.setItem(usedHereKey, 'yes')
    requesting = false
    notice = notices.pending
  }

  onMount(() => {
    if (supported && autoPrompt && localStorage.getItem(usedHereKey)) run(signIn)
  })
  onDestroy(() => WebAuthnAbortService.cancelCeremony())
</script>

<section class="panel form-panel sign-in">
  <h1>{homeName}</h1>
  {#if !supported}
    <p class="error" role="alert">This browser cannot use passkeys here. Open the app over HTTPS in an up-to-date browser.</p>
  {:else if requesting}
    <form class="stack" onsubmit={(event) => { event.preventDefault(); run(requestAccess) }}>
      <label for="access-name">Your name</label>
      <input id="access-name" bind:value={name} maxlength="100" pattern=".*\S.*" autocomplete="name" required />
      <p class="muted">Your device will ask for your fingerprint, face, or screen lock. It never leaves your device.</p>
      <div class="button-row">
        <button type="submit" disabled={busy}>Request access</button>
        <button class="secondary" type="button" disabled={busy} onclick={() => { requesting = false; error = '' }}>Cancel</button>
      </div>
    </form>
  {:else}
    <div class="button-row">
      <button type="button" disabled={busy} onclick={() => run(signIn)}><span class="material-symbols-outlined" aria-hidden="true">fingerprint</span> Sign in</button>
      <button class="secondary" type="button" disabled={busy} onclick={() => { requesting = true; error = ''; notice = '' }}>Request access</button>
    </div>
  {/if}
  {#if notice}<p role="status">{notice}</p>{/if}
  {#if error}<p class="row-error" role="alert">{error}</p>{/if}
  <p><a href="#/admin">Admin</a></p>
</section>
