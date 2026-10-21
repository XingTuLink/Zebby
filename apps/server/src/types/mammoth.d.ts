/**
 * mammoth 未随包提供类型声明，这里只声明服务端实际用到的入口。
 */
declare module 'mammoth' {
  export interface DocumentInput {
    buffer: Buffer
  }

  export interface MammothMessage {
    type: string
    message: string
  }

  export interface ConvertResult {
    value: string
    messages: MammothMessage[]
  }

  export interface Mammoth {
    convertToMarkdown(input: DocumentInput): Promise<ConvertResult>
    convertToHtml(input: DocumentInput): Promise<ConvertResult>
    extractRawText(input: DocumentInput): Promise<ConvertResult>
  }

  const mammoth: Mammoth
  export default mammoth
}
