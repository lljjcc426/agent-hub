/** Only a direct instruction referring to the current request is a host control.
 * Conditional, quoted and compound instructions belong to the normal Router. */
export function chatRunControl(text:string, original:string):'pause'|'resume'|undefined {
  const input=text.trim().replace(/[。！.!]+$/u,'').trim()
  const pause=/^(?:请)?(?:先)?暂停(?:一下)?(?:(?:刚才|当前|正在进行|这个|这次|这项)(?:的)?([^，。！？,.;；]{1,60}))?(?:[，,]\s*(?:等我(?:说|让你)继续(?:再做|再开始)?|等我通知))?$/u.exec(input)
  const resume=/^(?:请)?(?:现在)?继续(?:(?:刚才|之前|上次)(?:暂停)?(?:的)?([^，。！？,.;；]{1,60}))?$/u.exec(input)
  if(pause||resume){
    const target=(pause??resume)![1]?.trim()
    if(!target||/^(?:任务|工作|操作)$/u.test(target)||original.includes(target))return pause?'pause':'resume'
  }
  if(/^(?:please )?pause(?: (?:this|the current) (?:task|work|request))?(?:,? (?:until I (?:say|ask you to) (?:continue|resume)))?$/iu.test(input))return 'pause'
  if(/^(?:please )?(?:resume|continue)(?: (?:this|the paused) (?:task|work|request))?$/iu.test(input))return 'resume'
}
