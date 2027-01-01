import { mount } from 'svelte'
import '@material-symbols/font-400/outlined.css'
import './app.css'
import App from './App.svelte'
import { watchAppearance } from './lib/appearance'

watchAppearance()

const app = mount(App, {
  target: document.getElementById('app')!,
})

export default app
