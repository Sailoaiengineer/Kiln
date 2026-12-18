// Chat realtime pushes. REST routes and WS handlers both emit through here, so every client sees identical events.
export function createChatEvents(ctx, store) {
  const { hub } = ctx;
  const topic = (channelId) => `channel:${channelId}`;
  const publicChannel = ({ unread, ...channel }) => channel; // unread is per user: never broadcast it

  // A thread reply moves its parent's reply count and last-reply time. viewerId must be able to see the parent.
  const threadUpdate = (message, viewerId) => {
    if (!message.parentId) return;
    const parent = store.getMessage(message.parentId, viewerId);
    hub.publish(topic(message.channelId), { t: 'chat.thread', channelId: message.channelId, parentId: message.parentId, replyCount: parent.replyCount, lastReplyAt: parent.lastReplyAt });
  };

  return {
    messageCreated(message) {
      hub.publish(topic(message.channelId), { t: 'chat.message', channelId: message.channelId, message });
      threadUpdate(message, message.userId);
      for (const userId of message.mentions) {
        // Mentions name project members, who may not be in a private channel: only notify people who can read it.
        if (userId !== message.userId && store.canAccess(message.channelId, userId)) hub.toUser(userId, { t: 'chat.mention', channelId: message.channelId, message });
      }
    },
    messageEdited(message) {
      hub.publish(topic(message.channelId), { t: 'chat.message.edited', channelId: message.channelId, message });
    },
    // actorId is the user who deleted it (an Admin may delete other people's messages). Defaults to the author.
    messageDeleted(message, actorId = message.userId) {
      hub.publish(topic(message.channelId), { t: 'chat.message.deleted', channelId: message.channelId, messageId: message.id, parentId: message.parentId });
      threadUpdate(message, actorId);
    },
    // DMs and private channels go to each member's user topic (every socket is subscribed to it), one copy per member.
    // A DM's name is relative to the viewer, so each member gets their own view. leftUserId gets the channel once more after leaving.
    channelChanged(channel, leftUserId) {
      if (channel.kind === 'dm' || channel.isPrivate) {
        for (const userId of channel.memberIds) if (store.canAccess(channel.id, userId)) hub.toUser(userId, { t: 'chat.channel', channel: publicChannel(store.getChannel(channel.id, userId)) });
        if (leftUserId) hub.toUser(leftUserId, { t: 'chat.channel', channel: publicChannel(channel) });
      } else {
        // Public channels: the open channel view and every project member's sidebar (creation or rename).
        const msg = { t: 'chat.channel', channel: publicChannel(channel) };
        hub.publish(topic(channel.id), msg);
        hub.publish(`project:${channel.projectId}`, msg);
      }
    },
    read(channelId, userId, at) {
      hub.publish(topic(channelId), { t: 'chat.read', channelId, userId, at });
    },
    // Call after a user leaves a channel: stops live pushes they must no longer receive.
    unsubscribeUser(channelId, userId) {
      for (const client of hub.clients) if (client.user.id === userId) hub.unsubscribe(client, topic(channelId));
    },
  };
}
