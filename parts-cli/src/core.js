/**
 * core.js — 零件拆解与决策流程的宿主无关核心
 *
 * 六个阶段：
 *   1. 拆零件          decompose   结构校验：id/目标/验收标准/可逆性
 *   2. AI 评重要性     rate        每条必须有理由
 *   3. 人终审          gate        两步确认：open 拿码，close 凭码记录
 *   4. 按可逆性分流    route       便宜且不重要的直接定；影响接口的看方案；涉及外部约束的人定
 *   5. 方案卡片        options     强制字段，禁止排序与推荐
 *   6. 人拍板          decide      记录选择与理由
 *
 * 设计约束：
 *   - 零件怎么拆、方案怎么写是 AI 的事；结构是否齐全、流程能不能往下走由代码判。
 *   - "人在回路"只能做到"没有确认记录就不许进入下一步"；确认码把一次翻阅变成两步操作。
 */

import crypto from 'node:crypto'

export const REVERSIBLE = ['cheap', 'interface', 'external']
export const OPTION_SOURCES = ['github', 'ai']

const MIN_REASON = 6
const MAX_OPTIONS = 4
const MIN_OPTIONS = 2

const emptyState = (id, requirement) => ({
  version: 1,
  id,
  requirement,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  parts: [],
  ratings: {},
  gates: {},
  options: {},
  decisions: {},
})

export function newSessionId(now = new Date()) {
  const d = now.toISOString().slice(0, 10).replace(/-/g, '')
  return `p${d}-${crypto.randomBytes(3).toString('hex')}`
}

/* ---------------- 校验 ---------------- */

const isStr = v => typeof v === 'string' && v.trim().length > 0
const strLen = (v, n) => typeof v === 'string' && v.trim().length >= n

/** 零件结构校验：缺一项就整批拒绝。 */
export function validateParts(parts) {
  const errors = []
  if (!Array.isArray(parts) || !parts.length) return ['parts 必须是非空数组']
  const seen = new Set()
  parts.forEach((p, i) => {
    const at = `parts[${i}]`
    if (!p || typeof p !== 'object') { errors.push(`${at} 不是对象`); return }
    if (!isStr(p.id)) errors.push(`${at}.id 缺失`)
    else if (seen.has(p.id)) errors.push(`${at}.id 重复：${p.id}`)
    else seen.add(p.id)
    if (!isStr(p.title)) errors.push(`${at}.title 缺失`)
    if (!isStr(p.goal)) errors.push(`${at}.goal 缺失`)
    if (!Array.isArray(p.acceptance) || !p.acceptance.length) errors.push(`${at}.acceptance 至少一条验收标准`)
    else if (p.acceptance.some(a => !isStr(a))) errors.push(`${at}.acceptance 含空条目`)
    if (!REVERSIBLE.includes(p.reversible)) errors.push(`${at}.reversible 必须是 ${REVERSIBLE.join(' / ')}`)
    if (p.depends_on != null && !Array.isArray(p.depends_on)) errors.push(`${at}.depends_on 必须是数组`)
  })
  if (Array.isArray(parts)) {
    for (const p of parts) {
      for (const dep of p?.depends_on || []) {
        if (!seen.has(dep)) errors.push(`零件 ${p.id} 依赖了不存在的 ${dep}`)
      }
    }
  }
  return errors
}

/** 评分校验：每个零件都要有 1-5 分和理由。 */
export function validateRatings(parts, ratings) {
  const errors = []
  if (!ratings || typeof ratings !== 'object' || Array.isArray(ratings)) return ['ratings 必须是对象']
  for (const p of parts) {
    const r = ratings[p.id]
    if (!r) { errors.push(`零件 ${p.id} 未评分`); continue }
    if (!Number.isInteger(r.importance) || r.importance < 1 || r.importance > 5) {
      errors.push(`${p.id}.importance 必须是 1-5 的整数`)
    }
    if (!strLen(r.reason, MIN_REASON)) errors.push(`${p.id}.reason 至少 ${MIN_REASON} 个字，说明为什么是这个重要性`)
  }
  for (const id of Object.keys(ratings)) {
    if (!parts.some(p => p.id === id)) errors.push(`ratings 里有不存在的零件 ${id}`)
  }
  return errors
}

/** 方案卡片校验：字段对称、缺点必填、来源可辨、数量受限。 */
export function validateOptions(partId, options) {
  const errors = []
  if (!Array.isArray(options)) return ['options 必须是数组']
  if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
    errors.push(`每个零件给 ${MIN_OPTIONS}-${MAX_OPTIONS} 个方案，当前 ${options.length} 个`)
  }
  const names = new Set()
  options.forEach((o, i) => {
    const at = `${partId}.options[${i}]`
    if (!o || typeof o !== 'object') { errors.push(`${at} 不是对象`); return }
    if (!isStr(o.name)) errors.push(`${at}.name 缺失（方法名，如"正则匹配"）`)
    else if (names.has(o.name)) errors.push(`${at}.name 重复：${o.name}`)
    else names.add(o.name)
    if (!isStr(o.analogy)) errors.push(`${at}.analogy 缺失（这是什么，一句类比）`)
    if (!isStr(o.behavior)) errors.push(`${at}.behavior 缺失（用起来是什么样：给什么、还什么、什么时候不灵）`)
    if (!Array.isArray(o.pros) || !o.pros.length) errors.push(`${at}.pros 至少一条`)
    if (!Array.isArray(o.cons) || !o.cons.length) errors.push(`${at}.cons 至少一条（必须写缺点）`)
    if (!isStr(o.pays)) errors.push(`${at}.pays 缺失（你要付出什么：时间/钱/学习成本）`)
    if (!isStr(o.not_suitable)) errors.push(`${at}.not_suitable 缺失（什么情况下不适合）`)
    if (!OPTION_SOURCES.includes(o.source)) errors.push(`${at}.source 必须是 ${OPTION_SOURCES.join(' / ')}`)
    if (o.source === 'github') {
      const f = o.facts || {}
      if (!Number.isFinite(f.stars)) errors.push(`${at}.facts.stars 缺失（来自 GitHub 的方案必须带 stars）`)
      if (!isStr(f.last_commit)) errors.push(`${at}.facts.last_commit 缺失`)
      if (!isStr(f.license)) errors.push(`${at}.facts.license 缺失`)
    }
  })
  return errors
}

/* ---------------- 流程推进 ---------------- */

/** 可逆性 + 重要性 → 处理方式。 */
export function routePart(part, rating) {
  if (!rating) return 'unrated'
  if (part.reversible === 'external') return 'human'
  if (part.reversible === 'cheap' && rating.importance <= 2) return 'auto'
  return 'options'
}

export function openGate(state, partId) {
  const part = state.parts.find(p => p.id === partId)
  if (!part) throw new Error(`没有零件 ${partId}`)
  const rating = state.ratings[partId]
  if (!rating) throw new Error(`零件 ${partId} 还没评分，先 rate`)
  const code = crypto.randomBytes(2).toString('hex').toUpperCase()
  state.gates[partId] = {
    code,
    opened_at: new Date().toISOString(),
    confirmed_at: null,
    decision: null,
    note: '',
  }
  return { code, part, rating, route: routePart(part, rating) }
}

const GATE_DECISIONS = ['accept', 'drop', 'change']

export function closeGate(state, partId, { code, decision, note = '' } = {}) {
  const gate = state.gates[partId]
  if (!gate) throw new Error(`零件 ${partId} 没有打开确认门`)
  if (!gate.code) throw new Error('确认门状态损坏，重新 open')
  if (String(code || '').toUpperCase() !== gate.code) throw new Error('确认码不对：确认码应由人在本次操作中提供')
  if (!GATE_DECISIONS.includes(decision)) throw new Error(`decision 必须是 ${GATE_DECISIONS.join(' / ')}`)
  if (decision === 'change' && !strLen(note, MIN_REASON)) throw new Error('要求修改时必须写明改什么（note 至少 6 个字）')
  gate.confirmed_at = new Date().toISOString()
  gate.decision = decision
  gate.note = String(note || '').trim()
  if (decision === 'drop') {
    state.parts = state.parts.filter(p => p.id !== partId)
    delete state.ratings[partId]
  }
  return gate
}

/** 只有已确认且路由为 auto 的零件可以直接定；options 路由必须先给方案。 */
export function decide(state, partId, { option, reason, by = 'unspecified' } = {}) {
  const part = state.parts.find(p => p.id === partId)
  if (!part) throw new Error(`没有零件 ${partId}`)
  const gate = state.gates[partId]
  if (!gate?.confirmed_at) throw new Error(`零件 ${partId} 还没有通过人工确认，不能定方案`)
  const route = routePart(part, state.ratings[partId])
  if (route === 'options' && !state.options[partId]) throw new Error(`零件 ${partId} 属于"看方案"，先提供方案卡片`)
  if (route === 'options') {
    const names = (state.options[partId] || []).map(o => o.name)
    if (!names.includes(option)) throw new Error(`方案 ${option} 不在候选里：${names.join(' / ')}`)
  }
  if (gate.decision === 'change' && !gate.note) throw new Error('人工确认时要求过修改，先更新零件再定方案')
  if (!strLen(reason, MIN_REASON)) throw new Error('选择理由至少 6 个字，记一句你当时的考虑')
  state.decisions[partId] = {
    option: option || '（AI 直接定）',
    reason: reason.trim(),
    by: String(by || 'unspecified'),
    at: new Date().toISOString(),
  }
  return state.decisions[partId]
}

/** 当前卡在哪一步；null 表示可以继续。 */
export function nextStep(state) {
  if (!state.parts.length) return { step: 'decompose', message: '还没有零件，先拆' }
  const unrated = state.parts.filter(p => !state.ratings[p.id])
  if (unrated.length) return { step: 'rate', message: `未评分：${unrated.map(p => p.id).join(', ')}` }
  const ungated = state.parts.filter(p => !state.gates[p.id]?.confirmed_at)
  if (ungated.length) return { step: 'gate', message: `未确认：${ungated.map(p => p.id).join(', ')}` }
  const needOptions = state.parts.filter(p => routePart(p, state.ratings[p.id]) === 'options' && !state.options[p.id])
  if (needOptions.length) return { step: 'options', message: `缺方案对比：${needOptions.map(p => p.id).join(', ')}` }
  const undecided = state.parts.filter(p => !state.decisions[p.id])
  if (undecided.length) return { step: 'decide', message: `未定方案：${undecided.map(p => p.id).join(', ')}` }
  return null
}

/* ---------------- 统计 ---------------- */

export function summarize(state) {
  const rows = state.parts.map(p => {
    const r = state.ratings[p.id]
    return {
      id: p.id,
      title: p.title,
      reversible: p.reversible,
      importance: r ? r.importance : null,
      route: routePart(p, r),
      gated: Boolean(state.gates[p.id]?.confirmed_at),
      options: (state.options[p.id] || []).length,
      decided: state.decisions[p.id]?.option || null,
    }
  })
  return { rows, next: nextStep(state) }
}

export function createState(requirement) {
  if (!isStr(requirement)) throw new Error('需求描述不能为空')
  return emptyState(newSessionId(), requirement.trim())
}
