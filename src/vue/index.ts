// Vue entry of @abi-software/flatmap-chat (built to dist/flatmap-chat.js + dist/style.css).
import type { App } from 'vue';
import FlatmapChat from './FlatmapChat.vue';

export { FlatmapChat };
export const FlatmapChatPlugin = {
  install(app: App) {
    app.component('FlatmapChat', FlatmapChat);
  },
};
export default FlatmapChatPlugin;

// The chat core, for hosts that build their own interface
export * from '../index.ts';
