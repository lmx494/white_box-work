// 离线测试：不联网、不调模型。跑法：node test/run.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  closeGate, createState, decide, openGate, routePart, validateOptions, validateParts, validateRatings,
} from '../src/core.js'
import { loadState, saveState } from '../src/state.js'
import { renderGate, renderOptionCard, renderReport } from '../src/render.js'

let passed = 0, failed = 0
function t(name, fn) {
  try { fn(); passed++; console.log('  ok', name) }
  catch (e) { failed++; console.log('FAIL', name, '-', e.message) }
}

const PARTS = [
  { id: 'p1', title: '解析串口帧', goal: '把字节流解析成帧', acceptance: ['半包能拼'], reversible: 'cheap' },
  { id: 'p2', title: '存储层', goal: '把帧落盘', acceptance: ['断电不丢'], reversible: 'interface' },
  { id: 'p3', title: '接入公司网关', goal: '上报到网关', acceptance: ['鉴权通过'], reversible: 'external' },
]
const RATINGS = {
  p1: { importance: 2, reason: '局部改动，失败重写即可' },
  p2: { importance: 4, reason: '数据格式定死后很难改' },
  p3: { importance: 5, reason: '涉及外部审批与账号' },
}

t('validateParts: 合法通过，缺字段/重复 id/坏依赖被拒', () => {
  assert.deepEqual(validateParts(PARTS), [])
  assert.ok(validateParts([{ id: 'x' }]).length >= 3)
  assert.ok(validateParts([...PARTS, { ...PARTS[0] }]).some(e => /重复/.test(e)))
  assert.ok(validateParts([{ ...PARTS[0], depends_on: ['nope'] }]).some(e => /不存在/.test(e)))
  assert.ok(validateParts([{ ...PARTS[0], reversible: 'whatever' }]).some(e => /reversible/.test(e)))
  assert.ok(validateParts([]).length)
})

t('validateRatings: 漏项、越界、理由太短被拒', () => {
  assert.deepEqual(validateRatings(PARTS, RATINGS), [])
  const missing = { ...RATINGS }; delete missing.p2
  assert.ok(validateRatings(PARTS, missing).some(e => /p2 未评分/.test(e)))
  assert.ok(validateRatings(PARTS, { ...RATINGS, p1: { importance: 9, reason: '理由足够长' } }).some(e => /1-5/.test(e)))
  assert.ok(validateRatings(PARTS, { ...RATINGS, p1: { importance: 2, reason: '短' } }).some(e => /至少/.test(e)))
  assert.ok(validateRatings(PARTS, { ...RATINGS, ghost: { importance: 3, reason: '不存在的零件' } }).some(e => /不存在/.test(e)))
})

t('routePart: 可逆性 + 重要性决定处理方式', () => {
  assert.equal(routePart(PARTS[0], RATINGS.p1), 'auto')      // cheap + 2
  assert.equal(routePart(PARTS[1], RATINGS.p2), 'options')   // interface
  assert.equal(routePart(PARTS[2], RATINGS.p3), 'human')     // external
  assert.equal(routePart(PARTS[0], { importance: 4, reason: 'x' }), 'options') // cheap 但重要
  assert.equal(routePart(PARTS[0], null), 'unrated')
})

t('gate: 没评分不能开；确认码不对不能关；change 必须写改什么', () => {
  const s = createState('测试需求')
  s.parts = structuredClone(PARTS)
  assert.throws(() => openGate(s, 'p1'), /还没评分/)
  s.ratings = structuredClone(RATINGS)
  const { code } = openGate(s, 'p1')
  assert.match(code, /^[0-9A-F]{4}$/)
  assert.throws(() => closeGate(s, 'p1', { code: 'XXXX', decision: 'accept' }), /确认码不对/)
  assert.throws(() => closeGate(s, 'p1', { code, decision: 'change' }), /写明改什么/)
  const gate = closeGate(s, 'p1', { code, decision: 'change', note: '验收标准要补一条' })
  assert.equal(gate.decision, 'change')
  assert.ok(gate.confirmed_at)
})

t('decide: 未确认不能定；看方案的必须先给方案；理由必须写', () => {
  const s = createState('测试需求')
  s.parts = structuredClone(PARTS)
  s.ratings = structuredClone(RATINGS)
  assert.throws(() => decide(s, 'p1', { reason: '够了够了够了' }), /还没有通过人工确认/)
  for (const id of ['p1', 'p2']) {
    const { code } = openGate(s, id)
    closeGate(s, id, { code, decision: 'accept' })
  }
  assert.throws(() => decide(s, 'p2', { option: 'x', reason: '先看看先看看' }), /先提供方案卡片/)
  s.options.p2 = [{ name: 'SQLite' }, { name: 'JSONL' }]
  assert.throws(() => decide(s, 'p2', { option: 'Redis', reason: '想用想用想用' }), /不在候选/)
  assert.throws(() => decide(s, 'p1', { reason: '太短' }), /至少/)
  const d = decide(s, 'p1', { reason: '局部改动，直接定即可', by: 'lmx494' })
  assert.equal(d.option, '（AI 直接定）')
  assert.equal(d.by, 'lmx494')
})

t('validateOptions: 缺缺点、缺不适合、数量越界、GitHub 方案缺事实被拒', () => {
  const good = {
    name: '正则匹配',
    analogy: '像给快递员一张特征清单',
    behavior: '给一段文本，按规则挑出匹配的片段；规则宽了多挑，窄了漏挑',
    pros: ['零依赖'],
    cons: ['规则复杂后难维护'],
    pays: '时间：调规则',
    not_suitable: '输入格式经常变',
    source: 'ai',
  }
  assert.deepEqual(validateOptions('p1', [good, { ...good, name: '状态机' }]), [])
  assert.ok(validateOptions('p1', [good]).some(e => /2-4 个方案/.test(e)))
  assert.ok(validateOptions('p1', [good, { ...good, name: 'x', cons: [] }]).some(e => /cons/.test(e)))
  assert.ok(validateOptions('p1', [good, { ...good, name: 'y', not_suitable: '' }]).some(e => /not_suitable/.test(e)))
  assert.ok(validateOptions('p1', [good, { ...good, name: 'z', source: 'github' }]).some(e => /stars/.test(e)))
})

t('renderOptionCard: 六段齐全且不带排序词', () => {
  const card = renderOptionCard({
    name: '正则匹配', analogy: '像清单', behavior: '给文本还片段',
    pros: ['零依赖'], cons: ['难维护'], pays: '时间', not_suitable: '格式多变', source: 'ai',
  })
  for (const k of ['这是什么', '用起来是什么样', '好处', '代价', '你要付出', '不适合', '来源：AI']) {
    assert.ok(card.includes(k), `缺 ${k}`)
  }
  assert.ok(!/推荐|首选|综合最优/.test(card))
})

t('renderGate: 打印确认码与三条确认命令', () => {
  const s = createState('测试需求')
  s.parts = structuredClone(PARTS)
  s.ratings = structuredClone(RATINGS)
  const { code } = openGate(s, 'p1')
  const view = renderGate(s, 'p1', code)
  assert.ok(view.includes(code))
  assert.ok(view.includes('--decision accept'))
  assert.ok(view.includes('--decision change'))
  assert.ok(view.includes('--decision drop'))
})

t('state: 保存后可读回，目录自动创建', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-test-'))
  const s = createState('落盘测试')
  saveState(dir, s)
  const back = loadState(dir)
  assert.equal(back.requirement, '落盘测试')
  assert.ok(fs.existsSync(path.join(dir, '.parts', 'state.json')))
})

t('renderReport: 含零件表、下一步与方案卡片', () => {
  const s = createState('报告测试')
  s.parts = structuredClone(PARTS)
  s.ratings = structuredClone(RATINGS)
  const report = renderReport(s)
  assert.ok(report.includes('零件总表'))
  assert.ok(report.includes('下一步'))
  assert.ok(report.includes('gate'))
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
