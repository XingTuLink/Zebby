declare module 'pdfkit' {
  import type { EventEmitter } from 'node:events'

  interface PDFDocumentOptions {
    size?: string | [number, number]
    margin?: number
    margins?: { top: number; bottom: number; left: number; right: number }
    info?: {
      Title?: string
      Author?: string
      Subject?: string
      Keywords?: string
      Creator?: string
      Producer?: string
    }
    autoFirstPage?: boolean
    bufferPages?: boolean
    compress?: boolean
    streams?: object
    /** 默认字体：可以是字体名、字体文件路径，或 fontkit 字体对象 */
    font?: string | object
  }

  export default class PDFDocument extends EventEmitter {
    constructor(options?: PDFDocumentOptions)
    /** family 是 TTC 字体集合内具体字形的 PostScript 名（如 NotoSansCJKsc-Regular） */
    registerFont(name: string, path: string, family?: string): this
    font(name: string | object): this
    fontSize(size: number): this
    fillColor(color: string | number, opacity?: number): this
    strokeColor(color: string | number, opacity?: number): this
    lineWidth(width: number): this
    text(text: string, options?: TextOptions): this
    text(text: string, x: number, options?: TextOptions): this
    text(text: string, x: number, y: number, options?: TextOptions): this
    heightOfString(text: string, options?: TextOptions): number
    widthOfString(text: string, options?: TextOptions): number
    moveDown(lines?: number): this
    moveUp(lines?: number): this
    addPage(options?: PDFDocumentOptions): this
    switchToPage(index: number): this
    bufferedPageRange(): { start: number; count: number }
    flushPages(): this
    pipe<T extends NodeJS.WritableStream>(destination: T): T
    end(): this
    // 坐标系/绘图
    x: number
    y: number
    page: {
      height: number
      width: number
      margins: { top: number; bottom: number; left: number; right: number }
    }
    save(): this
    restore(): this
    rect(x: number, y: number, w: number, h: number): this
    roundedRect(x: number, y: number, w: number, h: number, radius: number): this
    fill(color?: string | number): this
    stroke(color?: string | number): this
    lineTo(x: number, y: number): this
    moveTo(x: number, y: number): this
  }

  interface TextOptions {
    width?: number
    height?: number
    align?: 'left' | 'center' | 'right' | 'justify'
    ellipsis?: boolean | string
    continued?: boolean
    features?: string[]
    characterSpacing?: number
    lineGap?: number
    paragraphGap?: number
    indent?: number
    columns?: number
    columnGap?: number
    lineBreak?: boolean
  }
}
