<template>
  <div ref="panel">
    <qrcode-vue
      :value="value"
      :size="size"
      :margin="4"
      level="L"
      render-as="svg"
      style="display: block; max-width: 100%; height: auto; margin: 0 auto"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import QrcodeVue from 'qrcode.vue'

export default defineComponent({
  components: { QrcodeVue },
  props: { value: { type: String, required: true } },
  data() {
    return { size: 420 }
  },
  mounted() {
    this.fit()
    window.addEventListener('resize', this.fit)
  },
  beforeUnmount() {
    window.removeEventListener('resize', this.fit)
  },
  methods: {
    fit() {
      const panel = this.$refs.panel as HTMLElement
      const cells = panel.querySelector('svg')?.viewBox.baseVal.width
      if (cells && panel.clientWidth) {
        const room = Math.min(panel.clientWidth, window.innerHeight - 110)
        this.size = cells * Math.max(1, Math.floor(room / cells))
      }
    },
  },
})
</script>
