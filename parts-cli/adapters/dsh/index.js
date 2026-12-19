/**
 * DSH 适配壳：把 tools.js 里的工具注册成 DSH 工具
 *
 * 安装：把本目录链接进 ~/.dsh/local-plugins/dsh-parts，
 * 并在 profile 的 package.json 里加 "dsh-parts": "link:.../parts-cli/adapters/dsh"
 * 依赖同仓库的 ../../src（发布时改成包依赖）。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOOLS, call } from '../../src/tools.js'

export const name = 'parts'
export const version = '0.1.0'
export const inject = ['tools']

/** DSH 会话日志要求无损 JSON：去掉 undefined、NaN 等。 */
function lossless(value) {
  if (value === null) return null
  const t = typeof value
  if (t === 'number') return Number.isFinite(value) ? value : null
  if (t !== 'object') return t === 'undefined' || t === 'function' ? null : value
  if (Array.isArray(value)) return value.map(lossless)
  const out = {}
  for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = lossless(v)
  return out
}

function toDshTool(def) {
  return {
    name: def.name,
    description: def.description,
    parameters: def.inputSchema,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      return lossless(call(def.name, args || {}))
    },
    presentCall: (args) => ({ card: 'generic', title: def.name, rawInput: { dir: String(args?.dir ?? '') } }),
  }
}

export function apply(ctx) {
  ctx.effect(() => {
    const disposers = TOOLS.map(def => ctx.tools.register(toDshTool(def)))
    ctx.logger?.info?.(`parts: ${TOOLS.length} tools registered`)
    return () => disposers.forEach(d => d?.())
  }, 'parts: tools')
}
