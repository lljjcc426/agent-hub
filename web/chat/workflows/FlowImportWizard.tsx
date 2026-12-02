interface Suggestions {models:Record<string,string[]>;tools:Record<string,string[]>;connectors:Record<string,string[]>}
export type BindingChoices={modelBindings:Record<string,{backendId:string}>;toolBindings:Record<string,{connection:string}>;connectorBindings:Record<string,string>}
export function FlowImportWizard({suggestions,value,change,L}:{suggestions:Suggestions;value:BindingChoices;change:(v:BindingChoices)=>void;L:(en:string,zh:string)=>string}){
  return <fieldset><legend>{L('Local bindings','本地绑定')}</legend>{(['models','tools','connectors'] as const).flatMap(group=>Object.entries(suggestions[group]).map(([slot,items])=>{
    const selected=group==='models'?value.modelBindings[slot]?.backendId:group==='tools'?value.toolBindings[slot]?.connection:value.connectorBindings[slot]
    return <label key={group+slot}>{slot}<select value={selected??''} onChange={e=>{
      const id=e.target.value
      if(group==='models')change({...value,modelBindings:{...value.modelBindings,[slot]:{backendId:id}}})
      if(group==='tools')change({...value,toolBindings:{...value.toolBindings,[slot]:{connection:id}}})
      if(group==='connectors')change({...value,connectorBindings:{...value.connectorBindings,[slot]:id}})
    }}><option value="">{items.length?L('Select','请选择'):L('Unavailable','无可用连接')}</option>{items.map(i=><option key={i}>{i}</option>)}</select></label>
  }))}</fieldset>
}
