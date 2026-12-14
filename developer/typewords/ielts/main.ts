import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import VueVirtualScroller from 'vue-virtual-scroller'
import zh from '../i18n/locales/zh.json'
import App from './App.vue'
import { useSettingStore } from '@/core/stores/setting.ts'
import '@/assets/css/main.scss'
import 'vue-virtual-scroller/dist/vue-virtual-scroller.css'
import 'virtual:uno.css'
import './ielts.css'

const app = createApp(App)
app.use(createPinia())
app.use(createI18n({ legacy: false, locale: 'zh', messages: { zh } }))
app.use(VueVirtualScroller)
app.component('NuxtImg', { props: ['src'], render() { return h('img', { src: '.' + this.src }) } })
const setOpacity = (element: HTMLElement, binding: { value: boolean }) => {
  element.style.opacity = binding.value ? '1' : '0'
}
app.directive('opacity', { mounted: setOpacity, updated: setOpacity })
useSettingStore().$patch({ first: false, load: true, showPanel: false, showConflictNotice2: false,
  allowWordTip: true, showEtymologyAndRelWords: true })
window.speechSynthesis?.getVoices()
app.mount('#typewords')
