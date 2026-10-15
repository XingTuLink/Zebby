/**
 * 会议三职能 system prompt（职能层，ContextBuilder 按席位注入）。
 * 仅英文主稿；房间内话术由各 prompt 自身锁定跟随房间语言。
 */
import { FACILITATOR_PROMPT } from './functions/facilitator.js'
import { CLERK_PROMPT } from './functions/clerk.js'
import { DRAFTSPERSON_PROMPT } from './functions/draftsperson.js'

export { FACILITATOR_PROMPT, CLERK_PROMPT, DRAFTSPERSON_PROMPT }
export {
  DISCUSSION_TEMPLATES,
  DISCUSSION_TEMPLATE_IDS,
  type DiscussionTemplateId,
  type DiscussionTemplateSpec,
  type TemplateRoleKind,
  type TemplateRoleSpec,
} from './templates.js'
export {
  SIGNAL_DISCLAIMER,
  buildExpressionDirective,
  buildPersonaTagsBlock,
  type ExpressionSignal,
} from './signals.js'
export {
  AUTO_CHAIN_DIRECTIVE,
  CHAIN_SILENCE_MARKER,
  CHAIN_SILENCE_VARIANTS,
} from './chain.js'
export { PERSONALITY_REFINER_PROMPT, buildRefinerUserMessage } from './refine-personality.js'

/** 席位职能 → 职能层 prompt 映射；无职能席位返回 undefined */
export const SEAT_FUNCTION_PROMPTS: Record<string, string> = {
  facilitator: FACILITATOR_PROMPT,
  clerk: CLERK_PROMPT,
  draftsperson: DRAFTSPERSON_PROMPT,
}
