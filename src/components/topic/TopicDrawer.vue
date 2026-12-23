<template>
  <div class="column full-height">
    <q-scroll-area class="col">
      <q-list>
        <q-item>
          <q-item-section>
            <q-item-label>{{ topic }}</q-item-label>
          </q-item-section>
        </q-item>
        <q-separator />
        <q-item>
          <q-item-section>
            <q-item-label>{{ $t('topicDrawer.filter') }}</q-item-label>
            <q-item-label caption>({{ transformedFilter }} XEC)</q-item-label>
          </q-item-section>
          <q-item-section>
            <q-slider
              v-model="filterModel"
              :disable="settingsBlocked"
              dense
              :min="-3"
              :max="10"
            ></q-slider>
          </q-item-section>
        </q-item>
        <q-separator />
        <q-item>
          <q-item-section>
            <q-item-label>{{ $t('topicDrawer.offering') }}</q-item-label>
            <q-item-label caption>({{ transformedOffering }} XEC)</q-item-label>
          </q-item-section>
          <q-item-section>
            <q-slider
              v-model="offeringModel"
              :disable="settingsBlocked"
              :min="0"
              :max="10"
            ></q-slider>
          </q-item-section>
        </q-item>
        <q-separator />
      </q-list>
    </q-scroll-area>
  </div>
</template>

<script lang="ts">
// import { storeToRefs } from 'pinia'
import { defineComponent, ref, computed, nextTick, watch } from 'vue'
import { storeToRefs } from 'pinia'

import { useTopicStore } from 'src/stores/topics'

export default defineComponent({
  props: {
    topic: {
      type: String,
      required: true,
    },
  },
  setup(props) {
    const topicStore = useTopicStore()
    const { topics } = storeToRefs(topicStore)
    const settingsAdmission = computed(() => topicStore.settingsAdmission)
    const settingsBlocked = computed(
      () =>
        settingsAdmission.value !== 'valid' &&
        settingsAdmission.value !== 'missing',
    )
    let loadingModels = false
    const filterModel = ref(0)
    const offeringModel = ref(0)

    const transformedFilter = computed(() => {
      const sign = Math.sign(filterModel.value)
      return sign * Math.pow(10, Math.abs(filterModel.value))
    })

    const transformedOffering = computed(() => {
      const sign = Math.sign(offeringModel.value)
      return offeringModel.value === 0
        ? 1
        : sign * Math.pow(10, Math.abs(offeringModel.value))
    })

    const updateModels = () => {
      const threshold = topics.value[props.topic]?.threshold / 100
      filterModel.value =
        threshold === 0
          ? 0
          : Math.sign(threshold) * Math.log10(Math.abs(threshold))

      const offering = topics.value[props.topic]?.offering / 100
      offeringModel.value =
        offering === 0
          ? 1
          : Math.sign(offering) * Math.log10(Math.abs(offering))
    }

    watch(() => props.topic, updateModels)
    watch(settingsAdmission, async () => {
      if (settingsBlocked.value) return
      loadingModels = true
      updateModels()
      await nextTick()
      loadingModels = false
    })
    updateModels()

    watch(transformedFilter, newValue => {
      if (settingsBlocked.value || loadingModels) return
      topicStore.topics[props.topic].threshold = newValue * 100
    })

    watch(transformedOffering, newValue => {
      if (settingsBlocked.value || loadingModels) return
      topicStore.topics[props.topic].offering = newValue * 100
    })

    return {
      transformedFilter,
      filterModel,
      transformedOffering,
      offeringModel,
      settingsBlocked,
    }
  },
})
</script>
