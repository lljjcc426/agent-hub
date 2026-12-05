import {maxInlineImageBytes} from './execution-limits.ts'

export interface ImageResource {kind:'image';mimeType:string;data:string;description?:string}
export function imageResource(data:Buffer):ImageResource{
 if(data.length>maxInlineImageBytes)throw Error('Inline image exceeds 16 MiB; use the file resource instead')
 const mime=data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':data[0]===255&&data[1]===216?'image/jpeg':data.subarray(0,6).toString().startsWith('GIF8')?'image/gif':data.subarray(0,4).toString()==='RIFF'&&data.subarray(8,12).toString()==='WEBP'?'image/webp':undefined
 if(!mime)throw Error('Unsupported image format')
 return {kind:'image',mimeType:mime,data:data.toString('base64')}
}
