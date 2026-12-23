<template>
  <div class="full-width column col">
    <q-scroll-area class="q-px-none col">
      <q-list>
        <q-separator />
        <q-item>
          <q-item-section>
            <q-item-label>Topics</q-item-label>
            <q-item-label v-if="settingsBlocked" caption class="text-negative">
              Saved topics could not be loaded. Changes are not saved.
            </q-item-label>
          </q-item-section>
          <q-space />
          <q-btn
            v-if="settingsBlocked"
            dense
            flat
            label="Retry loading"
            @click="retryTopicSettings"
          />
          <q-btn
            dense
            flat
            icon="add"
            :disable="settingsBlocked"
            @click="() => openPage($router, '/add-topic')"
          />
        </q-item>
        <q-separator />
        <template v-for="topic in topics" :key="topic">
          <topic-list-link :topic="topic" icon="forum" />
        </template>
      </q-list>
    </q-scroll-area>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent } from 'vue'
import { storeToRefs } from 'pinia'

import TopicListLink from './TopicListLink.vue'
import { useTopicStore } from 'src/stores/topics'

import { openPage } from '../../utils/routes'

export default defineComponent({
  setup() {
    const topicStore = useTopicStore()
    const { getTopics } = storeToRefs(topicStore)
    const settingsAdmission = computed(() => topicStore.settingsAdmission)

    return {
      topics: getTopics,
      settingsBlocked: computed(
        () =>
          settingsAdmission.value !== 'valid' &&
          settingsAdmission.value !== 'missing',
      ),
      retryTopicSettings: topicStore.retrySettingsRestore,
      openPage,
    }
  },
  components: {
    TopicListLink,
  },
})
</script>

<style lang="scss" scoped>
.active-chat-list-item {
  background: var(--q-color-bg-active);
  color: #f0409b;
}
</style>
