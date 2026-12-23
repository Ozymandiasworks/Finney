<template>
  <q-page-container>
    <q-page class="q-ma-none q-pa-sm">
      <q-card>
        <q-card-section>
          <div class="text-h6">
            {{ $t('profileDialog.profile') }}
          </div>
        </q-card-section>
        <profile
          v-model:name="name"
          v-model:bio="bio"
          v-model:avatar="avatar"
          v-model:acceptancePrice="acceptancePrice"
        />
        <q-card-actions align="right">
          <share-contact />
          <q-btn
            :label="$t('profileDialog.cancel')"
            color="negative"
            @click="cancel"
          />
          <q-btn
            :disable="identical"
            :loading="updating"
            :label="$t('profileDialog.update')"
            color="primary"
            @click="updateRelayData"
          />
        </q-card-actions>
      </q-card>
    </q-page>
  </q-page-container>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import axios from 'axios'

import { useProfileStore } from 'src/stores/my-profile'

import Profile from '../components/Profile.vue'
import ShareContact from '../components/ShareContact.vue'
import { errorNotify } from '../utils/notifications'

type ProfileData = {
  name?: string
  bio?: string
  avatar?: string
}

type RelayData = {
  profile: ProfileData
  inbox: {
    acceptancePrice?: number
  }
}

export default defineComponent({
  setup() {
    const myProfile = useProfileStore()
    return {
      setRelayData: myProfile.setRelayData,
      storedRelayData: myProfile,
    }
  },
  data() {
    const myProfile = useProfileStore()

    return {
      name: myProfile.profile.name,
      bio: myProfile.profile.bio,
      avatar: myProfile.profile.avatar,
      acceptancePrice: myProfile.inbox.acceptancePrice,
      updating: false,
      profileActive: true,
    }
  },
  components: {
    Profile,
    ShareContact,
  },
  beforeUnmount() {
    this.profileActive = false
  },
  methods: {
    async updateRelayData() {
      if (this.updating || !this.profileActive) return
      const wallet = this.$wallet
      const identity = wallet.identityPrivKey
      if (!identity) return
      const owner = wallet.stampRestorationBinding
      const client = this.$relayClient
      const { url, token } = client
      const route = this.$route
      const submitted = this.relayData
      const isCurrent = () =>
        this.profileActive &&
        this.$route === route &&
        this.$wallet === wallet &&
        wallet.identityPrivKey === identity &&
        wallet.stampRestorationBinding === owner &&
        this.$relayClient === client &&
        client.url === url &&
        client.token === token

      this.updating = true
      try {
        await client.updateProfile(
          identity,
          submitted.profile,
          submitted.inbox.acceptancePrice,
        )
        if (!isCurrent()) return
        this.setRelayData(submitted)
        if (this.relayData === submitted) this.cancel()
      } catch (error) {
        if (!isCurrent()) return
        const tooLarge =
          axios.isAxiosError(error) && error.response?.status === 413
        errorNotify(
          new Error(
            this.$t(
              tooLarge
                ? 'profileDialog.avatarTooLarge'
                : 'profileDialog.unableContactRelay',
            ),
          ),
        )
      } finally {
        this.updating = false
      }
    },
    cancel() {
      window.history.length > 1 ? this.$router.go(-1) : this.$router.push('/')
    },
  },
  computed: {
    profile(): ProfileData {
      return {
        name: this.name,
        bio: this.bio,
        avatar: this.avatar,
      }
    },
    relayData(): RelayData {
      return {
        // eslint-disable-next-line @typescript-eslint/unbound-method
        profile: this.profile,
        inbox: {
          acceptancePrice: this.acceptancePrice,
        },
      }
    },
    identical(): boolean {
      const currentProfile = this.storedRelayData.profile
      return (
        currentProfile.name === this.name &&
        currentProfile.bio === this.bio &&
        currentProfile.avatar === this.avatar &&
        this.storedRelayData.inbox.acceptancePrice === this.acceptancePrice
      )
    },
  },
})
</script>
