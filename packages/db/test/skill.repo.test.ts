import { afterEach, describe, expect, test } from 'bun:test'
import { createRepositories, type Repositories } from '../src/index.js'
import { openTempDatabase, type TempDatabase } from './helpers.js'

let handle: TempDatabase = openTempDatabase()
afterEach(() => {
  handle.close()
  handle = openTempDatabase()
})

function seed(): {
  repos: Repositories
  workspaceId: string
  personaId: string
  otherPersonaId: string
} {
  const repos = createRepositories(handle.db)
  const ws = repos.workspaces.create({ name: '本地' })
  const cfg = repos.modelConfigs.create({
    workspaceId: ws.id,
    name: '本地模型',
    protocol: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    modelName: 'q2',
  })
  const persona = repos.personas.create({
    workspaceId: ws.id,
    modelConfigId: cfg.id,
    name: '刺刺',
  })
  const other = repos.personas.create({
    workspaceId: ws.id,
    modelConfigId: cfg.id,
    name: '点点',
  })
  return { repos, workspaceId: ws.id, personaId: persona.id, otherPersonaId: other.id }
}

describe('SkillRepository', () => {
  test('创建后按工作区列出，更新不改动创建时间，归档后默认不可见', () => {
    const { repos, workspaceId } = seed()
    const created = repos.skills.create({
      workspaceId,
      name: '安全评审',
      description: '从攻击面看方案',
      body: '检查注入、越权、凭据泄漏',
    })

    expect(created.enabled).toBe(true)
    expect(created.alwaysInject).toBe(false)
    expect(created.archivedAt).toBeNull()
    expect(created.updatedAt.getTime()).toBe(created.createdAt.getTime())
    expect(repos.skills.list(workspaceId).map((s) => s.id)).toEqual([created.id])

    const updated = repos.skills.update(created.id, { name: '安全评审（严格）' })
    expect(updated?.name).toBe('安全评审（严格）')
    expect(updated?.createdAt.getTime()).toBe(created.createdAt.getTime())

    const pinned = repos.skills.update(created.id, { alwaysInject: true })
    expect(pinned?.alwaysInject).toBe(true)

    const archived = repos.skills.archive(created.id)
    expect(archived?.archivedAt).not.toBeNull()
    expect(repos.skills.list(workspaceId)).toHaveLength(0)
    expect(repos.skills.list(workspaceId, { includeArchived: true })).toHaveLength(1)
  })

  test('分身绑定全覆盖：重复写入去重，空数组解除全部绑定', () => {
    const { repos, workspaceId, personaId } = seed()
    const a = repos.skills.create({ workspaceId, name: 'A', body: '甲' })
    const b = repos.skills.create({ workspaceId, name: 'B', body: '乙' })

    repos.skills.setForPersona(personaId, [a.id, b.id, a.id])
    expect(repos.skills.listIdsForPersona(personaId).sort()).toEqual([a.id, b.id].sort())
    expect(repos.skills.listForPersona(personaId).map((s) => s.name)).toEqual(['A', 'B'])

    repos.skills.setForPersona(personaId, [b.id])
    expect(repos.skills.listIdsForPersona(personaId)).toEqual([b.id])

    repos.skills.setForPersona(personaId, [])
    expect(repos.skills.listIdsForPersona(personaId)).toEqual([])
  })

  test('生效技能只含未归档且已启用；批量查询按分身分组', () => {
    const { repos, workspaceId, personaId, otherPersonaId } = seed()
    const active = repos.skills.create({ workspaceId, name: '生效', body: '甲' })
    const disabled = repos.skills.create({ workspaceId, name: '停用', body: '乙' })
    const archived = repos.skills.create({ workspaceId, name: '归档', body: '丙' })
    repos.skills.update(disabled.id, { enabled: false })
    repos.skills.archive(archived.id)

    repos.skills.setForPersona(personaId, [active.id, disabled.id, archived.id])
    repos.skills.setForPersona(otherPersonaId, [active.id])

    // 绑定关系仍保留，但只有生效技能参与注入
    expect(repos.skills.listIdsForPersona(personaId)).toHaveLength(3)
    expect(repos.skills.listForPersona(personaId).map((s) => s.name)).toEqual(['生效'])

    const grouped = repos.skills.listForPersonas([personaId, otherPersonaId, 'no-such-id'])
    expect(grouped.get(personaId)?.map((s) => s.name)).toEqual(['生效'])
    expect(grouped.get(otherPersonaId)?.map((s) => s.name)).toEqual(['生效'])
    expect(grouped.has('no-such-id')).toBe(false)
  })

  test('停用后恢复启用即重新参与注入', () => {
    const { repos, workspaceId, personaId } = seed()
    const skill = repos.skills.create({ workspaceId, name: '事后复盘', body: '列教训' })
    repos.skills.setForPersona(personaId, [skill.id])

    repos.skills.update(skill.id, { enabled: false })
    expect(repos.skills.listForPersona(personaId)).toHaveLength(0)

    repos.skills.update(skill.id, { enabled: true })
    expect(repos.skills.listForPersona(personaId).map((s) => s.id)).toEqual([skill.id])
  })
})
