import {z} from 'zod'
import {chatUploadLimits,maxInlineImagePixels} from './execution-limits.ts'
import type {ToolSpec} from './model.ts'
import type {ToolResult} from './chat-permissions.ts'
import {protocolBytes} from './context-budget.ts'

export function imagePreviewMime(bytes:Uint8Array){
  const header=Buffer.from(bytes.subarray(0,12))
  if(header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png'
  if(header[0]===255&&header[1]===216)return 'image/jpeg'
  if(['GIF87a','GIF89a'].includes(header.subarray(0,6).toString()))return 'image/gif'
  if(header.subarray(0,4).toString()==='RIFF'&&header.subarray(8,12).toString()==='WEBP')return 'image/webp'
}

export function chatScreenshotId(reference:string) {
  return /^asset\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.exec(reference)?.[1]
}

/** Fit an image requested by the model without turning its bytes into paged text. */
export async function fitChatAttachmentImage(result:ToolResult,budget:number,signal?:AbortSignal):Promise<ToolResult>{
  const url=result.contentItems.find(item=>item.type==='inputImage')?.imageUrl
  if(!url)return result
  const limit=Math.min(budget,512*1024)
  const originalFits=!url.startsWith('data:image/gif;') && protocolBytes(result)<=limit
  try{
    if(originalFits || limit>=4096){
      signal?.throwIfAborted()
      const {default:sharp}=await import('sharp')
      const original=sharp(Buffer.from(url.slice(url.indexOf(',')+1),'base64'),{limitInputPixels:maxInlineImagePixels})
      if(originalFits){
        // A valid header can still hide a truncated image or an excessive raster.
        // Decode a tiny sample without changing the original bytes sent to the model.
        await original.resize(1,1).raw().toBuffer()
        signal?.throwIfAborted()
        return result
      }
      for(const edge of [1600,1000,600,384]){
        signal?.throwIfAborted()
        const data=await original.clone().autoOrient().resize(edge,edge,{fit:'inside',withoutEnlargement:true}).webp({quality:80}).toBuffer()
        signal?.throwIfAborted()
        const preview:ToolResult={success:true,contentItems:[
          {type:'inputText',text:'Image preview fitted to the current tool budget.'},
          {type:'inputImage',imageUrl:'data:image/webp;base64,'+data.toString('base64')},
        ]}
        if(protocolBytes(preview)<=limit)return preview
      }
    }
  }catch{
    signal?.throwIfAborted()
    return {success:false,contentItems:[{type:'inputText',text:'Could not decode this image within the pixel limit. Check the file or provide a smaller image.'}]}
  }
  return {success:false,contentItems:[{type:'inputText',text:'Could not fit this image into the current tool budget. A smaller image or crop may be readable.'}]}
}

export const chatSendImagesInput=z.object({
  requestId:z.string().trim().min(1).max(100),
  images:z.array(z.string().trim().min(1).max(1024)).min(1).max(chatUploadLimits.maxFiles),
  caption:z.string().trim().max(4000).optional(),
}).strict()

export const chatSendImagesTool={
  type:'function',name:'chat_send_images',
  description:'Send images directly to the user in the current Chat as one standalone message, with an optional caption in the user language. Call when you want the user to see the images now, then continue work. Use a browser screenshot resource (asset/<id>) from this task or files relative to your current workspace. Keep formal deliverables that need approval or acceptance on the normal delivery path. Reuse requestId only when retrying the same message.',
  inputSchema:{type:'object',additionalProperties:false,properties:{
    requestId:{type:'string',minLength:1,maxLength:100},
    images:{type:'array',minItems:1,maxItems:chatUploadLimits.maxFiles,items:{type:'string',minLength:1,maxLength:1024}},
    caption:{type:'string',maxLength:4000},
  },required:['requestId','images']},
} satisfies ToolSpec
