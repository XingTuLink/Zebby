import type {
  AvatarAsset,
  ModelConfig,
  ModelConfigCreate,
  ModelConfigPatch,
  ModelProbeResult,
  Persona,
  PersonaCreate,
  PersonaPatchInput,
  Profile,
  ProfileUpdate,
} from '@zebby/shared'

/** 后端错误信封：messageKey 交给 i18n 渲染 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly messageKey: string,
    readonly detail?: unknown,
  ) {
    super(messageKey)
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers:
      init?.body instanceof FormData
        ? init.headers
        : { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  if (!res.ok) {
    let key = 'error.generic'
    let detail: unknown
    try {
      const body = (await res.json()) as { error?: { messageKey?: string; detail?: unknown } }
      if (body.error?.messageKey) key = body.error.messageKey
      detail = body.error?.detail
    } catch {
      // 非 JSON 错误体使用通用 key
    }
    throw new ApiError(res.status, key, detail)
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export const api = {
  getProfile: () => request<Profile>('/api/profile'),
  updateProfile: (patch: ProfileUpdate) =>
    request<Profile>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  listModels: () => request<ModelConfig[]>('/api/model-configs'),
  createModel: (input: ModelConfigCreate) =>
    request<ModelConfig>('/api/model-configs', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patchModel: (id: string, patch: ModelConfigPatch) =>
    request<ModelConfig>(`/api/model-configs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteModel: (id: string) =>
    request<void>(`/api/model-configs/${id}`, { method: 'DELETE' }),
  testModel: (id: string) =>
    request<ModelProbeResult>(`/api/model-configs/${id}/test`, {
      method: 'POST',
    }),

  listPersonas: () => request<Persona[]>('/api/personas'),
  createPersona: (input: PersonaCreate) =>
    request<Persona>('/api/personas', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patchPersona: (id: string, patch: PersonaPatchInput) =>
    request<Persona>(`/api/personas/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  archivePersona: (id: string) =>
    request<void>(`/api/personas/${id}`, { method: 'DELETE' }),

  uploadAvatar: (file: Blob) => {
    const form = new FormData()
    form.append('file', file, 'avatar.png')
    return request<AvatarAsset>('/api/assets/avatar', {
      method: 'POST',
      body: form,
    })
  },
}
