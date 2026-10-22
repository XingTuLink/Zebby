import type { Repositories, RoomDocRow } from '@zebby/db'
import { chunkDocument } from './doc-chunking.js'
import { DOCX_MIME, parsePageMap } from './doc-parse.js'

/** 文档是否为 Markdown：DOCX 抽取结果即 Markdown；其余以 mime 优先，上传时未带 mime 按扩展名兜底 */
function isMarkdown(doc: RoomDocRow): boolean {
  if (doc.mime === 'text/markdown' || doc.mime === DOCX_MIME) return true
  return doc.title.toLowerCase().endsWith('.md')
}

/** 重建单篇文档的切块索引（上传、AI 写作落盘后调用） */
export function indexRoomDoc(repos: Repositories, doc: RoomDocRow): void {
  const pages = parsePageMap(doc.pageMap)
  // PDF 逐页切块：块不跨页，页码才不会被合并后的块稀释
  const drafts =
    pages.length > 0
      ? pages.flatMap((range) =>
          chunkDocument(doc.text.slice(range.start, range.end), { markdown: false }).map(
            (chunk) => ({
              ...chunk,
              charStart: chunk.charStart + range.start,
              charEnd: chunk.charEnd + range.start,
              pageNo: range.pageNo,
            }),
          ),
        )
      : chunkDocument(doc.text, { markdown: isMarkdown(doc) }).map((chunk) => ({
          ...chunk,
          pageNo: null,
        }))
  // 切块会换成新的 chunk id，先清掉旧向量，避免残留指向已删除的块
  repos.docChunkVectors.deleteByDoc(doc.id)
  repos.docChunks.replaceForDoc({
    roomId: doc.roomId,
    docId: doc.id,
    chunks: drafts.map((chunk, seq) => ({
      ...chunk,
      seq,
      roomId: doc.roomId,
      docId: doc.id,
    })),
  })
}

/**
 * 启动时补建缺失索引：把已就绪但没有切块的文档重新切块。
 * 返回检查篇数与实际补建篇数，供启动日志输出。
 */
export function ensureDocChunkIndex(repos: Repositories): { checked: number; indexed: number } {
  let checked = 0
  let indexed = 0
  for (const doc of repos.roomDocs.listAllReady()) {
    checked++
    if (doc.text.trim().length === 0) continue
    if (repos.docChunks.listByDoc(doc.id).length > 0) continue
    indexRoomDoc(repos, doc)
    indexed++
  }
  return { checked, indexed }
}
