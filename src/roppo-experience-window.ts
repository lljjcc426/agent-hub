// A chronological prefix of complete entries. Budget suggestions and methods separately.
// Keep the original three intact even if those alone exceed the expansion budget.
const originalCount=3
export const windowLimit=12
const byteBudget=4608

export function boundedWindow<T>(entries:T[],legacy=false){
  if(legacy||entries.length<=originalCount)return entries.slice(0,originalCount)
  const items:T[]=[]
  let bytes=2 // JSON array brackets
  for(const entry of entries){
    if(items.length>=windowLimit)break
    const next=Buffer.byteLength(JSON.stringify(entry),'utf8')+(items.length?1:0)
    if(items.length>=originalCount&&bytes+next>byteBudget)break
    bytes+=next
    items.push(entry)
  }
  return items
}

const evidenceReading='The following private entries have already been read for this turn. Each includes its full stored rule, scope conditions and exceptions. You can answer from them directly when sufficient. Inspect adds source context or implementation details. List can find older entries. Direct user excerpts show what was requested then. Interpretations may be wrong. Current facts and instructions take precedence.'

export function experienceGuidance(lessons=0,methods=0){
  if(lessons>originalCount||methods>originalCount)return evidenceReading
}
