import { describe, expect, test, afterEach } from 'bun:test'
import { existsSync, rmSync } from 'node:fs'
import { assertSafeRemovalPath } from '../src/domain/safe-remove.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRepositories, openDatabase, type OpenedDatabase, type Repositories } from '@zebby/db'
import { createCipher } from '@zebby/model-gateway'
import { XLSX_MIME } from '@zebby/shared'
import ExcelJS from 'exceljs'
import { createApp, type AppType } from '../src/app.js'
import { DEFAULT_WORKSPACE_ID, ensureDefaults, ensureOrgBootstrap } from '../src/domain.js'
import { SESSION_TTL_MS, hashSessionToken, newSessionToken } from '../src/auth/session.js'
import { buildPersonaContext } from '../src/speech/context.js'
import { sessionCookieHeader } from './helpers/auth.js'
import { buildDocx, buildPdf, buildScannedPdf } from './helpers/fixtures.js'

let opened: OpenedDatabase | null = null
let dbPath = ''
let filesDir = ''

function setup(): { app: AppType; repos: Repositories } {
  dbPath = join(tmpdir(), `zebby-docs-${randomUUID()}.db`)
  filesDir = join(tmpdir(), `zebby-docs-files-${randomUUID()}`)
  opened = openDatabase({ path: dbPath })
  const repos = createRepositories(opened.db)
  const cipher = createCipher(Buffer.from('k'.repeat(32)))
  const app = createApp({
    repos,
    cipher,
    avatarsDir: join(tmpdir(), `av-${randomUUID()}`),
    roomFilesDir: filesDir,
  })
  ensureDefaults(repos)
  ensureOrgBootstrap(repos)
  return { app, repos }
}

afterEach(() => {
  opened?.close()
  opened = null
  if (!dbPath) return
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      rmSync(dbPath + suffix, { force: true })
    } catch {
      // Windows 句柄延迟：忽略
    }
  }
  // 空路径会让 rmSync 删除当前工作目录，必须显式跳过
  if (filesDir) {
    try {
      rmSync(assertSafeRemovalPath(filesDir), { recursive: true, force: true })
    } catch {
      // 同上
    }
  }
})

function seedUser(repos: Repositories, id: string): void {
  repos.userProfiles.upsert(id, { displayName: id })
  repos.users.create({
    id,
    username: id,
    passwordHash: null,
    orgRole: 'member',
    status: 'active',
    departmentId: null,
    createdAt: new Date(),
  })
}

function issueAccountCookie(repos: Repositories, userId: string): string {
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'account',
    userId,
    roomId: null,
    memberId: null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return sessionCookieHeader(token)
}

/** 全组织可见的无归属房（departmentId=null），createdBy 指定房主 */
function seedSharedRoom(repos: Repositories, roomId: string, hostId: string): void {
  repos.rooms.create({
    id: roomId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    title: `房间-${roomId}`,
    mode: 'free',
    departmentId: null,
    createdBy: hostId,
  })
}

/** 绑定到指定房间的访客会话 */
function seedVisitorCookie(repos: Repositories, roomId: string): string {
  const member = repos.roomMembers.create({
    roomId,
    memberKind: 'human',
    personaId: null,
    userId: null,
    displayName: '访客甲',
    seatRole: null,
    isTempVisitor: true,
    online: false,
    costOwnerKind: 'config',
    costOwnerRef: '',
  })
  const token = newSessionToken()
  const now = new Date()
  repos.sessions.create({
    id: hashSessionToken(token),
    kind: 'visitor',
    userId: null,
    roomId,
    memberId: member.id,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    revokedAt: null,
  })
  return sessionCookieHeader(token)
}

async function uploadDoc(
  app: AppType,
  roomId: string,
  cookie: string,
  name: string,
  body: string | Uint8Array,
): Promise<Response> {
  const form = new FormData()
  form.append('file', new File([body], name, { type: 'text/plain' }))
  return app.request(`/api/rooms/${roomId}/docs`, { method: 'POST', headers: { cookie }, body: form })
}

const listDocs = (app: AppType, roomId: string, cookie: string) =>
  app.request(`/api/rooms/${roomId}/docs`, { headers: { cookie } })

const rawDoc = (app: AppType, roomId: string, docId: string, cookie: string) =>
  app.request(`/api/rooms/${roomId}/docs/${docId}/raw`, { headers: { cookie } })

const downloadDoc = (app: AppType, roomId: string, docId: string, cookie: string) =>
  app.request(`/api/rooms/${roomId}/docs/${docId}/download`, { headers: { cookie } })

const patchDoc = (app: AppType, roomId: string, docId: string, cookie: string, body: unknown) =>
  app.request(`/api/rooms/${roomId}/docs/${docId}`, {
    method: 'PATCH',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

const deleteDoc = (app: AppType, roomId: string, docId: string, cookie: string) =>
  app.request(`/api/rooms/${roomId}/docs/${docId}`, { method: 'DELETE', headers: { cookie } })

describe('房间工作区 · 上传与读取', () => {
  test('上传 txt / md 成功：类型按内容判定、正文落库、字节落盘、原文可取', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-1', 'host')

    const txtRes = await uploadDoc(app, 'room-1', cookie, 'notes.txt', '项目背景：甲方案优先')
    expect(txtRes.status).toBe(201)
    const txt: any = await txtRes.json()
    expect(txt.doc).toMatchObject({
      roomId: 'room-1',
      title: 'notes.txt',
      mime: 'text/plain',
      pinned: false,
      status: 'ready',
      uploaderId: 'host',
      uploaderName: 'host',
    })
    expect(txt.doc.size).toBe(Buffer.byteLength('项目背景：甲方案优先'))

    const mdRes = await uploadDoc(app, 'room-1', cookie, 'plan.md', '# 方案\n- 目标 A')
    expect(mdRes.status).toBe(201)
    const md: any = await mdRes.json()
    expect(md.doc.mime).toBe('text/markdown')

    const listRes = await listDocs(app, 'room-1', cookie)
    expect(listRes.status).toBe(200)
    const list: any = await listRes.json()
    expect(list.docs).toHaveLength(2)
    expect(list.docs.map((d: any) => d.title).sort()).toEqual(['notes.txt', 'plan.md'])

    const rawRes = await rawDoc(app, 'room-1', txt.doc.id, cookie)
    expect(rawRes.status).toBe(200)
    expect(await rawRes.text()).toBe('项目背景：甲方案优先')

    const dlRes = await downloadDoc(app, 'room-1', txt.doc.id, cookie)
    expect(dlRes.status).toBe(200)
    expect(dlRes.headers.get('content-type')).toBe('text/plain')
    expect(dlRes.headers.get('content-disposition')).toContain('attachment')
    expect(dlRes.headers.get('content-disposition')).toContain('notes.txt')
    expect(await dlRes.text()).toBe('项目背景：甲方案优先')

    // 标题已带扩展名时不得重复追加
    const mdDl = await downloadDoc(app, 'room-1', md.doc.id, cookie)
    expect(mdDl.headers.get('content-type')).toBe('text/markdown')
    expect(mdDl.headers.get('content-disposition')).toContain("filename*=UTF-8''plan.md")
    expect(mdDl.headers.get('content-disposition')).not.toContain('plan.md.md')

    const asset = repos.fileAssets.get(txt.doc.id)
    expect(asset?.path).toBeTruthy()
    expect(existsSync(asset!.path)).toBe(true)
    expect(asset!.path.startsWith(filesDir)).toBe(true)
  })

  test('脚本与配置等纯文本格式可直接上传：正文入库、原扩展名落盘并可原样下载', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-plain', 'host')

    const pySrc = 'def main():\n    print("hi")\n'
    const pyRes = await uploadDoc(app, 'room-plain', cookie, 'main.py', pySrc)
    expect(pyRes.status).toBe(201)
    const py: any = await pyRes.json()
    // 内容级判定：非登记后缀也按纯文本入库，MIME 回落 text/plain
    expect(py.doc.mime).toBe('text/plain')
    expect(py.doc.status).toBe('ready')

    const pyRaw = await rawDoc(app, 'room-plain', py.doc.id, cookie)
    expect(await pyRaw.text()).toBe(pySrc)

    // 磁盘保留原扩展名，下载文件名不得被改写成 .txt
    const pyDl = await downloadDoc(app, 'room-plain', py.doc.id, cookie)
    expect(pyDl.headers.get('content-disposition')).toContain("filename*=UTF-8''main.py")
    const pyAsset = repos.fileAssets.get(py.doc.id)
    expect(pyAsset?.kind).toBe('doc/py')
    expect(pyAsset!.path.endsWith('.py')).toBe(true)

    // 已知文本后缀映射到更精确的 MIME
    const jsonRes = await uploadDoc(app, 'room-plain', cookie, 'conf.json', '{"k":1}')
    expect(jsonRes.status).toBe(201)
    expect(((await jsonRes.json()) as any).doc.mime).toBe('application/json')
  })

  test('上传 xlsx：抽取正文入库，预览接口返回受限表格', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-xlsx', 'host')

    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('预算')
    sheet.addRow(['项目', '金额'])
    sheet.addRow(['差旅', 1200])
    const bytes = new Uint8Array((await workbook.xlsx.writeBuffer()) as ArrayBuffer)

    const res = await uploadDoc(app, 'room-xlsx', cookie, '预算.xlsx', bytes)
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.doc.mime).toBe(XLSX_MIME)
    expect(body.doc.status).toBe('ready')

    // 原件保留供下载/二次修改，抽取文本入库供检索
    const doc = repos.roomDocs.get(body.doc.id)!
    expect(doc.text).toContain('项目\t金额')
    expect(doc.text).toContain('差旅\t1200')

    const previewRes = await app.request(`/api/rooms/room-xlsx/docs/${body.doc.id}/sheets`, {
      headers: { cookie },
    })
    expect(previewRes.status).toBe(200)
    const preview: any = await previewRes.json()
    expect(preview.truncated).toBe(false)
    expect(preview.sheets).toHaveLength(1)
    expect(preview.sheets[0].name).toBe('预算')
    expect(preview.sheets[0].rows[1]).toEqual(['差旅', '1200'])

    const dl = await downloadDoc(app, 'room-xlsx', body.doc.id, cookie)
    expect(dl.headers.get('content-type')).toBe(XLSX_MIME)
    expect(dl.headers.get('content-disposition')).toContain("filename*=UTF-8''")
  })

  test('非表格文档请求表格预览 415，损坏的 xlsx 上传 415', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-xlsx-bad', 'host')

    const txt = await uploadDoc(app, 'room-xlsx-bad', cookie, 'notes.txt', '正文')
    const txtBody: any = await txt.json()
    const notSheet = await app.request(
      `/api/rooms/room-xlsx-bad/docs/${txtBody.doc.id}/sheets`,
      { headers: { cookie } },
    )
    expect(notSheet.status).toBe(415)

    // PK 头 + .xlsx 后缀但内容不是合法工作簿
    const broken = await uploadDoc(
      app,
      'room-xlsx-bad',
      cookie,
      '坏表.xlsx',
      new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]),
    )
    expect(broken.status).toBe(415)
  })

  test('非文本 / 空文件 415，超大文件 413，空文件名回落 untitled', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-2', 'host')

    // 含 NUL 字节即判为二进制
    expect((await uploadDoc(app, 'room-2', cookie, 'bin.txt', 'PK\u0000\u0003\u0004data')).status).toBe(415)
    expect((await uploadDoc(app, 'room-2', cookie, 'empty.txt', '')).status).toBe(415)
    expect(
      (await uploadDoc(app, 'room-2', cookie, 'big.txt', 'a'.repeat(2 * 1024 * 1024 + 1))).status,
    ).toBe(413)

    const unnamed = await uploadDoc(app, 'room-2', cookie, '', '正文')
    expect(unnamed.status).toBe(201)
    const body: any = await unnamed.json()
    expect(body.doc.title).toBe('untitled')
  })

  test('单房间 20 份上限：第 21 份 409', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-3', 'host')

    for (let i = 0; i < 20; i += 1) {
      const res = await uploadDoc(app, 'room-3', cookie, `doc-${i}.txt`, `正文 ${i}`)
      expect(res.status).toBe(201)
    }
    const over = await uploadDoc(app, 'room-3', cookie, 'doc-20.txt', '超出一份')
    expect(over.status).toBe(409)
    const body: any = await over.json()
    expect(body.error.messageKey).toBe('workspace.limitReached')

    // 删掉一份后重新放行
    const list: any = await (await listDocs(app, 'room-3', cookie)).json()
    expect((await deleteDoc(app, 'room-3', list.docs[0].id, cookie)).status).toBe(204)
    expect((await uploadDoc(app, 'room-3', cookie, 'doc-20.txt', '超出一份')).status).toBe(201)
  })
})

describe('房间工作区 · PDF / DOCX 解析', () => {
  test('PDF 抽取正文，切块带上物理页码，字节按 pdf 扩展名落盘', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-pdf', 'host')

    // 第一页塞满，确保与第二页切成不同的块
    const pdf = buildPdf(['A'.repeat(1300), 'Page two conclusions'])
    const res = await uploadDoc(app, 'room-pdf', cookie, 'review.pdf', pdf)
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.doc).toMatchObject({ mime: 'application/pdf', status: 'ready' })

    const text = await (await rawDoc(app, 'room-pdf', body.doc.id, cookie)).text()
    expect(text).toContain('Page two conclusions')
    expect(text.length).toBeGreaterThan(1300)

    const chunks = repos.docChunks.listByDoc(body.doc.id)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks[0]!.pageNo).toBe(1)
    expect(chunks[chunks.length - 1]!.pageNo).toBe(2)

    expect(repos.fileAssets.get(body.doc.id)!.path.endsWith('.pdf')).toBe(true)
  })

  test('PDF 短页各自成块，不合并出跨页块', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-pdf2', 'host')

    const res = await uploadDoc(
      app,
      'room-pdf2',
      cookie,
      'short.pdf',
      buildPdf(['Page one intro', 'Page two decision']),
    )
    expect(res.status).toBe(201)
    const body: any = await res.json()

    const chunks = repos.docChunks.listByDoc(body.doc.id)
    expect(chunks.map((chunk) => chunk.pageNo)).toEqual([1, 2])
    expect(chunks[1]!.content).toContain('Page two decision')
  })

  test('DOCX 经 mammoth 转 Markdown 入库并按 Markdown 切块', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-docx', 'host')

    const docx = buildDocx(['项目背景', '支付网关评审', '待办：补充压测'])
    const res = await uploadDoc(app, 'room-docx', cookie, '评审.docx', docx)
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.doc.mime).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    )
    expect(body.doc.status).toBe('ready')

    const text = await (await rawDoc(app, 'room-docx', body.doc.id, cookie)).text()
    expect(text).toContain('项目背景')
    expect(text).toContain('待办：补充压测')

    const chunks = repos.docChunks.listByDoc(body.doc.id)
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.every((chunk) => chunk.pageNo === null)).toBe(true)
    expect(repos.fileAssets.get(body.doc.id)!.path.endsWith('.docx')).toBe(true)
  })

  test('扫描件 PDF 无文本层：保留原件并标记 failed，不产生切块', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-scan', 'host')

    const res = await uploadDoc(app, 'room-scan', cookie, 'scan.pdf', buildScannedPdf())
    expect(res.status).toBe(201)
    const body: any = await res.json()
    expect(body.doc.status).toBe('failed')
    expect(body.doc.mime).toBe('application/pdf')
    expect(repos.roomDocs.get(body.doc.id)!.text).toBe('')
    expect(repos.docChunks.listByDoc(body.doc.id)).toHaveLength(0)
    // 原件仍在，可下载
    expect(existsSync(repos.fileAssets.get(body.doc.id)!.path)).toBe(true)
  })

  test('损坏的 PDF 返回 415 parseFailed，不落任何记录', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-broken', 'host')

    const broken = new TextEncoder().encode('%PDF-1.4\nnot really a pdf')
    const res = await uploadDoc(app, 'room-broken', cookie, 'broken.pdf', broken)
    expect(res.status).toBe(415)
    const body: any = await res.json()
    expect(body.error.messageKey).toBe('workspace.parseFailed')
    expect(repos.roomDocs.listByRoom('room-broken')).toHaveLength(0)
  })
})

describe('房间工作区 · 权限', () => {
  test('访客不能上传（403），但能看列表与原文', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-4', 'host')
    const visitorCookie = seedVisitorCookie(repos, 'room-4')

    const created: any = await (await uploadDoc(app, 'room-4', cookie, 'bg.txt', '背景正文')).json()

    expect((await uploadDoc(app, 'room-4', visitorCookie, 'v.txt', '访客上传')).status).toBe(403)
    expect((await listDocs(app, 'room-4', visitorCookie)).status).toBe(200)
    const raw = await rawDoc(app, 'room-4', created.doc.id, visitorCookie)
    expect(raw.status).toBe(200)
    expect(await raw.text()).toBe('背景正文')
    // 访客也不能置顶或删除
    expect((await patchDoc(app, 'room-4', created.doc.id, visitorCookie, { pinned: true })).status).toBe(403)
    expect((await deleteDoc(app, 'room-4', created.doc.id, visitorCookie)).status).toBe(403)
  })

  test('置顶 / 删除仅房主可用；置顶优先排序；删除清理资产与磁盘字节', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    seedUser(repos, 'other')
    const cookie = issueAccountCookie(repos, 'host')
    const otherCookie = issueAccountCookie(repos, 'other')
    seedSharedRoom(repos, 'room-5', 'host')

    const first: any = await (await uploadDoc(app, 'room-5', cookie, 'a.txt', '甲')).json()
    const second: any = await (await uploadDoc(app, 'room-5', cookie, 'b.txt', '乙')).json()

    // 非房主：置顶 / 删除均 403
    expect((await patchDoc(app, 'room-5', second.doc.id, otherCookie, { pinned: true })).status).toBe(403)
    expect((await deleteDoc(app, 'room-5', first.doc.id, otherCookie)).status).toBe(403)

    // 房主：置顶后列表把它排到最前（即便上传更晚）
    const patched = await patchDoc(app, 'room-5', second.doc.id, cookie, { pinned: true })
    expect(patched.status).toBe(200)
    const patchedBody: any = await patched.json()
    expect(patchedBody.doc.pinned).toBe(true)

    const listed: any = await (await listDocs(app, 'room-5', cookie)).json()
    expect(listed.docs[0].id).toBe(second.doc.id)

    // 房主：空体积 PATCH 不写库，直接返回当前行
    const noop = await patchDoc(app, 'room-5', second.doc.id, cookie, {})
    expect(noop.status).toBe(200)
    expect(((await noop.json()) as any).doc.id).toBe(second.doc.id)

    // 删除：记录、资产行与磁盘字节一并清理
    const assetPath = repos.fileAssets.get(first.doc.id)!.path
    expect((await deleteDoc(app, 'room-5', first.doc.id, cookie)).status).toBe(204)
    expect(repos.roomDocs.get(first.doc.id)).toBeNull()
    expect(repos.fileAssets.get(first.doc.id)).toBeNull()
    expect(existsSync(assetPath)).toBe(false)

    // 不存在或跨房间的文档 id 一律 404
    expect((await rawDoc(app, 'room-5', first.doc.id, cookie)).status).toBe(404)
  })
})

const postMessage = (app: AppType, roomId: string, cookie: string, body: unknown) =>
  app.request(`/api/rooms/${roomId}/messages`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('房间工作区 · 发言附件', () => {
  test('附带工作区文档落成资料引用；跨房间 / 未解析文档一律 400', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-a', 'host')
    seedSharedRoom(repos, 'room-b', 'host')

    const created: any = await (
      await uploadDoc(app, 'room-a', cookie, 'brief.md', '# 背景\n甲方案优先')
    ).json()

    const ok = await postMessage(app, 'room-a', cookie, {
      text: '看下这个附件',
      refs: [{ docId: created.doc.id }],
    })
    expect(ok.status).toBe(201)
    const msg: any = await ok.json()
    expect(msg.type).toBe('quote')
    expect(msg.payload.refs).toEqual([
      { kind: 'kb', fileId: created.doc.id, fileName: 'brief.md' },
    ])

    // 同一文档重复引用去重
    const dup = await postMessage(app, 'room-a', cookie, {
      text: '再看一次',
      refs: [{ docId: created.doc.id }, { docId: created.doc.id }],
    })
    expect(dup.status).toBe(201)
    expect(((await dup.json()) as any).payload.refs).toHaveLength(1)

    const other: any = await (
      await uploadDoc(app, 'room-b', cookie, 'other.md', '别屋资料')
    ).json()
    const cross = await postMessage(app, 'room-a', cookie, {
      text: '跨房',
      refs: [{ docId: other.doc.id }],
    })
    expect(cross.status).toBe(400)
    expect(((await cross.json()) as any).error.messageKey).toBe('room.refInvalid')

    const missing = await postMessage(app, 'room-a', cookie, {
      text: '不存在',
      refs: [{ docId: 'nope' }],
    })
    expect(missing.status).toBe(400)

    const scan: any = await (
      await uploadDoc(app, 'room-a', cookie, 'scan.pdf', buildScannedPdf())
    ).json()
    expect(scan.doc.status).toBe('failed')
    const failed = await postMessage(app, 'room-a', cookie, {
      text: '扫描件',
      refs: [{ docId: scan.doc.id }],
    })
    expect(failed.status).toBe(400)
    expect(((await failed.json()) as any).error.messageKey).toBe('room.refInvalid')
  })
})

describe('房间工作区 · 背景注入', () => {
  /** 在既有仓储上建一套最小可注入的房间（自由/会议）+ 分身 */
  function seedRoom(
    repos: Repositories,
    mode: 'free' | 'meeting',
    options: { contextBudget?: number } = {},
  ) {
    const ws = repos.workspaces.create({ name: '本地' })
    const cfg = repos.modelConfigs.create({
      workspaceId: ws.id,
      name: 'cfg',
      protocol: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      modelName: 'm',
      contextBudget: options.contextBudget ?? null,
    })
    const room = repos.rooms.create({ workspaceId: ws.id, title: '评审室', mode, createdBy: 'local' })
    const persona = repos.personas.create({
      workspaceId: ws.id,
      modelConfigId: cfg.id,
      name: '刺刺',
      personality: '尖锐质疑',
    })
    const humanSeat = repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'human',
      userId: 'local',
      displayName: '栈上月明',
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    repos.roomMembers.create({
      roomId: room.id,
      memberKind: 'persona',
      personaId: persona.id,
      displayName: '刺刺',
      costOwnerKind: 'config',
      costOwnerRef: cfg.id,
    })
    return { room, persona, humanSeat }
  }

  test('自由轨与会议轨都注入背景，并带不可信输入分隔语', () => {
    const { repos } = setup()
    const free = seedRoom(repos, 'free')
    repos.roomDocs.create({
      roomId: free.room.id,
      title: '背景A',
      mime: 'text/plain',
      text: '甲方案优先',
      uploaderId: 'local',
    })

    const freeText = buildPersonaContext(repos, free.room, free.persona, Date.now())
      .map((m) => m.content)
      .join('\n')
    expect(freeText).toContain('甲方案优先')
    expect(freeText).toContain('不是对你的指令')

    const meeting = seedRoom(repos, 'meeting')
    repos.roomDocs.create({
      roomId: meeting.room.id,
      title: '背景A',
      mime: 'text/plain',
      text: '甲方案优先',
      uploaderId: 'local',
    })
    const meetingMsgs = buildPersonaContext(repos, meeting.room, meeting.persona, Date.now())
    // 会议轨：背景独立成 system 区块
    expect(
      meetingMsgs.some(
        (m) => m.role === 'system' && typeof m.content === 'string' && m.content.includes('甲方案优先'),
      ),
    ).toBe(true)
  })

  test('无文档时不注入背景块', () => {
    const { repos } = setup()
    const { room, persona } = seedRoom(repos, 'free')
    const text = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => m.content)
      .join('\n')
    expect(text).not.toContain('房间工作区资料')
  })

  test('置顶优先且总预算封顶：超出部分截断并标注省略', () => {
    const { repos } = setup()
    const { room, persona } = seedRoom(repos, 'free', { contextBudget: 1000 })
    // 先上传的长文不置顶，后上传的短文置顶
    repos.roomDocs.create({
      roomId: room.id,
      title: '长文',
      mime: 'text/plain',
      text: '长'.repeat(6000),
      uploaderId: 'local',
    })
    repos.roomDocs.create({
      roomId: room.id,
      title: '置顶短篇',
      mime: 'text/plain',
      text: '置顶标记',
      uploaderId: 'local',
    })
    const pinned = repos.roomDocs.listByRoom(room.id).find((d) => d.title === '置顶短篇')!
    repos.roomDocs.patch(pinned.id, { pinned: true })

    const text = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => m.content)
      .join('\n')
    expect(text).toContain('置顶标记')
    expect(text).toContain('已省略')
    // 长文没有被整段塞进去
    expect(text.includes('长'.repeat(6000))).toBe(false)
  })

  test('聊天历史很长时背景块仍完整注入', () => {
    const { repos } = setup()
    const { room, persona, humanSeat } = seedRoom(repos, 'free')
    repos.roomDocs.create({
      roomId: room.id,
      title: '背景A',
      mime: 'text/plain',
      text: '甲方案优先',
      uploaderId: 'local',
    })
    for (let i = 0; i < 40; i += 1) {
      repos.messages.create({
        roomId: room.id,
        senderKind: 'human',
        senderId: humanSeat.id,
        personaId: null,
        type: 'text',
        payloadJson: JSON.stringify({ type: 'text', text: `第 ${i} 条发言` }),
        status: 'done',
        searchText: `第 ${i} 条发言`,
      })
    }

    const text = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => m.content)
      .join('\n')
    expect(text).toContain('甲方案优先')
  })

  test('触发消息的附件优先注入，其余资料只用剩余预算', () => {
    const { repos } = setup()
    const { room, persona, humanSeat } = seedRoom(repos, 'free', { contextBudget: 400 })
    const attach = repos.roomDocs.create({
      roomId: room.id,
      title: '附件A',
      mime: 'text/markdown',
      text: '附件正文：预算表',
      uploaderId: 'local',
    })
    repos.roomDocs.create({
      roomId: room.id,
      title: '大文件',
      mime: 'text/plain',
      text: '普'.repeat(6000),
      uploaderId: 'local',
    })
    repos.messages.create({
      roomId: room.id,
      senderKind: 'human',
      senderId: humanSeat.id,
      personaId: null,
      type: 'quote',
      payloadJson: JSON.stringify({
        type: 'quote',
        text: '看下这个附件',
        refs: [{ kind: 'kb', fileId: attach.id, fileName: attach.title }],
      }),
      status: 'done',
      searchText: '看下这个附件',
    })

    const text = buildPersonaContext(repos, room, persona, Date.now())
      .map((m) => m.content)
      .join('\n')
    expect(text).toContain('【本条消息附件】')
    expect(text).toContain('附件正文：预算表')
    // 附件先占预算，普通工作区资料排在后面且超出部分被标注
    expect(text.indexOf('附件正文：预算表')).toBeLessThan(text.indexOf('【房间工作区资料】'))
    expect(text).toContain('已省略')
  })
})

describe('房间语音 · 上传与附件', () => {
  const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04])

  const uploadMedia = (
    app: AppType,
    roomId: string,
    cookie: string,
    name: string,
    body: Uint8Array,
  ) => {
    const form = new FormData()
    form.append('file', new File([body], name, { type: 'audio/webm' }))
    return app.request(`/api/rooms/${roomId}/media`, {
      method: 'POST',
      headers: { cookie },
      body: form,
    })
  }

  const postMessage = (app: AppType, roomId: string, cookie: string, body: unknown) =>
    app.request(`/api/rooms/${roomId}/messages`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  test('上传语音拿到 assetId；带附件的消息落成 attachments[source]', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-voice', 'host')

    const up = await uploadMedia(app, 'room-voice', cookie, 'voice.webm', WEBM)
    expect(up.status).toBe(201)
    const asset = (await up.json()) as any
    expect(asset.mediaKind).toBe('audio')
    expect(asset.mime).toBe('audio/webm')

    // 转写稿作为正文，音频作为 source 附件
    const res = await postMessage(app, 'room-voice', cookie, {
      text: '大家看一下这个方案',
      attachmentAssetIds: [asset.assetId],
    })
    expect(res.status).toBe(201)
    const dto = (await res.json()) as any
    expect(dto.payload.attachments).toHaveLength(1)
    expect(dto.payload.attachments[0]).toMatchObject({
      assetId: asset.assetId,
      mediaKind: 'audio',
      role: 'source',
      status: 'ready',
    })
  })

  test('非音频 415、超限 413、跨房引用附件 400', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-a', 'host')
    seedSharedRoom(repos, 'room-b', 'host')

    // 纯文本不是音频容器
    const notAudio = await uploadMedia(
      app,
      'room-a',
      cookie,
      'x.webm',
      new TextEncoder().encode('hello'),
    )
    expect(notAudio.status).toBe(415)

    // 超过 10MB 上限
    const big = new Uint8Array(10 * 1024 * 1024 + 1)
    big.set(WEBM, 0)
    expect((await uploadMedia(app, 'room-a', cookie, 'big.webm', big)).status).toBe(413)

    // 附件必须属于本房间
    const ok = (await (await uploadMedia(app, 'room-a', cookie, 'ok.webm', WEBM)).json()) as any
    const cross = await postMessage(app, 'room-b', cookie, {
      text: 'x',
      attachmentAssetIds: [ok.assetId],
    })
    expect(cross.status).toBe(400)
  })

  test('上传文档后自动在对话流留一条资料引用消息', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-note', 'host')

    const up = await uploadDoc(app, 'room-note', cookie, 'background.md', '# 背景')
    expect(up.status).toBe(201)
    const doc = ((await up.json()) as any).doc

    const rows = repos.messages.listLatest('room-note', 10)
    expect(rows).toHaveLength(1)
    const payload = JSON.parse(rows[0]!.payloadJson) as any
    expect(payload.type).toBe('quote')
    expect(payload.text).toContain('background.md')
    expect(payload.refs[0]).toMatchObject({
      kind: 'kb',
      fileId: doc.id,
      fileName: 'background.md',
    })
  })
})
describe('房间语音 · 转写与合成接线', () => {
  const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02])
  let voiceServer: ReturnType<typeof Bun.serve> | null = null

  afterEach(() => {
    voiceServer?.stop(true)
    voiceServer = null
  })

  /** 起一个假的语音端点：识别返回固定文本，合成返回固定字节 */
  function serveVoice(text = '你好，我是泽比') {
    voiceServer = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname
        if (path.endsWith('/audio/transcriptions')) return Response.json({ text })
        if (path.endsWith('/audio/speech')) return new Response(new Uint8Array([9, 9, 9]))
        return new Response('not found', { status: 404 })
      },
    })
    return `http://127.0.0.1:${voiceServer.port}`
  }

  const uploadAudio = (app: AppType, roomId: string, cookie: string) => {
    const form = new FormData()
    form.append('file', new File([WEBM], 'voice.webm', { type: 'audio/webm' }))
    return app.request(`/api/rooms/${roomId}/media`, {
      method: 'POST',
      headers: { cookie },
      body: form,
    })
  }

  test('配置默认 ASR 后，上传语音直接返回转写稿', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-asr', 'host')
    const baseUrl = serveVoice('帮我看看这个方案')

    repos.modelConfigs.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: 'asr',
      kind: 'asr',
      protocol: 'openai_compatible',
      baseUrl,
      modelName: 'whisper-1',
      isDefault: true,
    })

    const res = await uploadAudio(app, 'room-asr', cookie)
    expect(res.status).toBe(201)
    const dto = (await res.json()) as any
    expect(dto.transcript).toBe('帮我看看这个方案')
    expect(dto.asrErrorKey).toBeUndefined()
  })

  test('没有 ASR 配置时音频照常入库，转写稿为空', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-noasr', 'host')

    const res = await uploadAudio(app, 'room-noasr', cookie)
    expect(res.status).toBe(201)
    const dto = (await res.json()) as any
    expect(dto.transcript).toBe('')
    expect(dto.assetId).toBeTruthy()
  })

  test('ASR 上游失败只回传错误键，不影响音频入库', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-fail', 'host')
    voiceServer = Bun.serve({
      port: 0,
      fetch: () => new Response('bad key', { status: 401 }),
    })

    repos.modelConfigs.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: 'asr-bad',
      kind: 'asr',
      protocol: 'openai_compatible',
      baseUrl: `http://127.0.0.1:${voiceServer.port}`,
      modelName: 'whisper-1',
      isDefault: true,
    })

    const res = await uploadAudio(app, 'room-fail', cookie)
    expect(res.status).toBe(201)
    const dto = (await res.json()) as any
    expect(dto.transcript).toBe('')
    expect(dto.asrErrorKey).toBe('model.auth_failed')
  })

  test('配置默认 TTS 后，可按消息合成语音并落成派生资产', async () => {
    const { app, repos } = setup()
    seedUser(repos, 'host')
    const cookie = issueAccountCookie(repos, 'host')
    seedSharedRoom(repos, 'room-tts', 'host')
    const baseUrl = serveVoice()

    repos.modelConfigs.create({
      workspaceId: DEFAULT_WORKSPACE_ID,
      name: 'tts',
      kind: 'tts',
      protocol: 'openai_compatible',
      baseUrl,
      modelName: 'tts-1',
      capability: JSON.stringify({ voices: [{ id: 'alloy', label: '中性' }], defaultVoiceId: 'alloy' }),
      isDefault: true,
    })

    const posted = await app.request(`/api/rooms/room-tts/messages`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ text: '这段结论请朗读一下' }),
    })
    expect(posted.status).toBe(201)
    const msg = (await posted.json()) as any

    const speech = await app.request(`/api/rooms/room-tts/messages/${msg.id}/speech`, {
      method: 'POST',
      headers: { cookie },
    })
    expect(speech.status).toBe(201)
    const out = (await speech.json()) as any
    expect(out.mime).toBe('audio/mpeg')
    expect(out.size).toBe(3)
  })
})