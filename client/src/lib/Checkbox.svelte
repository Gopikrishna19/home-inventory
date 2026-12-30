<script lang="ts">
  let { label, checked, onchange }: {
    label: string
    checked: boolean
    onchange: (checked: boolean) => void
  } = $props()
</script>

<label class="check-target">
  <input class="check" type="checkbox" {checked} aria-label={label} onchange={(event) => onchange(event.currentTarget.checked)} />
  <span class="material-symbols-outlined check-icon" aria-hidden="true">{checked ? 'check_box' : 'check_box_outline_blank'}</span>
</label>
