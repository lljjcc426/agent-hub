// Suggestions live in the prompt, including when exported to an older client.
// Only the explicit tools field participates in the Harness permission intersection.
export function readInstructions(text:string) {
  const heading=/^【工具建议】[ \t]*\r?$/m.exec(text)
  if(!heading)return {prompt:text,guidance:''}
  return {prompt:text.slice(0,heading.index).trim(),guidance:text.slice(heading.index+heading[0].length).trim()}
}

export function joinInstructions(prompt:string, guidance:string) {
  return guidance ? [prompt,'【工具建议】\n'+guidance].filter(Boolean).join('\n\n') : prompt
}
