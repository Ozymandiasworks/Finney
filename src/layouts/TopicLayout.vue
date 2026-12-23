<template>
  <div>
    <q-drawer
      v-model="showTopicDrawer"
      side="right"
      :breakpoint="800"
      show-if-above
    >
      <topic-drawer :topic="topic" />
    </q-drawer>

    <q-header>
      <q-toolbar class="q-pl-sm">
        <q-btn
          class="q-px-sm"
          flat
          dense
          @click="toggleSettingsDrawerOpen"
          icon="menu"
        />
        <q-toolbar-title class="h6">{{ topic }}</q-toolbar-title>
        <q-space />
        <q-btn
          class="q-px-sm"
          flat
          dense
          @click="toggleTopicDrawer"
          icon="settings"
        />
      </q-toolbar>
    </q-header>

    <q-banner v-if="settingsBlocked" class="bg-negative text-white">
      Topic settings could not be loaded. Changes to these settings are not
      saved.
      <template #action>
        <q-btn flat label="Retry loading" @click="retryTopicSettings" />
      </template>
    </q-banner>

    <q-page-container>
      <q-page>
        <router-view />
      </q-page>
    </q-page-container>

    <q-footer bordered v-show="$status.setup">
      <topic-input
        :key="draftGeneration"
        @send-message="sendMessage"
        :message="message"
        @update:message="updateDraft"
        :draft-generation="draftGeneration"
        :sending="settingsBlocked || pendingDrafts.has(topic)"
        :blocked="settingsBlocked"
      />
    </q-footer>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, ref } from 'vue'
import { RouteLocationNormalized, useRouter } from 'vue-router'

import TopicInput from 'src/components/topic/TopicInput.vue'
import TopicDrawer from 'src/components/topic/TopicDrawer.vue'

import { useTopicStore } from 'src/stores/topics'
import { errorNotify } from 'src/utils/notifications'
import assert from 'assert'

export default defineComponent({
  data() {
    return {
      drafts: new Map<string, { text: string }>(),
      pendingDrafts: new Map<string, symbol>(),
      draftGeneration: 0,
    }
  },
  props: {},
  components: {
    TopicInput,
    TopicDrawer,
  },
  setup() {
    const router = useRouter()
    const topicsStore = useTopicStore()
    const settingsAdmission = computed(() => topicsStore.settingsAdmission)
    const routeParams = router.currentRoute.value.params
    const topic = routeParams['topic']
    const showTopicDrawer = ref(false)
    const toggleTopicDrawer = () => {
      showTopicDrawer.value = !showTopicDrawer.value
    }
    assert(typeof topic === 'string', 'Topic param should be string')
    return {
      topic: ref(topic),
      putMessage: topicsStore.putMessage,
      settingsAdmission,
      settingsBlocked: computed(
        () =>
          settingsAdmission.value !== 'valid' &&
          settingsAdmission.value !== 'missing',
      ),
      retryTopicSettings: topicsStore.retrySettingsRestore,
      showTopicDrawer,
      toggleTopicDrawer,
    }
  },
  emits: ['toggleMyDrawerOpen'],
  beforeRouteUpdate(
    to: RouteLocationNormalized,
    from: RouteLocationNormalized,
    next: () => void,
  ) {
    console.log('moving')
    this.topic = to.params.topic as string
    next()
  },
  computed: {
    draftOwner() {
      const wallet = this.$wallet
      return { wallet, binding: wallet.stampRestorationBinding }
    },
    message(): string {
      return this.drafts.get(this.topic)?.text ?? ''
    },
  },
  watch: {
    settingsAdmission: {
      handler() {
        // A late input event from a blocked or replaced restore cannot become
        // a draft after a separate Retry control reopens this settings row.
        this.draftGeneration += 1
      },
      flush: 'sync',
    },
    draftOwner: {
      handler() {
        this.drafts.clear()
        this.pendingDrafts.clear()
      },
      flush: 'sync',
    },
  },
  methods: {
    updateDraft(text: string, generation: number) {
      if (this.settingsBlocked || generation !== this.draftGeneration) return
      if (text) this.drafts.set(this.topic, { text })
      else this.drafts.delete(this.topic)
    },
    async sendMessage(message: string) {
      const topic = this.topic
      if (!message || this.settingsBlocked || this.pendingDrafts.has(topic))
        return

      const owner = this.draftOwner
      const draft = this.drafts.get(topic)
      const attempt = Symbol()
      this.pendingDrafts.set(topic, attempt)
      const isCurrent = () =>
        this.draftOwner === owner && this.pendingDrafts.get(topic) === attempt
      try {
        await this.putMessage({
          wallet: owner.wallet,
          entry: { kind: 'post', message },
          topic,
        })
        if (isCurrent() && this.drafts.get(topic) === draft) {
          this.drafts.delete(topic)
        }
      } catch (error) {
        if (isCurrent() && this.topic === topic) {
          errorNotify(
            error instanceof Error
              ? error
              : new Error('Unable to send topic message'),
          )
        }
      } finally {
        if (this.pendingDrafts.get(topic) === attempt)
          this.pendingDrafts.delete(topic)
      }
    },
    toggleSettingsDrawerOpen() {
      this.$emit('toggleMyDrawerOpen')
    },
  },
})
</script>
