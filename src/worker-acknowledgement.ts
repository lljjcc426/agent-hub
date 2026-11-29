import type {ToolResult} from './chat-permissions.ts'

export function acknowledgementRefusal(code:string):ToolResult {
 return {success:false,contentItems:[{type:'inputText',text:JSON.stringify({
  code,dispatch:'not_dispatched',message:'No acknowledgement was sent. Continue the assigned work. The Router handles acknowledgements for messages it forwards.',
 })}]}
}
