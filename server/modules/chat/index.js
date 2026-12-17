// Module: chat. Store in store.js; HTTP routes in routes.js and WebSocket events in realtime.js (group 3 teammates).
import { createChatStore, migrations } from './store.js';
import { registerRoutes } from './routes.js';
import { registerRealtime } from './realtime.js';

export default {
  name: 'chat',
  migrations,
  init(ctx) {
    const store = createChatStore(ctx.db);
    ctx.services.chat = store;
    registerRoutes(ctx, store);
    registerRealtime(ctx, store);
  },
};
