import {extname} from 'node:path'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)

async function readDocument(file:unknown):Promise<string> {
  if (!file || typeof file!=='object' || !('name' in file) || typeof file.name!=='string' ||
      !('data' in file) || typeof file.data!=='string') throw Error('请选择文件变量')
  const bytes=Buffer.from(file.data,'base64')
  const extension=extname(file.name).toLowerCase()
  switch(extension) {
    case '.doc': {
      const WordExtractor=require('word-extractor')
      return (await new WordExtractor().extract(bytes)).getBody()
    }
    case '.msg': {
      const MsgReader=require('@kenjiuno/msgreader').default
      const data=new MsgReader(bytes).getFileData()
      if(data.error)throw Error(data.error)
      return data.body??''
    }
    case '.odt': case '.ppt': case '.pptx': case '.epub':
      return (await import('./flow-archive-document.ts')).extractArchiveDocument(bytes,extension)
    case '.html': case '.htm':
      return (await import('./flow-archive-document.ts')).htmlDocumentText(bytes.toString('utf8'))
    case '.eml': {
      const {default:PostalMime}=await import('postal-mime')
      const email=await PostalMime.parse(bytes)
      return email.text??(email.html?(await import('./flow-archive-document.ts')).htmlDocumentText(email.html):'')
    }
    case '.docx': {
      const {extractRawText}=await import('mammoth')
      return (await extractRawText({buffer:bytes})).value
    }
    case '.pdf': {
      const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs')
      const loading=getDocument({data:new Uint8Array(bytes),useSystemFonts:false})
      const pdf=await loading.promise
      try {
        const pages:string[]=[]
        for(let i=1;i<=pdf.numPages;i++){
          const content=await (await pdf.getPage(i)).getTextContent()
          pages.push(content.items.map(item=>'str' in item ? item.str+(item.hasEOL?'\n':' ') : '').join(''))
        }
        const text=pages.join('\n').trim()
        if(!text)throw Error('PDF 没有可提取的正文，请使用带文字层的 PDF 或先进行 OCR。')
        return text
      } finally { await loading.destroy() }
    }
    case '.xls': case '.xlsx': {
      const XLSX=await import('xlsx')
      const book=XLSX.read(bytes,{type:'buffer'})
      return book.SheetNames.map(name=>XLSX.utils.sheet_to_csv(book.Sheets[name]!)).join('\n')
    }
    case '.txt': case '.md': case '.mdx': case '.properties': case '.markdown': case '.csv': case '.json': case '.xml': case '.vtt':
      return bytes.toString('utf8')
    default: throw Error('不支持的文件格式：'+extension)
  }
}
export async function extractFlowDocument(file:unknown) {
  return {text:Array.isArray(file)?await Promise.all(file.map(readDocument)):await readDocument(file)}
}
