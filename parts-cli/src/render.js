/**
 * render.js — 状态与卡片的人读视图（纯函数，不调模型）
 *
 * 方案卡片严格六段：这是什么 / 用起来是什么样 / 好处 / 代价 / 你要付出 / 不适合。
 * 不出现排序、推荐、评分；技术名词只留在方案名里。
 */
import { routePart, summarize } from './core.js'

const ROUTE_LABEL = {
  auto: '直接定',
  options: '看方案',
  human: '人定',
  unrated: '未评分',
}

const REV_LABEL = {
  cheap: '改了不心疼',
  interface: '影响接口',
  external: '有外部约束',
}

export function renderPartTable(state) {
  const { rows } = summarize(state)
  if (!rows.length) return '（还没有零件）'
  const lines = ['| 编号 | 零件 | 重要性 | 可逆性 | 处理 | 已确认 | 方案数 | 已定 |', '|---|---|---|---|---|---|---|---|']
  for (const r of rows) {
    lines.push(`| ${r.id} | ${r.title} | ${r.importance ?? '-'} | ${REV_LABEL[r.reversible] || r.reversible} | ${ROUTE_LABEL[r.route] || r.route} | ${r.gated ? '是' : '否'} | ${r.options || '-'} | ${r.decided || '-'} |`)
  }
  return lines.join('\n')
}

/** 单个方案卡片：字段顺序固定，方便横向比较。 */
export function renderOptionCard(option) {
  const lines = [`### 方案：${option.name}`]
  lines.push(`- 这是什么：${option.analogy}`)
  lines.push(`- 用起来是什么样：${option.behavior}`)
  lines.push(`- 好处：${option.pros.join('；')}`)
  lines.push(`- 代价：${option.cons.join('；')}`)
  lines.push(`- 你要付出：${option.pays}`)
  lines.push(`- 不适合：${option.not_suitable}`)
  if (option.source === 'github' && option.facts) {
    const f = option.facts
    lines.push(`- 来源：GitHub（${f.stars}★，最近提交 ${f.last_commit}，${f.license}）`)
  } else {
    lines.push('- 来源：AI 提出（没有外部项目佐证）')
  }
  return lines.join('\n')
}

/** 人工确认门：给出零件信息和确认指令。 */
export function renderGate(state, partId, code) {
  const part = state.parts.find(p => p.id === partId)
  const rating = state.ratings[partId]
  const route = routePart(part, rating)
  const lines = []
  lines.push(`## 确认零件 ${part.id}：${part.title}`)
  lines.push(`- 目标：${part.goal}`)
  lines.push(`- 验收：${part.acceptance.map(a => `• ${a}`).join(' ')}`)
  lines.push(`- 可逆性：${REV_LABEL[part.reversible] || part.reversible}`)
  lines.push(`- AI 评的重要性：${rating.importance}/5（${rating.reason}）`)
  lines.push(`- 处理方式：${ROUTE_LABEL[route] || route}`)
  lines.push('')
  lines.push('确认码：`' + code + '`')
  lines.push('请人运行下面其中一条（确认码只能由本次操作提供）：')
  lines.push(`  parts gate --part ${part.id} --confirm ${code} --decision accept`)
  lines.push(`  parts gate --part ${part.id} --confirm ${code} --decision change --note "要改什么"`)
  lines.push(`  parts gate --part ${part.id} --confirm ${code} --decision drop`)
  return lines.join('\n')
}

/** 完整报告：给人看，也给存档。 */
export function renderReport(state) {
  const out = []
  out.push(`# 零件拆解报告：${state.id}`)
  out.push('')
  out.push(`需求：${state.requirement}`)
  out.push('')
  out.push('## 零件总表')
  out.push(renderPartTable(state))

  const { next } = summarize(state)
  if (next) {
    out.push('')
    out.push(`## 下一步\n${next.step}：${next.message}`)
  }

  const optionParts = state.parts.filter(p => state.options[p.id])
  if (optionParts.length) {
    out.push('')
    out.push('## 方案对比')
    for (const p of optionParts) {
      out.push('')
      out.push(`### ${p.id} ${p.title}`)
      for (const o of state.options[p.id]) {
        out.push('')
        out.push(renderOptionCard(o))
      }
    }
  }

  if (Object.keys(state.decisions).length) {
    out.push('')
    out.push('## 已定的方案')
    for (const [id, d] of Object.entries(state.decisions)) {
      out.push(`- ${id} → ${d.option}（理由：${d.reason}）`)
    }
  }
  return out.join('\n')
}
