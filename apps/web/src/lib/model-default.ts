import type { ModelConfig } from '@zebby/shared'

/**
 * 选择应被预选的模型：显式默认标记优先，其次任一启用配置，
 * 最后退回首项（全停用等极端情况，仍需给表单一个可见值）。
 */
export function pickDefaultModel(models: ModelConfig[]): ModelConfig | undefined {
  return models.find((m) => m.isDefault && m.enabled) ?? models.find((m) => m.enabled) ?? models[0]
}
