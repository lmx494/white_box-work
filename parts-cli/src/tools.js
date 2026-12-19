/**
 * tools.js — 工具描述与执行入口（MCP 与各宿主插件共用）
 *
 * 这里是唯一一份工具定义：改一个地方，三种宿主同时生效。
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  closeGate, createState, decide, openGate, summarize, validateOptions, validateParts, validateRatings,
} from './core.js'
import { loadState, saveState, statePath } from './state.js'
import { renderGate, renderOptionCard, renderReport } from './render.js'

export const TOOLS = [
  {
    name: 'parts_init',
    description: '创建零件会话（项目目录下 .parts/state.json）。需求一句话即可。',
    inputSchema: { type: 'object', properties: { requirement: { type: 'string' }, dir: { type: 'string' } }, required: ['requirement'] },
  },
  {
    name: 'parts_decompose',
    description: '写入零件列表。结构不合格会整批拒绝：每个零件必须有 id、title、goal、至少一条 acceptance、reversible（cheap/interface/external）。',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string' },
        parts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              goal: { type: 'string' },
              acceptance: { type: 'array', items: { type: 'string' } },
              reversible: { type: 'string', enum: ['cheap', 'interface', 'external'] },
              depends_on: { type: 'array', items: { type: 'string' } },
            },
            required: ['id', 'title', 'goal', 'acceptance', 'reversible'],
          },
        },
      },
      required: ['parts'],
    },
  },
  {
    name: 'parts_rate',
    description: '给每个零件写重要性（1-5）和理由。漏一个、理由太短都会被拒绝。',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string' },
        ratings: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: { importance: { type: 'integer', minimum: 1, maximum: 5 }, reason: { type: 'string' } },
            required: ['importance', 'reason'],
          },
        },
      },
      required: ['ratings'],
    },
  },
  {
    name: 'parts_gate_open',
    description: '打开某零件的人工确认门，返回确认码和待确认内容。确认码必须由人交给 parts_gate_close。',
    inputSchema: { type: 'object', properties: { part: { type: 'string' }, dir: { type: 'string' } }, required: ['part'] },
  },
  {
    name: 'parts_gate_close',
    description: '凭确认码记录人的决定：accept / change / drop。没有确认码不能关闭。',
    inputSchema: {
      type: 'object',
      properties: {
        part: { type: 'string' },
        code: { type: 'string' },
        decision: { type: 'string', enum: ['accept', 'change', 'drop'] },
        note: { type: 'string' },
        dir: { type: 'string' },
      },
      required: ['part', 'code', 'decision'],
    },
  },
  {
    name: 'parts_options',
    description: '写入方案卡片。每个方案必须有 name、analogy、behavior、pros、cons、pays、not_suitable、source；2-4 个方案；来自 GitHub 的必须带 facts（stars/last_commit/license）。',
    inputSchema: {
      type: 'object',
      properties: { part: { type: 'string' }, dir: { type: 'string' }, options: { type: 'array', items: { type: 'object' } } },
      required: ['part', 'options'],
    },
  },
  {
    name: 'parts_decide',
    description: '记录人选的方案和理由。属于"看方案"的零件必须先有方案卡片；属于"直接定"的可省略 option。',
    inputSchema: {
      type: 'object',
      properties: {
        part: { type: 'string' },
        option: { type: 'string' },
        reason: { type: 'string' },
        by: { type: 'string' },
        dir: { type: 'string' },
      },
      required: ['part', 'reason'],
    },
  },
  {
    name: 'parts_status',
    description: '当前状态与下一步。',
    inputSchema: { type: 'object', properties: { dir: { type: 'string' } } },
  },
  {
    name: 'parts_report',
    description: '输出完整报告（零件表、方案对比、已定方案）。',
    inputSchema: { type: 'object', properties: { dir: { type: 'string' } } },
  },
]

const dirOf = args => path.resolve(String(args?.dir || process.cwd()))

export function call(name, args = {}) {
  const dir = dirOf(args)
  switch (name) {
    case 'parts_init': {
      if (fs.existsSync(statePath(dir))) throw new Error(`已存在 ${statePath(dir)}`)
      const state = createState(args.requirement)
      saveState(dir, state)
      return { ok: true, id: state.id, next: 'parts_decompose' }
    }
    case 'parts_decompose': {
      const state = loadState(dir)
      const errors = validateParts(args.parts)
      if (errors.length) return { ok: false, errors }
      state.parts = args.parts
      state.ratings = {}; state.gates = {}; state.options = {}; state.decisions = {}
      saveState(dir, state)
      return { ok: true, count: args.parts.length, next: 'parts_rate' }
    }
    case 'parts_rate': {
      const state = loadState(dir)
      const errors = validateRatings(state.parts, args.ratings)
      if (errors.length) return { ok: false, errors }
      state.ratings = args.ratings
      saveState(dir, state)
      return { ok: true, rows: summarize(state).rows, next: 'parts_gate_open' }
    }
    case 'parts_gate_open': {
      const state = loadState(dir)
      const { code } = openGate(state, args.part)
      saveState(dir, state)
      return { ok: true, code, view: renderGate(state, args.part, code) }
    }
    case 'parts_gate_close': {
      const state = loadState(dir)
      const gate = closeGate(state, args.part, { code: args.code, decision: args.decision, note: args.note })
      saveState(dir, state)
      return { ok: true, gate }
    }
    case 'parts_options': {
      const state = loadState(dir)
      const errors = validateOptions(args.part, args.options)
      if (errors.length) return { ok: false, errors }
      state.options[args.part] = args.options
      saveState(dir, state)
      return { ok: true, cards: args.options.map(renderOptionCard) }
    }
    case 'parts_decide': {
      const state = loadState(dir)
      const d = decide(state, args.part, { option: args.option, reason: args.reason, by: args.by })
      saveState(dir, state)
      return { ok: true, decision: d }
    }
    case 'parts_status': {
      const state = loadState(dir)
      return { ok: true, id: state.id, requirement: state.requirement, ...summarize(state) }
    }
    case 'parts_report': {
      return { ok: true, report: renderReport(loadState(dir)) }
    }
    default:
      throw new Error(`未知工具 ${name}`)
  }
}

