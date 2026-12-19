#!/usr/bin/env node
/**
 * mcp.js — MCP 服务（stdio，换行分隔 JSON-RPC）
 *
 * 一套服务同时给 DSH / Claude Code / Codex 用：
 *   parts_init / parts_decompose / parts_rate / parts_gate_open / parts_gate_close
 *   parts_options / parts_decide / parts_status / parts_report
 *
 * 约定：所有工具都接受可选 dir（项目目录），默认当前工作目录。
 */
import { TOOLS, call } from './tools.js'

/* ---------------- stdio JSON-RPC ---------------- */

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function handle(msg) {
  const { id, method, params } = msg
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'dsh-parts', version: '0.1.0' },
    })
  }
  if (method === 'notifications/initialized') return
  if (method === 'tools/list') return reply(id, { tools: TOOLS })
  if (method === 'tools/call') {
    try {
      const result = call(params?.name, params?.arguments || {})
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: result.ok === false })
    } catch (e) {
      return reply(id, { content: [{ type: 'text', text: String(e.message || e) }], isError: true })
    }
  }
  if (method === 'ping') return reply(id, {})
  return replyError(id, -32601, `method not found: ${method}`)
}

function main() {
  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      try { handle(JSON.parse(line)) } catch { /* 跳过坏行 */ }
    }
  })
  process.stdin.on('end', () => process.exit(0))
}

main()
