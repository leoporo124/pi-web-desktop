<script lang="ts">
import { defineComponent, inject, onActivated, onMounted, type Slot } from 'vue'

export default defineComponent({
  setup(_, { slots }) {
    const showHeader = inject<(slot: Slot) => void>('manage-header')!
    const activate = () => showHeader(slots.default!)
    // Retain the outgoing header until the next page activates. Both updates
    // patch the same DOM; KeepAlive's leave phase never empties the header.
    onMounted(activate)
    onActivated(activate)
    return () => null
  }
})
</script>
