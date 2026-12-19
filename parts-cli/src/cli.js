#!/usr/bin/env node
/**
 * cli.js — parts 命令行（人用）
 *
 * 用法：
 *   parts init "<需求一句话>"
 *   parts decompose --file parts.json
 *   parts rate --file ratings.json
 *   parts gate --part p1            # 打开确认门，打印确认码
 *   parts gate --part p1 --confirm AB12 --decision accept
 *   parts options --part p1 --file options.json
 *   parts decide --part p1 --option "正则匹配" --reason "..."
 *   parts status [--json]
 *   parts report
 *
 * 所有命令默认在当前目录找 .parts/state.json；用 --dir 指定项目目录。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  closeGate, createState, decide, openGate, summarize, validateOptions, validateParts, validateRatings,
} from './core.js'
import { loadState, saveState, statePath } from './state.js'
import { renderGate, renderReport } from './render.js'

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) out[key] = true
      else { out[key] = next; i++ }
    } else out._.push(a)
  }
  return out
}

function readJson(file) {
  if (!file) throw new Error('缺少 --file')
  return JSON.parse(fs.readFileSync(path.resolve(String(file)), 'utf8'))
}

function print(value, json) {
  console.log(json ? JSON.stringify(value, null, 2) : value)
}

function fail(e) {
  console.error(`错误：${e.message || e}`)
  process.exit(1)
}

const commands = {
  init(args) {
    const dir = String(args.dir || process.cwd())
    const requirement = args._[1]
    if (fs.existsSync(statePath(dir))) throw new Error(`已经存在 ${statePath(dir)}，换个目录或先删除`)
    const state = createState(requirement || '')
    saveState(dir, state)
    console.log(`已创建 ${state.id}\n下一步：让 AI 拆零件，写进 parts.json 后运行 parts decompose --file parts.json`)
  },

  decompose(args) {
    const dir = String(args.dir || process.cwd())
    const state = loadState(dir)
    const parts = readJson(args.file)
    const errors = validateParts(parts)
    if (errors.length) throw new Error(`零件结构不合格（${errors.length} 处）：\n- ${errors.join('\n- ')}`)
    state.parts = parts
    state.ratings = {}
    state.gates = {}
    state.options = {}
    state.decisions = {}
    saveState(dir, state)
    console.log(`已写入 ${parts.length} 个零件。下一步：parts rate --file ratings.json`)
  },

  rate(args) {
    const dir = String(args.dir || process.cwd())
    const state = loadState(dir)
    const ratings = readJson(args.file)
    const errors = validateRatings(state.parts, ratings)
    if (errors.length) throw new Error(`评分不合格（${errors.length} 处）：\n- ${errors.join('\n- ')}`)
    state.ratings = ratings
    saveState(dir, state)
    const { rows } = summarize(state)
    console.log(rows.map(r => `${r.id} ${r.title} → 重要性 ${r.importance}，处理：${r.route}`).join('\n'))
    console.log('下一步：逐个 parts gate --part <id> 请人确认')
  },

  gate(args) {
    const dir = String(args.dir || process.cwd())
    const state = loadState(dir)
    const partId = String(args.part || '')
    if (!partId) throw new Error('缺少 --part')
    if (args.confirm) {
      const gate = closeGate(state, partId, {
        code: args.confirm,
        decision: args.decision,
        note: args.note || '',
      })
      saveState(dir, state)
      console.log(`零件 ${partId} 已确认：${gate.decision}${gate.note ? `（${gate.note}）` : ''}`)
      return
    }
    const { code } = openGate(state, partId)
    saveState(dir, state)
    console.log(renderGate(state, partId, code))
  },

  options(args) {
    const dir = String(args.dir || process.cwd())
    const state = loadState(dir)
    const partId = String(args.part || '')
    if (!partId) throw new Error('缺少 --part')
    const options = readJson(args.file)
    const errors = validateOptions(partId, options)
    if (errors.length) throw new Error(`方案卡片不合格（${errors.length} 处）：\n- ${errors.join('\n- ')}`)
    state.options[partId] = options
    saveState(dir, state)
    console.log(`零件 ${partId} 已写入 ${options.length} 个方案。人看完后运行 parts decide`)
  },

  decide(args) {
    const dir = String(args.dir || process.cwd())
    const state = loadState(dir)
    const partId = String(args.part || '')
    if (!partId) throw new Error('缺少 --part')
    const d = decide(state, partId, {
      option: args.option,
      reason: args.reason,
      by: args.by || 'unspecified',
    })
    saveState(dir, state)
    console.log(`零件 ${partId} → ${d.option}（理由：${d.reason}）`)
  },

  status(args) {
    const dir = String(args.dir || process.cwd())
    const state = loadState(dir)
    const { rows, next } = summarize(state)
    if (args.json) return print({ id: state.id, requirement: state.requirement, rows, next }, true)
    console.log(`会话 ${state.id}\n需求：${state.requirement}\n`)
    console.log(rows.map(r => `${r.id} [${r.importance ?? '-'}] ${r.title} → ${r.route}${r.decided ? ` → ${r.decided}` : ''}`).join('\n') || '（还没有零件）')
    if (next) console.log(`\n下一步：${next.step} — ${next.message}`)
  },

  report(args) {
    const dir = String(args.dir || process.cwd())
    const state = loadState(dir)
    console.log(renderReport(state))
  },
}

function main() {
  const argv = process.argv.slice(2)
  const [name, ...rest] = argv
  if (!name || !commands[name]) {
    console.error('用法：parts <init|decompose|rate|gate|options|decide|status|report> [参数]')
    process.exit(name ? 1 : 0)
  }
  try {
    commands[name](parseArgs(rest))
  } catch (e) {
    fail(e)
  }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) main()
