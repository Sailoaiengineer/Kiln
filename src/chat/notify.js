// Chat rules that need no DOM, so node --test covers them (see notify.test.js).

// Which mode the Chat view shows. local: This computer, one account, nobody else can be there.
// personal: the automatic Personal project has no team. team: a real project on a team server.
export const chatMode = ({ localOnly, personal }) => (localOnly ? 'local' : personal ? 'personal' : 'team');

// A pushed message gets an announcement only when it is a direct message (not a channel) from someone else,
// not in the conversation the person has open, and not announced yet. Each conversation is announced once until it is opened.
export function shouldAnnounce({ message, meId, isChannel, open, announced }) {
  if (!message || message.userId === meId || isChannel || open) return false;
  return !announced.has(message.channelId);
}
