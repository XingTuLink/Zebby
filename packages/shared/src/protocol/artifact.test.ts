import { expect, test } from 'bun:test'
import {
  ARTIFACT_REFS_MAX,
  artifactRefSchema,
  artifactRefsSchema,
  inferArtifactKind,
  isRoomRelativePath,
} from '../index.js'

const validRef = {
  name: '报告.md',
  path: 'output/report.md',
  mime: 'text/markdown',
  size: 1200,
  kind: 'text' as const,
  source: 'tool' as const,
}

test('合法产物引用可解析', () => {
  expect(artifactRefSchema.safeParse(validRef).success).toBe(true)
  // kind 可缺省，由前端推断
  const { kind: _kind, ...rest } = validRef
  expect(artifactRefSchema.safeParse(rest).success).toBe(true)
})

test('kind 推断：文本/图片/PDF/其它', () => {
  expect(inferArtifactKind('report.md', 'text/markdown')).toBe('text')
  expect(inferArtifactKind('data.csv')).toBe('text')
  expect(inferArtifactKind('photo.png', 'image/png')).toBe('image')
  expect(inferArtifactKind('scan.pdf', 'application/pdf')).toBe('pdf')
  expect(inferArtifactKind('book.xlsx')).toBe('other')
  expect(inferArtifactKind('archive.zip')).toBe('other')
  // 未知 mime 时按扩展名兜底
  expect(inferArtifactKind('notes.json', 'application/octet-stream')).toBe('text')
})

test('路径必须是房间相对路径', () => {
  expect(isRoomRelativePath('output/report.md')).toBe(true)
  expect(isRoomRelativePath('report.md')).toBe(true)
  expect(isRoomRelativePath('../secret.txt')).toBe(false)
  expect(isRoomRelativePath('output/../secret.txt')).toBe(false)
  expect(isRoomRelativePath('/etc/passwd')).toBe(false)
  expect(isRoomRelativePath('C:\\Windows\\win.ini')).toBe(false)
  expect(isRoomRelativePath('output\\report.md')).toBe(false)
  expect(isRoomRelativePath('./report.md')).toBe(false)
  expect(isRoomRelativePath('')).toBe(false)

  expect(
    artifactRefSchema.safeParse({ ...validRef, path: '../outside.txt' }).success,
  ).toBe(false)
  expect(artifactRefSchema.safeParse({ ...validRef, path: '/abs/path' }).success).toBe(false)
})

test('文件名不允许携带路径分隔符', () => {
  expect(
    artifactRefSchema.safeParse({ ...validRef, name: 'a/b.md' }).success,
  ).toBe(false)
  expect(
    artifactRefSchema.safeParse({ ...validRef, name: 'a\\b.md' }).success,
  ).toBe(false)
})

test('单条消息最多挂 8 个产物，多余的被拒', () => {
  const refs = Array.from({ length: ARTIFACT_REFS_MAX }, (_, i) => ({
    ...validRef,
    name: `r${i}.md`,
    path: `output/r${i}.md`,
  }))
  expect(artifactRefsSchema.safeParse(refs).success).toBe(true)
  expect(
    artifactRefsSchema.safeParse([...refs, { ...validRef, name: 'extra.md', path: 'output/extra.md' }])
      .success,
  ).toBe(false)
})

test('未知字段、非法 size、非法 kind/source 被拒', () => {
  expect(artifactRefSchema.safeParse({ ...validRef, extra: 1 }).success).toBe(false)
  expect(artifactRefSchema.safeParse({ ...validRef, size: -1 }).success).toBe(false)
  expect(artifactRefSchema.safeParse({ ...validRef, kind: 'video' }).success).toBe(false)
  expect(artifactRefSchema.safeParse({ ...validRef, source: 'model' }).success).toBe(false)
})
