<template>
  <q-page-container>
    <q-page class="q-ma-none q-pa-sm">
      <q-card class="q-ma-sm">
        <q-form @submit="post">
          <q-card-section>
            <q-input
              label="Offering"
              :disable="settingsBlocked"
              v-model="draft.offering"
              suffix="XEC"
              :rules="[val => Number.parseFloat(val) || 'Invalid number']"
              lazy-rules
            />
            <q-select
              label="Topic"
              :disable="settingsBlocked || !!getMessage(parentDigest)"
              v-model="draft.topic"
              :options="topics"
              @filter="filterTopics"
              use-input
              @new-value="createValue"
              new-value-mode="add-unique"
              input-debounce="0"
              :rules="[
                val =>
                  (val && val.length > 0 && /^[a-z0-9.-]+$/.test(val)) ||
                  'Only numbers, lowercase, periods and dashes allowed',
                val =>
                  !val.split('.').some(val => val.length === 0) ||
                  'Topic segments not allowed to be empty',
              ]"
              lazy-rules
            >
              <template #no-option>
                <q-item>
                  <q-item-section class="text-grey">No results</q-item-section>
                </q-item>
              </template>
            </q-select>
            <q-input
              label="Post Title"
              v-model="draft.title"
              :disable="settingsBlocked"
            />
            <q-input
              label="URL"
              :disable="settingsBlocked"
              v-model="draft.url"
              :rules="[val => !val || validateUrl(val) || 'Invalid URL']"
              lazy-rules
            />
            <q-card-section class="row q-pa-none">
              <q-card-section class="col-xs-12 col-md q-pa-none q-pr-xs">
                <q-input
                  label="Message"
                  :disable="settingsBlocked"
                  v-model="draft.message"
                  type="textarea"
                />
              </q-card-section>

              <q-card-section
                class="col-xs-12 col-md-6 q-pa-none q-pt-md"
                v-show="draft.message"
              >
                <div class="text-weight-bold text-caption">Message Preview</div>
                <q-card-section class="q-pa-none q-pt-xs">
                  <span class="mdstyle" v-html="markedMessage" />
                </q-card-section>
              </q-card-section>
            </q-card-section>
          </q-card-section>
          <q-card-actions align="right">
            <q-btn
              @click="back"
              label="back"
              color="negative"
              class="q-ma-sm"
            />
            <q-btn
              type="submit"
              label="Post"
              color="primary"
              class="q-ma-sm"
              :disable="posting || settingsBlocked"
            />
          </q-card-actions>
        </q-form>
      </q-card>

      <q-card class="q-ma-sm" v-if="getMessage(parentDigest)">
        <q-card-section>Replying to:</q-card-section>
        <a-message
          :message="getMessage(parentDigest)"
          :show-replies="false"
          :compact="true"
        />
      </q-card>
    </q-page>
  </q-page-container>
</template>

<script lang="ts">
import { computed, defineComponent } from 'vue'
import { storeToRefs } from 'pinia'

import { renderMarkdown } from '../utils/markdown'
import { externalHttpUrl } from '../utils/external-link'
import { useForumStore } from 'src/stores/forum'

import AMessage from '../components/forum/ForumMessage.vue'
import { errorNotify, infoNotify } from 'src/utils/notifications'
import { parseXecAmount } from 'src/utils/xec-amount'

type ForumDraft = {
  offering: string | number
  topic: string
  title: string
  url: string | null
  message: string
}

function newForumDraft(topic: string): ForumDraft {
  return { offering: 10, topic, title: '', url: null, message: '' }
}

export default defineComponent({
  setup() {
    const forum = useForumStore()
    const { topics, getMessage } = storeToRefs(forum)
    const settingsAdmission = computed(() => forum.settingsAdmission)
    return {
      getMessage: getMessage,
      availableTopics: topics,
      pushNewTopic: forum.pushNewTopic,
      postMessage: forum.putMessage,
      settingsAdmission,
      settingsBlocked: computed(
        () =>
          settingsAdmission.value !== 'valid' &&
          settingsAdmission.value !== 'missing',
      ),
    }
  },
  components: {
    AMessage,
  },
  emits: ['setTopic'],
  props: {},
  data() {
    const forum = useForumStore()
    const parentDigest =
      (this.$route.params.parentDigest as string | undefined) ?? ''
    return {
      drafts: new Map([
        [parentDigest, newForumDraft(forum.index[parentDigest]?.topic ?? '')],
      ]),
      topics: [] as string[],
      parentDigest,
      posting: false,
    }
  },
  beforeRouteUpdate(to, from, next) {
    const parentDigest = (to.params.parentDigest as string | undefined) ?? ''
    if (!this.drafts.has(parentDigest)) {
      this.drafts.set(
        parentDigest,
        newForumDraft(this.getMessage(parentDigest)?.topic ?? ''),
      )
    }
    this.parentDigest = parentDigest
    next()
  },
  computed: {
    draft(): ForumDraft {
      const draft = this.drafts.get(this.parentDigest)
      if (!draft) throw new Error('Missing forum draft')
      return draft
    },
    draftOwner() {
      const wallet = this.$wallet
      return { wallet, binding: wallet.stampRestorationBinding }
    },
    markedMessage() {
      return renderMarkdown(this.draft.message, this.$q.dark.isActive)
    },
  },
  watch: {
    settingsAdmission: {
      handler() {
        this.drafts.clear()
        this.drafts.set(
          this.parentDigest,
          newForumDraft(this.getMessage(this.parentDigest)?.topic ?? ''),
        )
      },
      flush: 'sync',
    },
    draftOwner: {
      handler() {
        this.drafts.clear()
        this.drafts.set(
          this.parentDigest,
          newForumDraft(this.getMessage(this.parentDigest)?.topic ?? ''),
        )
      },
      flush: 'sync',
    },
  },
  methods: {
    filterTopics(inputTopic: string, update: (arg: () => void) => void) {
      update(() => {
        this.topics = [
          inputTopic,
          ...this.availableTopics.filter(
            (topic: string) => topic.indexOf(inputTopic) > -1,
          ),
        ]
      })
    },
    createValue(
      val: string,
      done: (val: string, newValueMode: string) => void,
    ) {
      if (this.settingsBlocked) return
      // Calling done(var) when newValueMode is "add-unique", or done(var, "add-unique")
      // adds "var" content to the model only if is not already set
      // and it resets the input textbox to empty string
      // https://quasar.dev/vue-components/select#example--filtering-and-adding-to-menu
      if (val.length > 0) {
        if (!this.availableTopics.includes(val)) {
          this.pushNewTopic(val)
        }
        done(val, 'add-unique')
      }
    },
    async post() {
      if (this.posting || this.settingsBlocked) return
      const draft = this.draft
      const submitted = { ...draft }
      const url = externalHttpUrl(submitted.url)
      if (submitted.url && !url) {
        errorNotify({ message: 'Enter an HTTP or HTTPS URL' })
        return
      }
      const satoshis = parseXecAmount(submitted.offering)
      if (satoshis === null) {
        errorNotify(new Error(this.$t('invalidXecAmount')))
        return
      }

      const owner = this.draftOwner
      const parentDigest = this.parentDigest
      const route = this.$route
      this.posting = true
      try {
        await this.postMessage({
          wallet: owner.wallet,
          entry: {
            kind: 'post',
            title: submitted.title,
            url,
            message: submitted.message,
          },
          satoshis,
          topic: submitted.topic,
          parentDigest: parentDigest || undefined,
        })
      } catch (error) {
        if (this.draftOwner === owner && this.$route === route) {
          errorNotify(
            error instanceof Error
              ? error
              : new Error('Unable to create forum post'),
          )
        }
        return
      } finally {
        this.posting = false
      }

      const unchanged = (Object.keys(submitted) as (keyof ForumDraft)[]).every(
        key => draft[key] === submitted[key],
      )
      if (
        this.draftOwner !== owner ||
        this.drafts.get(parentDigest) !== draft ||
        !unchanged
      ) {
        return
      }
      if (this.$route === route) {
        this.back()
        infoNotify('Post created!')
      } else {
        this.drafts.set(
          parentDigest,
          newForumDraft(this.getMessage(parentDigest)?.topic ?? ''),
        )
      }
    },
    back() {
      window.history.length > 1 ? this.$router.go(-1) : this.$router.push('/')
    },
    validateUrl(val: string) {
      return externalHttpUrl(val) !== undefined
    },
  },
})
</script>

<style scoped>
:deep() .mdstyle img {
  max-width: 100%;
  max-height: 448px;
}
:deep() .mdstyle pre code {
  /*overflow-wrap: break-word;*/
  max-width: 100%;
  white-space: pre-wrap;
}
:deep() .mdstyle table {
  /*overflow-wrap: break-word;*/
  max-width: 100%;
  white-space: pre-wrap;
}
:deep() .mdstyle p {
  max-width: 100%;
  word-break: break-word;
}
:deep() .mdstyle h1 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
:deep() .mdstyle h2 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
:deep() .mdstyle h3 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
:deep() .mdstyle h4 {
  font-size: 120%;
  font-weight: bold;
  line-height: inherit;
}
</style>
