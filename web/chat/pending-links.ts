export function pendingHref(conversation:string, item:string) {
  return '#conversation/'+conversation+'/pending/'+encodeURIComponent(item)
}
export function chatLocation(hash:string) {
  const match=/^#conversation\/([a-f0-9-]{36})(?:\/pending\/([^/]+)|\/(checkpoints))?$/.exec(hash)
  if (!match) return
  try { return {conversation:match[1]!, ...(match[3]?{checkpoints:true}:{}), item:match[2] && decodeURIComponent(match[2])} }
  catch { return }
}
