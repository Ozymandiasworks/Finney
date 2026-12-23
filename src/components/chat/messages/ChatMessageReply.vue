<template>
  <div
    :role="canNavigate ? 'button' : undefined"
    :tabindex="canNavigate ? 0 : undefined"
    :aria-label="canNavigate ? $t('chatMessage.openOriginal') : undefined"
    @click="openOriginal"
    @keydown.enter.self.prevent="openOriginal"
    @keydown.space.self.prevent="openOriginal"
  >
    <div class="q-mb-sm reply">
      <div class="row">
        <div class="col q-px-sm q-py-sm">
          <!-- Sender Name -->
          <div class="q-mb-xs">
            <b>{{ name }}</b>
          </div>
          <!-- Stealth Message -->
          <chat-message-stealth
            v-if="items.stealth !== undefined"
            :amount="items.stealth.amount"
          />
          <!-- Text Message -->
          <chat-message-text
            v-if="items.text !== undefined"
            class="ellipsis-2-lines"
            :text="items.text.text"
            :is-reply="true"
          />
          <!-- Placeholder text for Image Messages without caption -->
          <chat-message-text
            v-else-if="items.image !== undefined"
            text="Image"
          />
        </div>
        <!-- Image Message -- pull to the right -->
        <div v-if="items.image !== undefined" class="col-auto">
          <chat-message-image :image="items.image.image" :is-reply="true" />
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import ChatMessageText from './ChatMessageText.vue'
import ChatMessageImage from './ChatMessageImage.vue'
import ChatMessageStealth from './ChatMessageStealth.vue'
import { useChatStore } from 'src/stores/chats'
import { useContactStore } from 'src/stores/contacts'
import { MessageItem } from 'src/cashweb/types/messages'

export default defineComponent({
  name: 'ChatMessageReply',
  components: {
    ChatMessageText,
    ChatMessageImage,
    ChatMessageStealth,
  },
  props: {
    address: { type: String, required: true },
    navigable: Boolean,
    payloadDigest: {
      type: String,
      required: true,
    },
  },
  emits: ['replyDivClick'],
  setup() {
    const chats = useChatStore()
    const contacts = useContactStore()

    return {
      chats,
      getContact: contacts.getContact,
    }
  },
  computed: {
    message() {
      return this.chats.chats[this.address]?.messages.find(
        message => message.payloadDigest === this.payloadDigest,
      )
    },
    canNavigate(): boolean {
      return this.navigable && !!this.message
    },
    items() {
      const sorted: {
        text?: MessageItem
        image?: MessageItem
        reply?: MessageItem
        stealth?: MessageItem
        p2pkh?: MessageItem
      } = {}
      this.message?.items.map(item => (sorted[item.type] = item))
      return sorted
    },
    name() {
      if (!this.message) return this.$t('chatMessage.originalUnavailable')
      if (this.message.outbound) return this.$t('chatMessage.you')
      return this.getContact(this.address)?.profile.name || this.address
    },
  },
  methods: {
    openOriginal() {
      if (this.canNavigate) this.$emit('replyDivClick', this.payloadDigest)
    },
  },
})
</script>

<style lang="scss" scoped>
.reply {
  background: var(--surface);
  border-left: 3px solid var(--bright);
}
[role='button'] {
  cursor: pointer;
}
[role='button']:focus-visible {
  outline: 2px solid var(--bright);
}
</style>
