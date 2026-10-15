/**
 * 新建分身的内置人设模板。文案本体在 i18n 资源中（中英双份），
 * 这里只登记 id 与顺序；点击后一键填充名字与性格，头像/模型保持用户当前选择。
 */
export const PERSONA_TEMPLATE_IDS = [
  'product',
  'architect',
  'critic',
  'advocate',
  'skeptic',
  'motivator',
] as const

export type PersonaTemplateId = (typeof PERSONA_TEMPLATE_IDS)[number]

export const PERSONA_TEMPLATE_KEY_PREFIX = 'personas.tpl'
