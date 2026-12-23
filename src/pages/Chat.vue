<template>
  <div>
    <q-page-container>
      <q-page class="conversation-page">
        <q-scroll-area
          ref="chatScroll"
          @scroll="scrollHandler"
          class="q-px-none absolute full-width full-height column"
        >
          <div class="row q-px-lg">
            <template
              v-for="(msg, index) in chunkedMessages"
              :key="msg.payloadDigest"
            >
              <chat-message-component
                :index="index"
                :message="msg"
                :address="address"
                :name="getContact(msg.outbound)?.name ?? 'unknown'"
                :chat-width="chatWidth"
                :payload-digest="msg.payloadDigest"
                :ref="msg.payloadDigest"
                @replyClicked="({ payloadDigest }) => setReply(payloadDigest)"
                @replyDivClick="scrollToMessage"
                @retryText="retry => sendMessage(retry.text, retry)"
              />
            </template>
          </div>
        </q-scroll-area>
        <q-page-sticky
          position="bottom-right"
          :offset="[18, 18]"
          v-show="!bottom"
        >
          <q-btn
            round
            size="md"
            icon="arrow_downward"
            @mousedown.prevent="buttonScrollBottom"
            color="accent"
          />
        </q-page-sticky>
        <q-inner-loading
          :dark="$q.dark.isActive"
          :showing="!!scrollDigest"
          size="md"
          label="Loading more messages..."
        />
      </q-page>
    </q-page-container>
    <q-footer bordered class="conversation-composer">
      <div v-if="!!replyDigest" class="q-px-md q-pt-sm" ref="replyBox">
        <!-- Reply box -->
        <div class="row justify-end">
          <div class="col-auto">
            <q-btn
              dense
              flat
              color="accent"
              icon="close"
              @click="setReply(null)"
            />
          </div>
        </div>
        <div class="row q-px-sm q-pt-sm">
          <div class="col-12">
            <chat-message-reply
              :payload-digest="replyDigest"
              :address="address"
            />
          </div>
        </div>
      </div>
      <!-- Message box -->
      <chat-input
        @sendFileClicked="toSendFileDialog"
        @giveLotusClicked="$emit('giveLotusClicked')"
        ref="chatInput"
        v-model:message="message"
        v-model:stamp-amount="stampAmount"
        :input-scope="inputScope"
        :sending="pendingDraftSends.has(address)"
        :can-review-reply="canReviewReply"
        @sendMessage="sendMessage"
        @reviewOfflineFee="sendMessage($event, undefined, true)"
        @showPendingPayments="showPendingPayments"
        @reviewVmReply="reviewVmReply"
        @manageVmDrive="manageVmDrive"
      />
    </q-footer>
    <q-dialog :model-value="!!offlineCode" @hide="offlineCode = ''">
      <q-card class="q-pa-md text-center" style="width: min(640px, 94vw)">
        <div>{{ $t('chatInput.hostReviewCode') }}</div>
        <wallet-transfer-code v-if="offlineCode" :value="offlineCode" />
        <q-card-actions align="right">
          <q-btn flat color="primary" :label="$t('close')" v-close-popup />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </div>
</template>

<script lang="ts">
import { defineComponent, ref } from 'vue'

import ChatMessageComponent from '../components/chat/messages/ChatMessage.vue'
import ChatInput from '../components/chat/ChatInput.vue'
import WalletTransferCode from '../components/chat/WalletTransferCode.vue'
import ChatMessageReply from '../components/chat/messages/ChatMessageReply.vue'

import { addressColorFromStr } from '../utils/formatting'
import { insufficientStampNotify } from '../utils/notifications'
import {
  defaultAcceptancePrice,
  xecUnit,
  SATS_PER_XEC,
  XEC_DUST_SATS,
} from '../utils/constants'
import { parseXecAmount } from '../utils/xec-amount'
import { mountedFeeFunding } from '../stores/paired-balance'

import { debounce, QScrollArea } from 'quasar'

import { RouteLocationNormalized } from 'vue-router'
import { useContactStore } from 'src/stores/contacts'
import { useProfileStore } from 'src/stores/my-profile'
import { ChatMessage, useChatStore } from 'src/stores/chats'
import {
  prepareTerminalComposerEvent,
  TerminalComposerRequest,
} from 'src/terminal/composer-request'

type ChatDraft = {
  text: string
  replyDigest: string | null
  signedTxid?: string
}

const scrollDuration = 0

export default defineComponent({
  components: {
    ChatMessageComponent,
    ChatMessageReply,
    ChatInput,
    WalletTransferCode,
  },
  beforeRouteUpdate(
    to: RouteLocationNormalized,
    from: RouteLocationNormalized,
    next: () => void,
  ) {
    const address = to.params.address as string
    if (address !== this.address) {
      this.offlineCode = ''
      this.address = address
      this.scrollDigest = null
    }
    this.messagesToShow = 30
    next()
  },
  beforeUnmount() {
    this.$el
      .querySelector('footer.conversation-composer')
      ?.removeEventListener(
        prepareTerminalComposerEvent,
        this.prepareTerminalComposer,
      )
    if (this.resizeListener) {
      window.removeEventListener('resize', this.resizeListener)
      this.resizeListener = null
    }
  },
  data() {
    return {
      address: this.$route.params.address as string,
      bottom: true as boolean,
      offlineCode: '',
      messagesToShow: 30,
      drafts: new Map<string, ChatDraft>(),
      pendingDraftSends: new Map<string, symbol>(),
      scrollDigest: null as string | null,
      chatWidth: 0,
      resizeListener: null as (() => void) | null,
    }
  },
  setup() {
    const chats = useChatStore()
    const contacts = useContactStore()
    const myProfile = useProfileStore()

    return {
      getAcceptancePrice: contacts.getAcceptancePrice,
      getStampAmount: chats.getStampAmount,
      setStampAmount: chats.setStampAmount,
      deleteMessage: chats.deleteMessage,
      getContactVuex: contacts.getContact,
      getProfile: myProfile,
      getMessageByPayload: chats.getMessageByPayload,
      chats: chats.chats,
      chatScroll: ref<QScrollArea | null>(null),
    }
  },
  emits: ['giveLotusClicked', 'sendFileClicked'],
  mounted() {
    this.$el
      .querySelector('footer.conversation-composer')
      ?.addEventListener(
        prepareTerminalComposerEvent,
        this.prepareTerminalComposer,
      )
    this.scrollBottom()
    // set the chat width
    this.resizeHandler()
    // Adjust the chat width when window resizes
    this.resizeListener = debounce(() => {
      if (this.resizeListener) this.resizeHandler()
    }, 50)
    window.addEventListener('resize', this.resizeListener)
  },
  updated() {
    this.$nextTick(() => {
      if (!this.scrollDigest) {
        return
      }
      this.scrollToMessage(this.scrollDigest)
    })
  },
  methods: {
    async manageVmDrive() {
      try {
        const state = await window.finneyReplyReview?.manageDrive(this.address)
        if (!state) return
        const key =
          state === 'connected'
            ? 'chatInput.vmConnected'
            : 'chatInput.vmRestored'
        this.$q.notify(this.$t(key))
      } catch {
        this.$q.notify(this.$t('chatInput.vmDriveUnavailable'))
      }
    },
    async reviewVmReply() {
      const address = this.address
      const owner = this.draftOwner
      const current = () =>
        address === this.address && owner === this.draftOwner
      try {
        const result = await window.finneyReplyReview?.read(address)
        if (!current() || !result || result.state === 'cancelled') return
        this.$q.dialog({
          title: this.$t('chatInput.reviewVmReply'),
          class: 'finney-terminal-surface finney-payment-review',
          message: this.$t(
            {
              'confirmed': 'chatInput.vmReplyConfirmed',
              'submitted': 'chatInput.vmReplySubmitted',
              'submission-unknown': 'chatInput.vmReplySubmissionUnknown',
            }[result.state],
            { txid: result.txid },
          ),
          ok: this.$t('close'),
        })
      } catch {
        if (current()) this.$q.notify(this.$t('chatInput.vmReplyUnavailable'))
      }
    },
    saveDraft(draft: ChatDraft) {
      if (draft.text || draft.replyDigest) this.drafts.set(this.address, draft)
      else this.drafts.delete(this.address)
    },
    toSendFileDialog(args: unknown, scope: object) {
      if (scope === this.inputScope) this.$emit('sendFileClicked', args)
    },
    resizeHandler() {
      const chatScroll = this.chatScroll
      if (!chatScroll || !chatScroll.$el) {
        return
      }
      this.chatWidth = chatScroll.$el.scrollWidth
    },
    scrollHandler(details: {
      verticalSize: number
      verticalContainerSize: number
      verticalPosition: number
    }) {
      if (
        // Ten pixels from top
        details.verticalPosition <= 10
      ) {
        this.messagesToShow += 30
        return
      }
      // Set this afterwards, incase we were at the bottom already.
      // We want to ensure that we scroll!
      this.bottom =
        details.verticalSize -
          details.verticalPosition -
          details.verticalContainerSize <=
        10
    },
    // Used by sticky QButton to scroll to bottom
    buttonScrollBottom() {
      const scrollArea = this.chatScroll
      if (!scrollArea) {
        // Not mounted yet
        return
      }
      const scrollTarget = scrollArea.getScrollTarget()
      this.$nextTick(() => {
        scrollArea.setScrollPosition(
          'vertical',
          scrollTarget.scrollHeight,
          scrollDuration,
        )
      })
    },
    scrollBottom() {
      const scrollArea = this.chatScroll
      if (!scrollArea) {
        // Not mounted yet
        return
      }
      const scrollTarget = scrollArea.getScrollTarget()
      // If we're not at the bottom, and we're not at the top, leave the scroll
      // alone.
      if (!this.bottom && scrollTarget.scrollTop >= 10) {
        return
      }
      this.$nextTick(() => {
        scrollArea.setScrollPosition(
          'vertical',
          scrollTarget.scrollHeight,
          scrollDuration,
        )
      })
    },
    scrollToMessage(digest: string) {
      return debounce(() => {
        console.log('scrollToMessage', digest)
        // if no digest, it means message was deleted or otherwise can't be found
        if (!digest) {
          return
        }
        const refs = this.$refs[digest] as
          | InstanceType<typeof ChatMessageComponent>[]
          | undefined
        const message = refs?.[0]

        if (
          !message &&
          !this.messages.some(message => message.payloadDigest === digest)
        ) {
          console.log('Reply was not found in messages')
          this.scrollDigest = null
          return
        }

        // if no message, load more, then try again
        if (!message) {
          this.scrollDigest = digest
          this.messagesToShow += 30
          return
        }
        // Scroll the message into view
        this.scrollDigest = null
        this.$nextTick(() => message.$el.scrollIntoView({ behavior: 'smooth' }))
      }, 50)()
    },
    nameColor() {
      return addressColorFromStr(this.address)
    },
    async showPendingPayments() {
      const { address, draftOwner } = this
      const current = () =>
        this.address === address && this.draftOwner === draftOwner
      try {
        const payments = await this.$relayClient.pendingSignedPayments(address)
        if (!current()) return
        if (!payments.length) {
          this.$q.notify(this.$t('chatInput.noPendingPayments'))
          return
        }
        this.$q
          .dialog({
            title: this.$t('chatInput.pendingSignedPayments'),
            options: {
              type: 'radio',
              model: payments[0].txid,
              items: payments.map(payment => ({
                label: this.$t('chatInput.pendingPaymentOption', {
                  id: payment.txid,
                  fee: (payment.feeSats / SATS_PER_XEC).toFixed(2),
                  unit: xecUnit,
                }),
                value: payment.txid,
              })),
            },
            cancel: true,
            ok: this.$t('chatInput.showHostReviewCode'),
            focus: 'cancel',
          })
          .onOk((txid: string) => {
            if (current())
              this.offlineCode =
                payments.find(payment => payment.txid === txid)?.code ?? ''
          })
      } catch {
        if (current())
          this.$q.notify({
            type: 'negative',
            message: this.$t('chatInput.pendingUnavailable'),
          })
      }
    },
    async sendMessage(
      message: string,
      retry?: { index: string; replyDigest?: string },
      offlinePreview = false,
    ) {
      const address = this.address
      if (!message || this.pendingDraftSends.has(address)) return
      const stampAmount = this.getStampAmount(address)
      const acceptancePrice =
        this.getAcceptancePrice(address) ?? defaultAcceptancePrice
      if (stampAmount < acceptancePrice) insufficientStampNotify()

      const owner = this.draftOwner
      const submittedDraft = this.drafts.get(address)
      const attempt = Symbol()
      this.pendingDraftSends.set(address, attempt)
      try {
        let offlineFeeFunding: string | undefined
        if (offlinePreview) {
          const sender = this.$wallet.myAddress?.toCashAddress()
          const snapshot = sender && (await mountedFeeFunding(sender, address))
          if (this.draftOwner !== owner || this.address !== address) return
          if (!snapshot) throw Error('Missing paired funding')
          offlineFeeFunding = snapshot
        }
        const outcome = await this.$relayClient.sendMessage({
          address,
          text: message,
          replyDigest: retry
            ? retry.replyDigest
            : submittedDraft?.replyDigest ?? undefined,
          stampAmount,
          offlineFeeFunding,
          reviewPayment: ({
            recipient,
            stampSats,
            feeSats,
            transactionIds,
            canExport,
          }) =>
            new Promise<boolean | 'export'>(resolve => {
              if (this.address !== address || this.draftOwner !== owner)
                return resolve(false)
              const amount = (sats: number) =>
                `${(sats / SATS_PER_XEC).toFixed(2)} ${xecUnit}`
              this.$q
                .dialog({
                  title: this.$t(
                    offlinePreview
                      ? 'chatInput.reviewOfflineFee'
                      : 'chatInput.reviewPaidMessage',
                  ),
                  message: [
                    this.$t(
                      offlinePreview
                        ? 'chatInput.offlineFeeDetails'
                        : 'chatInput.paymentDetails',
                      {
                        stamp: amount(stampSats),
                        recipient,
                        fee: amount(feeSats),
                        total: amount(stampSats + feeSats),
                      },
                    ),
                    ...transactionIds.map(id =>
                      this.$t('chatInput.reviewTransaction', { id }),
                    ),
                    ...(offlinePreview
                      ? [this.$t('chatInput.offlineFeeNote')]
                      : []),
                    ...(canExport ? [this.$t('chatInput.hostReviewNote')] : []),
                  ].join('\n'),
                  class: 'finney-terminal-surface finney-payment-review',
                  cancel: canExport
                    ? { label: this.$t('close'), flat: true }
                    : !offlinePreview,
                  ok: {
                    outline: true,
                    label: this.$t(
                      canExport
                        ? 'chatInput.showHostReviewCode'
                        : offlinePreview
                        ? 'close'
                        : 'chatInput.confirmSend',
                    ),
                  },
                  focus: offlinePreview && !canExport ? 'ok' : 'cancel',
                })
                .onOk(() => {
                  const current =
                    this.address === address &&
                    this.draftOwner === owner &&
                    this.pendingDraftSends.get(address) === attempt
                  resolve(
                    canExport && current
                      ? 'export'
                      : !offlinePreview && current,
                  )
                })
                .onDismiss(() => resolve(false))
            }),
        })
        if (
          this.draftOwner !== owner ||
          this.pendingDraftSends.get(address) !== attempt
        ) {
          return
        }
        if (outcome.status === 'exported') {
          if (submittedDraft && this.drafts.get(address) === submittedDraft)
            this.drafts.set(address, {
              ...submittedDraft,
              signedTxid: outcome.txid,
            })
          if (this.address === address) this.offlineCode = outcome.code
          return
        }
        if (outcome.status === 'send-failed-before-payment') {
          if (outcome.reason && this.address === address) {
            this.$q.notify({
              type: 'negative',
              message: this.$t(
                outcome.reason === 'insufficient-funds'
                  ? 'chatInput.insufficientFunds'
                  : 'chatInput.preparationFailed',
              ),
            })
          }
          return
        }
        if (
          outcome.status === 'canceled' ||
          outcome.status === 'owner-changed'
        ) {
          return
        }
        if (retry) this.deleteMessage({ address, payloadDigest: retry.index })
        if (
          this.drafts.get(address) === submittedDraft &&
          (!retry ||
            (submittedDraft?.text === message &&
              (submittedDraft.replyDigest ?? undefined) === retry.replyDigest))
        )
          this.drafts.delete(address)
        if (this.address === address && !this.bottom) {
          this.$nextTick(this.buttonScrollBottom)
        }
      } catch {
        if (
          offlinePreview &&
          this.draftOwner === owner &&
          this.address === address
        ) {
          this.$q.notify({
            type: 'negative',
            message: this.$t('chatInput.offlineFeeUnavailable'),
          })
        }
        console.error('Unable to complete chat send')
      } finally {
        if (this.pendingDraftSends.get(address) === attempt) {
          this.pendingDraftSends.delete(address)
        }
      }
    },
    getContact(outbound: boolean) {
      if (outbound) {
        return this.getProfile.profile
      } else {
        return this.getContactVuex(this.address)?.profile
      }
    },
    setReply(payloadDigest: string | null) {
      console.log('setting reply')
      this.replyDigest = payloadDigest
    },
    prepareTerminalComposer(event: Event) {
      const request = (event as CustomEvent<TerminalComposerRequest>).detail
      const owner = this.$wallet.myAddress?.toCashAddress()
      const host = !!owner && window.finneyReplyReview?.owner === owner
      const offline = !!owner && window.offlineReceiptOwner === owner
      const role = host === offline ? null : host ? 'host' : 'offline'
      const peer = this.address
      if (
        !request ||
        !role ||
        request.owner !== owner ||
        request.role !== role ||
        request.peer !== peer ||
        this.$route.params.address !== peer ||
        this.$wallet.stampRestorationBinding !== request.binding
      )
        return

      const draft = this.drafts.get(peer)
      if (this.pendingDraftSends.has(peer) || draft?.signedTxid) {
        request.status = 'draft'
        return
      }
      if (request.digest === null) {
        request.linkedDraft = !!this.replyDigest
        request.status = 'prepared'
        return
      }
      const message = this.messages.find(
        row => row.payloadDigest === request.digest,
      )
      if (!message) {
        request.status = 'missing'
        return
      }
      if (
        message.senderAddress !== peer ||
        message.outbound ||
        !['confirmed', 'host-confirmed'].includes(message.status)
      )
        return
      if (this.message.trim() && this.replyDigest !== request.digest) {
        request.status = 'draft'
        return
      }
      this.setReply(message.payloadDigest)
      if (this.replyDigest === message.payloadDigest)
        request.status = 'prepared'
    },
  },
  computed: {
    canReviewReply(): boolean {
      return (
        !!window.finneyReplyReview &&
        window.finneyReplyReview.owner ===
          this.$wallet?.myAddress?.toCashAddress()
      )
    },
    draftOwner() {
      return {
        relay: this.$relayClient,
        wallet: this.$wallet,
        binding: this.$wallet.stampRestorationBinding,
      }
    },
    inputScope() {
      return { owner: this.draftOwner, address: this.address }
    },
    message: {
      get(): string {
        return this.drafts.get(this.address)?.text ?? ''
      },
      set(text: string) {
        this.saveDraft({ text, replyDigest: this.replyDigest })
      },
    },
    replyDigest: {
      get(): string | null {
        return this.drafts.get(this.address)?.replyDigest ?? null
      },
      set(replyDigest: string | null) {
        this.saveDraft({ text: this.message, replyDigest })
      },
    },
    messages(): ChatMessage[] {
      const activeChat = this.chats[this.address]
      return activeChat ? activeChat.messages : []
    },
    confirmedDraft(): ChatDraft | undefined {
      const draft = this.drafts.get(this.address)
      if (!draft?.signedTxid) return undefined
      if (
        this.messages.some(
          message =>
            message.outbound &&
            message.status === 'confirmed' &&
            message.outpoints?.some(output => output.txId === draft.signedTxid),
        )
      )
        return draft
      return undefined
    },
    chunkedMessages() {
      // TODO: Improve stacking logic e.g. long durations between messages prevent stacking
      // TODO: Optimize this by progressively constructing it
      if (!this.messages) {
        return []
      }

      const length = Math.min(this.messages.length, this.messagesToShow)
      const start = this.messages.length - length
      const end = this.messages.length

      return this.messages.slice(start, end)
    },
    stampAmount: {
      set(stampAmount: string | number | undefined) {
        const satoshis = parseXecAmount(stampAmount)
        if (satoshis === null) return
        this.setStampAmount({
          address: this.address,
          stampAmount: Math.max(XEC_DUST_SATS, satoshis),
        })
      },
      get() {
        return this.getStampAmount(this.address) / SATS_PER_XEC
      },
    },
  },
  watch: {
    'confirmedDraft'(draft: ChatDraft | undefined) {
      if (draft && this.drafts.get(this.address) === draft)
        this.drafts.delete(this.address)
    },
    'draftOwner': {
      handler() {
        this.offlineCode = ''
        this.drafts.clear()
        this.pendingDraftSends.clear()
        this.scrollDigest = null
      },
      flush: 'sync',
    },
    'messages.length'() {
      // Scroll to bottom if user was already there.
      this.scrollBottom()
    },
    'active'(newActive) {
      if (!newActive) {
        return
      }
      // Scroll to bottom only if the view was effectively in it's initial state.
      this.scrollBottom()
      // TODO: Scroll to last unread
    },
  },
})
</script>

<style lang="scss" scoped>
.conversation-page {
  background: var(--bg);
}
.conversation-page :deep(.q-message-name) {
  color: var(--muted);
  font-weight: 600;
  margin-block: 0.75rem 0.25rem;
}
.conversation-page :deep(.q-message-text) {
  border: 1px solid var(--bubble-edge);
  border-radius: 6px;
  padding: 0.7rem 0.9rem;
}
.conversation-page :deep(.q-message-text:before) {
  display: none;
}
.conversation-page :deep(.q-message-text--received) {
  background: var(--bubble-in);
}
.conversation-page :deep(.q-message-text--sent) {
  background: var(--bubble-out);
}
.conversation-page :deep(.q-message-text-content) {
  color: var(--green);
}
.conversation-page :deep(.q-message-stamp) {
  opacity: 1;
  color: var(--muted);
}
.conversation-composer {
  background: var(--surface);
  color: var(--green);
  border-color: var(--line);
}
.conversation-composer :deep(textarea) {
  color: var(--green);
}
@media print {
  .conversation-page,
  .conversation-composer {
    display: none !important;
  }
}
</style>
