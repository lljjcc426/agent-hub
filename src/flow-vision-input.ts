import {extname} from 'node:path'
import {extractFlowDocument} from './flow-document-text.ts'

export async function prepareVisionInputs(values:Record<string,unknown>){
  const images:string[]=[]
  async function project(value:unknown):Promise<unknown>{
    if(Array.isArray(value)){
      const result:unknown[]=[]
      for(const item of value)result.push(await project(item))
      return result
    }
    if(!value||typeof value!=='object'||!('name' in value)||typeof value.name!=='string'||!('data' in value)||typeof value.data!=='string')return value
    const ext=extname(value.name).toLowerCase()
    const start=images.length
    if(['.png','.jpg','.jpeg','.webp'].includes(ext)){
      images.push('data:image/'+(ext==='.jpg'?'jpeg':ext.slice(1))+';base64,'+value.data)
    }else if(ext==='.pdf'){
      const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs')
      const task=getDocument({data:new Uint8Array(Buffer.from(value.data,'base64'))})
      try{
        const pdf=await task.promise
        if(images.length+pdf.numPages>32)throw Error('一次视觉识别最多支持 32 页，请分批上传')
        for(let i=1;i<=pdf.numPages;i++){
          const page=await pdf.getPage(i)
          const size=page.getViewport({scale:1})
          const viewport=page.getViewport({scale:Math.min(2,1800/Math.max(size.width,size.height))})
          const factory=pdf.canvasFactory as {create(w:number,h:number):{canvas:HTMLCanvasElement&{toBuffer(format:string):Buffer}};destroy(surface:unknown):void}
          const surface=factory.create(Math.ceil(viewport.width),Math.ceil(viewport.height))
          try{
            await page.render({canvas:surface.canvas,viewport}).promise
            images.push('data:image/png;base64,'+surface.canvas.toBuffer('image/png').toString('base64'))
          }finally{factory.destroy(surface);page.cleanup()}
        }
      }finally{await task.destroy()}
    }else return {name:value.name,...await extractFlowDocument(value)}
    if(images.length>32)throw Error('一次视觉识别最多支持 32 张图片，请分批上传')
    return {name:value.name,firstImage:start+1,lastImage:images.length}
  }
  const inputs:Record<string,unknown>={}
  for(const [key,value] of Object.entries(values))inputs[key]=await project(value)
  return {inputs,images}
}
