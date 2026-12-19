/**
 * state.js — 会话状态的读写（.parts/state.json）
 *
 * 一个项目一个状态文件；所有命令围绕它工作。
 * 写入走"临时文件 + 改名"，避免中途崩溃留下半截 JSON。
 */
import fs from 'node:fs'
import path from 'node:path'

export const STATE_DIR = '.parts'
export const STATE_FILE = 'state.json'

export function statePath(dir) {
  return path.join(dir, STATE_DIR, STATE_FILE)
}

export function loadState(dir) {
  const p = statePath(dir)
  if (!fs.existsSync(p)) {
    throw new Error(`没有找到 ${STATE_DIR}/${STATE_FILE}，先运行 parts init "<需求一句话>"`)
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

export function saveState(dir, state) {
  const p = statePath(dir)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  state.updated_at = new Date().toISOString()
  const tmp = `${p}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  fs.renameSync(tmp, p)
  return p
}

export function hasState(dir) {
  return fs.existsSync(statePath(dir))
}
