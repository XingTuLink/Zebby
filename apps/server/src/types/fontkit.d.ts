// fontkit 无自带类型声明，这里只声明本项目用到的部分（用于 PDF 字体预校验）
declare module 'fontkit' {
  export interface Font {
    postscriptName?: string
    familyName?: string
    createSubset: (...args: unknown[]) => unknown
  }

  /** TTC 字体集合：未指定 PostScript 名时会返回它，且没有 createSubset */
  export interface FontCollection {
    fonts: Font[]
  }

  export function openSync(path: string, postscriptName?: string): Font | FontCollection | null
}
