import type {
  AdminAccount,
  AdminAccountCreateRequest,
  AdminAccountListResponse,
  AdminAccountPatchRequest,
  AdminPasswordResetRequest,
  AdminRoomListResponse,
  AuthStatusResponse,
  AuthUser,
  AvatarAsset,
  AiWriteRequest,
  Department,
  DepartmentCreateRequest,
  DepartmentPatchRequest,
  Role,
  RoleCreateRequest,
  RoleListResponse,
  RolePatchRequest,
  SystemSettingsPatchRequest,
  SystemSettingsResponse,
  BoardCreateRequest,
  BoardItemDto,
  BoardPatchRequest,
  ChangePasswordRequest,
  CloseCriteriaState,
  DecisionDto,
  DecisionListResponse,
  DecisionObjectionRequest,
  DepartmentListResponse,
  ExplorerCreateRequest,
  ExplorerMutationResponse,
  ExplorerTextResponse,
  ExplorerTreeResponse,
  ExplorerMoveRequest,
  DirListing,
  InviteLink,
  InviteLinkCreate,
  InviteLinkList,
  InvitePreview,
  InvokeAccepted,
  InvokeRequest,
  JoinInviteRequest,
  JoinInviteResponse,
  LoginRequest,
  McpProbeResult,
  McpServerCreate,
  McpServerDto,
  McpServerListResponse,
  McpServerPatchInput,
  NetworkInfoResponse,
  MessageDto,
  MessageContextResponse,
  MessagePage,
  MessageSearchResponse,
  ModelConfig,
  ModelConfigCreate,
  ModelConfigPatch,
  ModelListResult,
  ModelProbeResult,
  Persona,
  PersonaCreate,
  PersonaMcpBindingsResponse,
  PersonaMcpBinding,
  PersonaPatchInput,
  PersonaRefineRequest,
  PersonaRefineResponse,
  PersonaSignalsResponse,
  Profile,
  ProfileUpdate,
  ReactionKind,
  RegisterRequest,
  RoomCreate,
  RoomPatch,
  RoomDetailDto,
  RoomDocListResponse,
  RoomDocPatchRequest,
  RoomDocSheetPreview,
  RoomDocUploadResponse,
  RoomMemberDto,
  RoomList,
  RoomUsageResponse,
  EmbeddingConfig,
  EmbeddingConfigCreate,
  EmbeddingConfigPatchInput,
  EmbeddingProbeResult,
  VectorIndexStatusDto,
  SetupRequest,
  SkillCreate,
  SkillDto,
  SkillImportRequest,
  SkillListResponse,
  SkillPatchInput,
  SummaryCurrentResponse,
  SummaryManualEditRequest,
  SummaryVersionDto,
  TaskCreateInput,
  TaskDto,
  TaskProposalConfirm,
  TaskReviewerSuggestion,
  TaskRunDto,
  TaskRunReview,
  TaskUpdateInput,
  ThreadResponse,
} from '@zebby/shared'
import { reportRequestFailure } from './web-log.js'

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

/** 房间语音/视频上传回包：视频不做转写，transcript 为空串 */
interface MediaUploadResult {
  assetId: string
  mediaKind: 'audio' | 'video'
  mime: string
  size: number
  transcript: string
  asrErrorKey?: string
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, {
      ...init,
      headers:
        init?.body instanceof FormData
          ? init.headers
          : { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    })
  } catch (error) {
    // 网络中断/服务未启动：界面通常表现为“点了没反应”，留一条 WARN 供诊断
    reportRequestFailure(path, 0)
    throw error
  }
  if (!res.ok) {
    reportRequestFailure(path, res.status)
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
  getAuthStatus: () => request<AuthStatusResponse>('/api/auth/status'),
  setup: (input: SetupRequest) =>
    request<AuthUser>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  login: (input: LoginRequest) =>
    request<AuthUser>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  register: (input: RegisterRequest) =>
    request<AuthUser>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  logout: () => request<void>('/api/auth/logout', { method: 'POST' }),
  changePassword: (input: ChangePasswordRequest) =>
    request<void>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getProfile: () => request<Profile>('/api/profile'),
  updateProfile: (patch: ProfileUpdate) =>
    request<Profile>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  listModels: (includeArchived = false) =>
    request<ModelConfig[]>(
      `/api/model-configs${includeArchived ? '?includeArchived=1' : ''}`,
    ),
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
  restoreModel: (id: string) =>
    request<void>(`/api/model-configs/${id}/restore`, { method: 'POST' }),
  testModel: (id: string) =>
    request<ModelProbeResult>(`/api/model-configs/${id}/test`, {
      method: 'POST',
    }),

  listEmbeddings: () => request<EmbeddingConfig[]>('/api/embedding-configs'),
  createEmbedding: (input: EmbeddingConfigCreate) =>
    request<EmbeddingConfig>('/api/embedding-configs', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patchEmbedding: (id: string, patch: EmbeddingConfigPatchInput) =>
    request<EmbeddingConfig>(`/api/embedding-configs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteEmbedding: (id: string) =>
    request<void>(`/api/embedding-configs/${id}`, { method: 'DELETE' }),
  testEmbedding: (id: string) =>
    request<EmbeddingProbeResult>(`/api/embedding-configs/${id}/test`, { method: 'POST' }),

  listPersonas: () => request<Persona[]>('/api/personas'),
  createPersona: (input: PersonaCreate) =>
    request<Persona>('/api/personas', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** 一键补齐主持人/秘书/起草人：缺少默认模型时返回 409 */
  createMeetingCrew: () =>
    request<{ personas: Persona[] }>('/api/personas/meeting-crew', { method: 'POST' }),
  patchPersona: (id: string, patch: PersonaPatchInput) =>
    request<Persona>(`/api/personas/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  archivePersona: (id: string) =>
    request<void>(`/api/personas/${id}`, { method: 'DELETE' }),
  refinePersonality: (input: PersonaRefineRequest) =>
    request<PersonaRefineResponse>('/api/personas/refine-personality', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getPersonaSignals: (id: string) =>
    request<PersonaSignalsResponse>(`/api/personas/${id}/signals`),
  putPersonaTag: (id: string, text: string) =>
    request<PersonaSignalsResponse>(`/api/personas/${id}/tags`, {
      method: 'PUT',
      body: JSON.stringify({ text }),
    }),
  deletePersonaTagVote: (id: string, tagId: string) =>
    request<PersonaSignalsResponse>(`/api/personas/${id}/tags/${tagId}/vote`, {
      method: 'DELETE',
    }),
  revokePersonaTag: (id: string, tagId: string) =>
    request<PersonaSignalsResponse>(`/api/personas/${id}/tags/${tagId}`, { method: 'DELETE' }),

  listSkills: (includeArchived = false) =>
    request<SkillListResponse>(`/api/skills${includeArchived ? '?includeArchived=1' : ''}`),
  createSkill: (input: SkillCreate) =>
    request<SkillDto>('/api/skills', { method: 'POST', body: JSON.stringify(input) }),
  /** 按 SKILL.md 习惯解析 frontmatter 后落库 */
  importSkill: (input: SkillImportRequest) =>
    request<SkillDto>('/api/skills/import', { method: 'POST', body: JSON.stringify(input) }),
  /** 技能包（zip：SKILL.md + 可选 scripts），解包后落库 */
  importSkillPackage: (file: File, applyToAllPersonas = false) => {
    const form = new FormData()
    form.append('file', file)
    if (applyToAllPersonas) form.append('applyToAllPersonas', '1')
    return request<SkillDto>('/api/skills/import-package', { method: 'POST', body: form })
  },
  patchSkill: (id: string, patch: SkillPatchInput) =>
    request<SkillDto>(`/api/skills/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  archiveSkill: (id: string) => request<void>(`/api/skills/${id}`, { method: 'DELETE' }),
  restoreSkill: (id: string) =>
    request<SkillDto>(`/api/skills/${id}/restore`, { method: 'POST' }),
  /** 永久删除：仅归档技能可调用，绑定关系由服务端级联清除 */
  deleteSkillPermanently: (id: string) =>
    request<void>(`/api/skills/${id}/permanent`, { method: 'DELETE' }),

  listPersonaSkills: (id: string) =>
    request<SkillListResponse>(`/api/personas/${id}/skills`),
  /** 全覆盖式绑定：提交的 id 集合即该分身的完整技能集合 */
  bindPersonaSkills: (id: string, skillIds: string[]) =>
    request<SkillListResponse>(`/api/personas/${id}/skills`, {
      method: 'PUT',
      body: JSON.stringify({ skillIds }),
    }),

  listMcpServers: () => request<McpServerListResponse>('/api/mcp-servers'),
  createMcpServer: (input: McpServerCreate) =>
    request<McpServerDto>('/api/mcp-servers', { method: 'POST', body: JSON.stringify(input) }),
  patchMcpServer: (id: string, patch: McpServerPatchInput) =>
    request<McpServerDto>(`/api/mcp-servers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  archiveMcpServer: (id: string) =>
    request<void>(`/api/mcp-servers/${id}`, { method: 'DELETE' }),
  /** 语义失败同样返回 200，由 ok / errorKey 区分 */
  testMcpServer: (id: string) =>
    request<McpProbeResult>(`/api/mcp-servers/${id}/test`, { method: 'POST' }),
  refreshMcpTools: (id: string) =>
    request<McpServerDto>(`/api/mcp-servers/${id}/refresh-tools`, { method: 'POST' }),

  listPersonaMcpTools: (id: string) =>
    request<PersonaMcpBindingsResponse>(`/api/personas/${id}/mcp-tools`),
  /** 全覆盖式绑定：提交的 (serverId, toolName) 集合即完整授权范围 */
  bindPersonaMcpTools: (id: string, bindings: PersonaMcpBinding[]) =>
    request<PersonaMcpBindingsResponse>(`/api/personas/${id}/mcp-tools`, {
      method: 'PUT',
      body: JSON.stringify({ bindings }),
    }),

  /** 送花/扔番茄：不设数量限制，每次调用都累加一份 */
  putReaction: (roomId: string, messageId: string, kind: ReactionKind) =>
    request<{ flower: number; tomato: number }>(
      `/api/rooms/${roomId}/messages/${messageId}/reactions`,
      { method: 'PUT', body: JSON.stringify({ kind }) },
    ),
  /** 纪要导出地址（直接交给浏览器下载） */
  roomExportUrl: (roomId: string, includeSignals: boolean) =>
    `/api/rooms/${roomId}/export?format=md${includeSignals ? '&include=signals' : ''}`,

  /** 用表单里尚未保存的值探测连通性（不必先保存） */
  probeModelConfigDraft: (input: {
    id?: string
    kind: ModelConfig['kind']
    protocol: string
    baseUrl: string
    modelName: string
    apiKey?: string
    capability?: unknown
  }) =>
    request<ModelProbeResult>('/api/model-configs/probe', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** 拉取供应商模型清单（服务端代请求，避免浏览器跨域） */
  probeModelList: (input: { id?: string; protocol: string; baseUrl: string; apiKey?: string }) =>
    request<ModelListResult>('/api/model-configs/probe-models', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** 本地 HTTPS 证书状态：是否已生成、SAN 与到期时间 */
  getTlsStatus: () =>
    request<{
      enabled: boolean
      info: { subject: string; validTo: string; san: string[] } | null
      /** 桌面壳模式：窗口走 http 127.0.0.1，与 HTTPS 监听并存 */
      desktop: boolean
      /** 局域网 HTTPS 端口；null = 尚未启用 */
      httpsPort: number | null
      /** 本机局域网 IPv4，供界面拼出可访问地址 */
      lanIps: string[]
    }>('/api/admin/tls'),
  /** 一键生成自签证书（写入 data/config/tls，重启服务后生效） */
  generateTls: () =>
    request<{
      ok: boolean
      san: string[]
      notAfter: string
      restartRequired: boolean
    }>('/api/admin/tls', { method: 'POST' }),
  uploadAvatar: (file: Blob) => {
    const form = new FormData()
    form.append('file', file, 'avatar.png')
    return request<AvatarAsset>('/api/assets/avatar', {
      method: 'POST',
      body: form,
    })
  },
  uploadChatImage: (file: File) => {
    const form = new FormData()
    form.append('file', file, file.name || 'image.png')
    return request<{ id: string; url: string; size: number; kind: string; mime: string }>(
      '/api/assets/images',
      {
        method: 'POST',
        body: form,
      },
    )
  },

  listDepartments: () => request<DepartmentListResponse>('/api/departments'),

  /* ------------------------------ 管理后台 /api/admin ------------------------------ */

  listAdminAccounts: () => request<AdminAccountListResponse>('/api/admin/accounts'),
  createAdminAccount: (input: AdminAccountCreateRequest) =>
    request<AdminAccount>('/api/admin/accounts', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patchAdminAccount: (id: string, patch: AdminAccountPatchRequest) =>
    request<AdminAccount>(`/api/admin/accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  resetAdminPassword: (id: string, input: AdminPasswordResetRequest) =>
    request<AdminAccount>(`/api/admin/accounts/${id}/password`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  createDepartment: (input: DepartmentCreateRequest) =>
    request<Department>('/api/admin/departments', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patchDepartment: (id: string, patch: DepartmentPatchRequest) =>
    request<Department>(`/api/admin/departments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteDepartment: (id: string) =>
    request<void>(`/api/admin/departments/${id}`, { method: 'DELETE' }),

  listRoles: () => request<RoleListResponse>('/api/admin/roles'),
  createRole: (input: RoleCreateRequest) =>
    request<Role>('/api/admin/roles', { method: 'POST', body: JSON.stringify(input) }),
  patchRole: (id: string, patch: RolePatchRequest) =>
    request<Role>(`/api/admin/roles/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteRole: (id: string) => request<void>(`/api/admin/roles/${id}`, { method: 'DELETE' }),

  listAdminRooms: () => request<AdminRoomListResponse>('/api/admin/rooms'),
  deleteAdminRoom: (id: string) =>
    request<void>(`/api/admin/rooms/${id}`, { method: 'DELETE' }),
  /** 本机局域网 IPv4，用于邀请链接默认基址 */
  getNetworkInfo: () => request<NetworkInfoResponse>('/api/network'),

  getAdminSettings: () => request<SystemSettingsResponse>('/api/admin/settings'),
  putAdminSettings: (patch: SystemSettingsPatchRequest) =>
    request<SystemSettingsResponse>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  /** 恢复出厂设置：清空全部数据并回到首次启动状态（需管理员，且提交确认词） */
  factoryReset: () =>
    request<{ ok: boolean }>('/api/admin/factory-reset', {
      method: 'POST',
      body: JSON.stringify({ confirm: 'RESET' }),
    }),

  listRooms: () => request<RoomList>('/api/rooms'),
  createRoom: (input: RoomCreate) =>
    request<RoomDetailDto>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  getRoom: (id: string) => request<RoomDetailDto>(`/api/rooms/${id}`),
  /** 提交房间入口口令；通过后在服务端会话上记解锁 */
  verifyRoomPassword: (id: string, password: string) =>
    request<RoomDetailDto>(`/api/rooms/${id}/password/verify`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  listRoomDocs: (roomId: string) => request<RoomDocListResponse>(`/api/rooms/${roomId}/docs`),
  uploadRoomDoc: (roomId: string, file: File) => {
    const form = new FormData()
    form.append('file', file, file.name)
    return request<RoomDocUploadResponse>(`/api/rooms/${roomId}/docs`, {
      method: 'POST',
      body: form,
    })
  },
  /** 手写文本补充工作区：无原件，直接存为 text/plain 文档 */
  createRoomDocText: (roomId: string, input: { title: string; text: string }) =>
    request<RoomDocUploadResponse>(`/api/rooms/${roomId}/docs/text`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patchRoomDoc: (roomId: string, docId: string, patch: RoomDocPatchRequest) =>
    request<RoomDocUploadResponse>(`/api/rooms/${roomId}/docs/${docId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteRoomDoc: (roomId: string, docId: string) =>
    request<void>(`/api/rooms/${roomId}/docs/${docId}`, { method: 'DELETE' }),
  /** 真人指令写作：写作席位生成 Markdown 后直接落盘 */
  aiWriteRoomDoc: (roomId: string, input: AiWriteRequest) =>
    request<RoomDocUploadResponse>(`/api/rooms/${roomId}/ai-write`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** 确认分身自判的写作提案：仅房主，确认后才真正落盘 */
  confirmWriteProposal: (roomId: string, proposalId: string) =>
    request<RoomDocUploadResponse>(
      `/api/rooms/${roomId}/write-proposals/${proposalId}/confirm`,
      { method: 'POST' },
    ),
  cancelWriteProposal: (roomId: string, proposalId: string) =>
    request<void>(`/api/rooms/${roomId}/write-proposals/${proposalId}/cancel`, {
      method: 'POST',
    }),
  /** 确认全局配置提案：仅持 admin.settings 的账号，确认后才真正写入 */
  confirmConfigProposal: (roomId: string, proposalId: string) =>
    request<{ proposalId: string; status: 'confirmed' }>(
      `/api/rooms/${roomId}/config-proposals/${proposalId}/confirm`,
      { method: 'POST' },
    ),
  cancelConfigProposal: (roomId: string, proposalId: string) =>
    request<void>(`/api/rooms/${roomId}/config-proposals/${proposalId}/cancel`, {
      method: 'POST',
    }),
  /** 确认定时任务提案：提交最终配置/变更集，服务端才写任务表 */
  confirmTaskProposal: (roomId: string, proposalId: string, body: TaskProposalConfirm) =>
    request<{ proposalId: string; status: 'confirmed' }>(
      `/api/rooms/${roomId}/task-proposals/${proposalId}/confirm`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  cancelTaskProposal: (roomId: string, proposalId: string) =>
    request<void>(`/api/rooms/${roomId}/task-proposals/${proposalId}/cancel`, {
      method: 'POST',
    }),
  /** 让执行人分身提议审阅人：静默调用一次，只返回建议文本 */
  suggestTaskReviewer: (roomId: string, proposalId: string) =>
    request<TaskReviewerSuggestion>(
      `/api/rooms/${roomId}/task-proposals/${proposalId}/suggest-reviewer`,
      { method: 'POST' },
    ),
  /** 房间定时任务列表：面板用，默认含停用任务 */
  listRoomTasks: (roomId: string) =>
    request<{ tasks: TaskDto[] }>(`/api/rooms/${roomId}/tasks`),
  /** 手动创建定时任务：提交完整配置 */
  createRoomTask: (roomId: string, body: TaskCreateInput) =>
    request<{ task: TaskDto }>(`/api/rooms/${roomId}/tasks`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /** 单任务运行历史：before 为上一页最后一条运行 id */
  listRoomTaskRuns: (roomId: string, taskId: string, before?: string) => {
    const query = before ? `?before=${encodeURIComponent(before)}` : ''
    return request<{ runs: TaskRunDto[]; nextBefore: string | null }>(
      `/api/rooms/${roomId}/tasks/${taskId}/runs${query}`,
    )
  },
  /** 面板改任务：启停、计划等永久变更直接写入 */
  patchRoomTask: (roomId: string, taskId: string, body: TaskUpdateInput) =>
    request<{ task: TaskDto }>(`/api/rooms/${roomId}/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  /** 立即运行一次：不改 cron 与下次排期 */
  runRoomTask: (roomId: string, taskId: string) =>
    request<{ taskId: string; accepted: true }>(`/api/rooms/${roomId}/tasks/${taskId}/run`, {
      method: 'POST',
    }),
  /** 房主结算待审运行：通过或驳回 */
  reviewRoomTaskRun: (roomId: string, runId: string, decision: TaskRunReview['decision']) =>
    request<{ run: TaskRunDto }>(`/api/rooms/${roomId}/task-runs/${runId}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
  /** 取工作区文档原文：接口返回纯文本而非 JSON 信封 */
  getRoomDocRaw: async (roomId: string, docId: string): Promise<string> => {
    const res = await fetch(`/api/rooms/${roomId}/docs/${docId}/raw`)
    if (!res.ok) throw new ApiError(res.status, 'error.generic')
    return res.text()
  },
  /** 取 XLSX 预览：服务端解析后返回受限行列 */
  getRoomDocSheets: (roomId: string, docId: string) =>
    request<RoomDocSheetPreview>(`/api/rooms/${roomId}/docs/${docId}/sheets`),
  /** 工作区文档原件下载地址，浏览器直接点击即带 cookie 鉴权 */
  roomDocDownloadUrl: (roomId: string, docId: string) =>
    `/api/rooms/${roomId}/docs/${docId}/download`,

  /** 工作区目录树（映射房间工作区，只读也可看） */
  listRoomFiles: (roomId: string) =>
    request<ExplorerTreeResponse>(`/api/rooms/${roomId}/files`),
  createRoomFileDir: (roomId: string, input: ExplorerCreateRequest) =>
    request<ExplorerMutationResponse>(`/api/rooms/${roomId}/files/mkdir`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  createRoomFile: (roomId: string, input: ExplorerCreateRequest) =>
    request<ExplorerMutationResponse>(`/api/rooms/${roomId}/files/create`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  renameRoomFile: (roomId: string, input: ExplorerMoveRequest) =>
    request<ExplorerMutationResponse>(`/api/rooms/${roomId}/files/rename`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  moveRoomFile: (roomId: string, input: ExplorerMoveRequest) =>
    request<ExplorerMutationResponse>(`/api/rooms/${roomId}/files/move`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  copyRoomFile: (roomId: string, input: ExplorerMoveRequest) =>
    request<ExplorerMutationResponse>(`/api/rooms/${roomId}/files/copy`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteRoomFile: (roomId: string, path: string) =>
    request<void>(`/api/rooms/${roomId}/files?path=${encodeURIComponent(path)}`, {
      method: 'DELETE',
    }),
  readRoomFileText: (roomId: string, path: string) =>
    request<ExplorerTextResponse>(
      `/api/rooms/${roomId}/files/text?path=${encodeURIComponent(path)}`,
    ),
  writeRoomFileText: (roomId: string, path: string, content: string) =>
    request<ExplorerMutationResponse>(`/api/rooms/${roomId}/files/text`, {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),
  /** 文件下载地址；inline=1 用于浏览器内预览 */
  roomFileDownloadUrl: (roomId: string, path: string, inline = false) =>
    `/api/rooms/${roomId}/files/download?path=${encodeURIComponent(path)}${inline ? '&inline=1' : ''}`,

  /** 目录选择器：列出服务器机器上的子文件夹（只读） */
  listHostDirs: (path?: string) =>
    request<DirListing>(
      `/api/fs/dirs${path && path.trim().length > 0 ? `?path=${encodeURIComponent(path)}` : ''}`,
    ),
  getVectorIndexStatus: (roomId: string) =>
    request<VectorIndexStatusDto>(`/api/rooms/${roomId}/vector-index`),
  rebuildVectorIndex: (roomId: string) =>
    request<VectorIndexStatusDto>(`/api/rooms/${roomId}/vector-index/rebuild`, {
      method: 'POST',
    }),
  patchRoom: (id: string, input: RoomPatch) =>
    request<RoomDetailDto>(`/api/rooms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  /** 绑定已有项目目录（服务端 realpath 规范化并自动开启 shell） */
  bindRoomWorkspace: (roomId: string, path: string) =>
    request<RoomDetailDto>(`/api/rooms/${roomId}/workspace/bind`, {
      method: 'POST',
      body: JSON.stringify({ path }),
    }),
  /** 解绑项目目录：回到托管工作区，不删除磁盘文件 */
  unbindRoomWorkspace: (roomId: string) =>
    request<RoomDetailDto>(`/api/rooms/${roomId}/workspace/bind`, { method: 'DELETE' }),
  closeRoom: (id: string) =>
    request<RoomDetailDto>(`/api/rooms/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'closed' as const }),
    }),
  setMemberSeat: (
    roomId: string,
    memberId: string,
    seatRole: 'facilitator' | 'clerk' | 'draftsperson' | null,
  ) =>
    request<{ member: RoomMemberDto }>(`/api/rooms/${roomId}/members/${memberId}`, {
      method: 'PATCH',
      body: JSON.stringify({ seatRole }),
    }),
  /** 建房后邀请分身入席（房主）；返回刷新后的完整在席列表 */
  addRoomPersona: (roomId: string, personaId: string) =>
    request<{ members: RoomMemberDto[] }>(`/api/rooms/${roomId}/personas`, {
      method: 'POST',
      body: JSON.stringify({ personaId }),
    }),
  /** 房主移出真人在席成员；服务端撤销其访客会话并关闭连接 */
  kickMember: (roomId: string, memberId: string) =>
    request<{ members: RoomMemberDto[] }>(`/api/rooms/${roomId}/members/${memberId}`, {
      method: 'DELETE',
    }),
  getCloseCriteria: (roomId: string) =>
    request<CloseCriteriaState>(`/api/rooms/${roomId}/close-criteria`),
  /** 房间成本看板：全房累计 + 时间窗聚合 + 预算余量 */
  getRoomUsage: (roomId: string, days?: number) =>
    request<RoomUsageResponse>(
      `/api/rooms/${roomId}/usage${days ? `?days=${days}` : ''}`,
    ),

  listInviteLinks: (roomId: string) =>
    request<InviteLinkList>(`/api/rooms/${roomId}/invite-links`),
  createInviteLink: (roomId: string, input: InviteLinkCreate) =>
    request<InviteLink>(`/api/rooms/${roomId}/invite-links`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  revokeInviteLink: (roomId: string, linkId: string) =>
    request<InviteLink>(`/api/rooms/${roomId}/invite-links/${linkId}`, {
      method: 'DELETE',
    }),

  /** 公开预览：无需会话，仅回房间名与链接可用性 */
  getInvitePreview: (token: string) =>
    request<InvitePreview>(`/api/invite/${encodeURIComponent(token)}`),
  joinInvite: (token: string, input: JoinInviteRequest) =>
    request<JoinInviteResponse>(`/api/invite/${encodeURIComponent(token)}/join`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  listMessages: (roomId: string, before?: string) =>
    request<MessagePage>(
      `/api/rooms/${roomId}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`,
    ),
  /** 房间内全文搜索：结果按相关度排序 */
  searchMessages: (roomId: string, q: string, limit?: number) =>
    request<MessageSearchResponse>(
      `/api/rooms/${roomId}/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`,
    ),
  /** 命中消息的上下文窗口，用于补齐时间线 */
  getMessageContext: (roomId: string, messageId: string) =>
    request<MessageContextResponse>(
      `/api/rooms/${roomId}/messages/${messageId}/context`,
    ),
  postMessage: (
    roomId: string,
    input: {
      text: string
      refs?: string[]
      /** 本条消息附带的工作区文档 id，服务端会补成资料引用 */
      attachmentDocIds?: string[]
      threadRootId?: string | null
      replyToId?: string | null
      mentionPersonaIds?: string[]
      /** 本条消息附带的聊天图片 asset id；最多 3 张 */
      imageAssetIds?: string[]
      /** 本条消息附带的语音 asset id（先经 uploadAudio 上传）；转写稿放在 text */
      attachmentAssetIds?: string[]
    },
  ) =>
    request<MessageDto>(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        text: input.text,
        ...(input.refs?.length || input.attachmentDocIds?.length
          ? {
              refs: [
                ...(input.refs ?? []).map((messageId) => ({ messageId })),
                ...(input.attachmentDocIds ?? []).map((docId) => ({ docId })),
              ],
            }
          : {}),
        ...(input.threadRootId !== undefined ? { threadRootId: input.threadRootId } : {}),
        ...(input.replyToId !== undefined ? { replyToId: input.replyToId } : {}),
        ...(input.mentionPersonaIds?.length
          ? { mentionPersonaIds: input.mentionPersonaIds }
          : {}),
        ...(input.imageAssetIds?.length ? { imageAssetIds: input.imageAssetIds } : {}),
        ...(input.attachmentAssetIds?.length
          ? { attachmentAssetIds: input.attachmentAssetIds }
          : {}),
      }),
    }),
  /** 上传一段语音；配置了默认 ASR 时返回转写稿，失败只带 asrErrorKey */
  uploadAudio: (roomId: string, file: Blob) => {
    const form = new FormData()
    form.append('file', file, 'voice.webm')
    return request<MediaUploadResult>(`/api/rooms/${roomId}/media`, {
      method: 'POST',
      body: form,
    })
  },
  /** 上传一段视频（不做转写）；返回的 assetId 随消息的附件一起提交 */
  uploadVideo: (roomId: string, file: Blob, fileName = 'video.mp4') => {
    const form = new FormData()
    form.append('file', file, fileName)
    return request<MediaUploadResult>(`/api/rooms/${roomId}/media`, {
      method: 'POST',
      body: form,
    })
  },
  /** 音色试听：直接拿音频字节，用 objectURL 播放，不产生资产 */
  previewVoice: async (voice: string): Promise<Blob> => {
    const res = await fetch('/api/voice-preview', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ voice }),
    })
    if (!res.ok) {
      let messageKey = 'error.generic'
      try {
        const body = (await res.json()) as { error?: { messageKey?: string } }
        if (body?.error?.messageKey) messageKey = body.error.messageKey
      } catch {
        // 非 JSON 错误体沿用通用文案
      }
      throw new ApiError(res.status, messageKey)
    }
    return await res.blob()
  },
  /** 朗读一条消息（流式）：可直接作为 <audio src>，边合成边播 */
  speechStreamUrl: (roomId: string, messageId: string) =>
    `/api/rooms/${roomId}/messages/${messageId}/speech/stream`,
  /** 朗读一条消息：返回已落盘的派生音频资产 id（非流式，保留给后台任务用） */
  speakMessage: (roomId: string, messageId: string) =>
    request<{ assetId: string; mime: string; size: number }>(
      `/api/rooms/${roomId}/messages/${messageId}/speech`,
      { method: 'POST' },
    ),
  pinMessage: (roomId: string, messageId: string, pinned: boolean) =>
    request<MessageDto>(`/api/rooms/${roomId}/messages/${messageId}/pin`, {
      method: 'POST',
      body: JSON.stringify({ pinned }),
    }),
  /** 旁观批注：仅议事模式；返回落库后的批注消息 */
  postComment: (roomId: string, text: string) =>
    request<MessageDto>(`/api/rooms/${roomId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  getThread: (roomId: string, rootId: string) =>
    request<ThreadResponse>(`/api/rooms/${roomId}/threads/${encodeURIComponent(rootId)}`),
  invoke: (roomId: string, input: InvokeRequest) =>
    request<InvokeAccepted>(`/api/rooms/${roomId}/invoke`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  abort: (roomId: string, invokeId?: string) =>
    request<{ aborted: string[] }>(`/api/rooms/${roomId}/abort`, {
      method: 'POST',
      body: JSON.stringify(invokeId ? { invokeId } : {}),
    }),

  listBoard: (roomId: string) =>
    request<{ items: BoardItemDto[] }>(`/api/rooms/${roomId}/board`),
  createBoardItem: (roomId: string, input: BoardCreateRequest) =>
    request<BoardItemDto>(`/api/rooms/${roomId}/board`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  patchBoardItem: (roomId: string, itemId: string, patch: BoardPatchRequest) =>
    request<BoardItemDto>(`/api/rooms/${roomId}/board/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getSummary: (roomId: string) =>
    request<SummaryCurrentResponse>(`/api/rooms/${roomId}/summary`),
  editSummary: (roomId: string, input: SummaryManualEditRequest) =>
    request<SummaryVersionDto>(`/api/rooms/${roomId}/summary`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  refreshSummary: (roomId: string) =>
    request<SummaryVersionDto | { kind: 'already_running' }>(`/api/rooms/${roomId}/summary/refresh`, { method: 'POST' }),

  listDecisions: (roomId: string) =>
    request<DecisionListResponse>(`/api/rooms/${roomId}/decisions`),
  draftDecision: (roomId: string) =>
    request<DecisionDto>(`/api/rooms/${roomId}/decisions/draft`, { method: 'POST' }),
  objectDecision: (roomId: string, decisionId: string, input: DecisionObjectionRequest) =>
    request<DecisionDto>(`/api/rooms/${roomId}/decisions/${decisionId}/objections`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  signDecision: (roomId: string, decisionId: string) =>
    request<DecisionDto>(`/api/rooms/${roomId}/decisions/${decisionId}/sign`, {
      method: 'POST',
    }),
}
