<template>
  <!-- TODO: We need a better way to handle multiple pages and types of chats. -->
  <q-item :active="isActive" active-class="active-chat-list-item">
    <q-item-section clickable @click="setRoute()">
      <q-item-label>{{ topic }}</q-item-label>
    </q-item-section>
    <q-space />
    <q-btn
      dense
      flat
      icon="delete_forever"
      :disable="settingsBlocked"
      @click="deleteTopic"
    />
  </q-item>
</template>

<script lang="ts">
import { useRouter } from 'vue-router'

import { useTopicStore } from 'src/stores/topics'
import { computed, defineComponent } from 'vue'

export default defineComponent({
  props: {
    topic: {
      type: String,
      required: true,
    },
    icon: {
      type: String,
      required: false,
      default: () => null,
    },
  },
  setup(props) {
    const topicStore = useTopicStore()
    const settingsAdmission = computed(() => topicStore.settingsAdmission)
    const router = useRouter()
    const route = computed(() => `/topic/${props.topic}`)
    const settingsBlocked = computed(
      () =>
        settingsAdmission.value !== 'valid' &&
        settingsAdmission.value !== 'missing',
    )
    const isActive = computed(() => {
      return router.currentRoute.value.path === route.value
    })

    const deleteTopic = async (e: Event) => {
      e.preventDefault()
      if (settingsBlocked.value) return
      const admittedTopics = topicStore.topics
      const topic = props.topic
      if (isActive.value) {
        await router.replace('/topic/news').catch(() => {
          //Do Nothing
        })
        // A retry replaces this map even if navigation unmounts the link.
        if (topicStore.topics !== admittedTopics || settingsBlocked.value)
          return
      }
      topicStore.deleteTopic(topic)
    }

    const setRoute = () => {
      router.push(route.value).catch(() => {
        // Don't care. Probably duplicate route
      })
    }

    return {
      deleteTopic,
      route,
      setRoute,
      isActive,
      settingsBlocked,
    }
  },
})
</script>
<style lang="scss" scoped>
.active-chat-list-item {
  background: var(--q-color-bg-active);
}
</style>
