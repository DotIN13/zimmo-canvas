// zimmo/agents (spec D.17): the agent kit. Everything an app needs to work with the deck's agents,
// in three layers, served to every app as /zimmo/agents.js with its styles at /zimmo/agents.css.
// Every app page the core serves has an import map naming it, so
//
//   import { agentsOf, chat } from "zimmo/agents";
//
// works from any module of the app, compiled or not. What it knows is kept live (the agents, one
// agent's conversation, its task's story and ring, the question it waits on); what it does is one
// call each (send with what the message is about, stop, answer, the queue); what it draws are the
// parts ZimmoCanvas's own Agents app is made of (a face in its ring, the peek, the composer, the
// conversation, the task's story, the whole chat). What is exported here is listed in the bridge
// schema with a since; an export that has to change takes a new name, so an old app keeps working.

export { agentsOf, idOf, urlOf } from "./live.ts";
export { talkWith, canSteer } from "./talk.ts";
export { ringOf, ringWords, progressOf, statusWord } from "./ring.ts";
export { agentFace } from "./face.ts";
export { peek } from "./peek.ts";
export { composer, aboutDesk } from "./composer.ts";
export { conversation } from "./conversation.ts";
export { taskStory, stepsBar, stepLine } from "./story.ts";
export { chat } from "./chat.ts";
export { waitingAsk } from "./thread.ts";

export type { Agents } from "./live.ts";
export type { Talk, Sending, Sent } from "./talk.ts";
export type { Ring, RingState } from "./ring.ts";
export type { OpenAsk, PeekDoes } from "./peek.ts";
export type { About, Composer, ComposerOptions } from "./composer.ts";
export type { Conversation, ConversationOptions } from "./conversation.ts";
export type { Chat, ChatOptions, ChatTab } from "./chat.ts";
export type { Row, Status } from "./thread.ts";
