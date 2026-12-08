// Exported with the workflow so imported list nodes run in the same code sandbox.
export const listSource = `if (!Array.isArray(inputs.items)) throw Error("请选择列表变量")
let items = inputs.items.slice()
function attribute(item, key) {
  if (!key || item == null || typeof item !== "object") return item
  return key === "name" ? item.name ?? item.filename : item[key]
}
if (inputs.filter !== undefined) {
  const expected = inputs.filter
  items = items.filter(item => {
    const value = attribute(item, inputs.filterKey)
    switch (inputs.operator ?? "contains") {
      case "contains": return String(value).includes(String(expected))
      case "notContains": return !String(value).includes(String(expected))
      case "startsWith": return String(value).startsWith(String(expected))
      case "endsWith": return String(value).endsWith(String(expected))
      case "eq": return typeof value === "number" ? value === Number(expected) : value === expected
      case "ne": return typeof value === "number" ? value !== Number(expected) : value !== expected
      case "empty": return value == null || value === ""
      case "notEmpty": return value != null && value !== ""
      case "lt": return value < Number(expected)
      case "lte": return value <= Number(expected)
      case "gt": return value > Number(expected)
      case "gte": return value >= Number(expected)
      case "in": return String(expected).includes(String(value))
      case "notIn": return !String(expected).includes(String(value))
      default: throw Error("请选择过滤条件")
    }
  })
}
if (inputs.nth != null) {
  const index = Number(inputs.nth)
  if (!Number.isInteger(index) || index < 1) throw Error("序号应为大于零的整数")
  items = items.length ? [items[index - 1] ?? ""] : []
}
if (inputs.order === "ascending" || inputs.order === "descending") {
  const direction = inputs.order === "ascending" ? 1 : -1
  items.sort((left, right) => {
    const a = attribute(left, inputs.orderKey), b = attribute(right, inputs.orderKey)
    return a < b ? -direction : a > b ? direction : 0
  })
}
if (inputs.limit != null) items = items.slice(0, inputs.limit)
return {result: items, first_record: items[0] ?? null, last_record: items[items.length - 1] ?? null}`
export const aggregateSource = `function first(values) {
  return values.find(value => value !== null && value !== undefined) ?? null
}
if (inputs.groups) return Object.fromEntries(Object.entries(inputs.groups).map(([name, values]) => [name,first(values)]))
return {output:first(inputs.values)}`

export const assignmentSource=`const result = Object.create(null)
for (const row of inputs.assignments) {
  if (!row.target || row.previous === undefined) throw Error("请选择要赋值的变量")
  const previous = Object.hasOwn(result, row.target) ? result[row.target] : row.previous
  const type = Array.isArray(previous) ? "array" : typeof previous
  const value = row.value
  switch (row.operation) {
    case "set":
      if ((Array.isArray(value) ? "array" : typeof value) !== type) throw Error("赋值类型不一致")
      result[row.target] = value
      break
    case "clear": result[row.target] = ({string:"",number:0,boolean:false,array:[],object:{}})[type]; break
    case "append": result[row.target] = [...previous, value]; break
    case "extend":
      if (!Array.isArray(value)) throw Error("扩展需要列表")
      result[row.target] = [...previous, ...value]
      break
    case "removeFirst": result[row.target] = previous.slice(1); break
    case "removeLast": result[row.target] = previous.slice(0,-1); break
    default:
      if (type !== "number" || typeof value !== "number") throw Error("运算需要数值")
      if (row.operation === "add") result[row.target] = previous + value
      else if (row.operation === "subtract") result[row.target] = previous - value
      else if (row.operation === "multiply") result[row.target] = previous * value
      else if (row.operation === "divide" && value !== 0) result[row.target] = previous / value
      else throw Error("无法执行运算")
  }
}
return result`

