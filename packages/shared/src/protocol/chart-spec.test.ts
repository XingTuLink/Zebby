import { expect, test } from 'bun:test'
import {
  CHART_POINTS_MAX,
  chartSpecSchema,
  parseChartSpecJson,
} from '../index.js'

const barSpec = {
  title: { text: '各月销量' },
  xAxis: { type: 'category', data: ['一月', '二月', '三月'] },
  yAxis: { type: 'value', name: '件' },
  tooltip: true,
  series: [{ name: '销量', type: 'bar', data: [12, 34, 28] }],
}

test('合法的 bar 规格通过校验', () => {
  expect(chartSpecSchema.safeParse(barSpec).success).toBe(true)
})

test('轴 max/min、label.position、label 颜色与圆角通过校验', () => {
  const horizontalBar = {
    title: { text: '可得性', subtext: '0-100' },
    tooltip: true,
    grid: { left: 120, right: 40, top: 70, bottom: 40 },
    xAxis: { type: 'value', max: 100, name: '可查程度' },
    yAxis: { type: 'category', data: ['营收', '工商信息'] },
    series: [
      {
        type: 'bar',
        data: [0, 100],
        itemStyle: { color: '#1f5eff', borderRadius: 4 },
        label: { show: true, position: 'right', formatter: '{c}', color: 'text', fontSize: 12 },
      },
    ],
  }
  expect(chartSpecSchema.safeParse(horizontalBar).success).toBe(true)
  // 位置只认纯字母关键字
  expect(
    chartSpecSchema.safeParse({
      series: [{ type: 'bar', data: [1], label: { position: 'url(#x)' } }],
    }).success,
  ).toBe(false)
})

test('双轴柱线图：系列 yAxisIndex 被接受（模型真实输出回归）', () => {
  const dualAxis = {
    title: { text: '示例数据：一周任务量与平均耗时（虚构）' },
    tooltip: true,
    legend: {},
    grid: {},
    color: ['#4c8bf5', '#f5954c'],
    xAxis: { type: 'category', data: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] },
    yAxis: [
      { type: 'value', name: '任务数' },
      { type: 'value', name: '耗时(h)' },
    ],
    series: [
      { name: '完成任务', type: 'bar', data: [12, 18, 15, 22, 20, 9, 6] },
      { name: '平均耗时', type: 'line', yAxisIndex: 1, data: [2.1, 2.8, 2.4, 3.2, 3.0, 1.5, 1.1] },
    ],
  }
  expect(parseChartSpecJson(JSON.stringify(dualAxis)).ok).toBe(true)
  // 轴索引只允许 0/1，越界仍拒绝
  expect(
    chartSpecSchema.safeParse({ series: [{ type: 'bar', data: [1], yAxisIndex: 3 }] }).success,
  ).toBe(false)
})

test('未知顶层键被忽略，不影响已知字段渲染', () => {
  expect(chartSpecSchema.safeParse({ ...barSpec, dataset: {} }).success).toBe(true)
  expect(chartSpecSchema.safeParse({ ...barSpec, animation: true }).success).toBe(true)
  const parsed = chartSpecSchema.safeParse({ ...barSpec, dataset: {} })
  expect(parsed.success && 'dataset' in parsed.data).toBe(false)
})

test('系列类型只允许 bar/line/pie/scatter', () => {
  expect(
    chartSpecSchema.safeParse({ series: [{ type: 'line', data: [1, 2] }] }).success,
  ).toBe(true)
  expect(
    chartSpecSchema.safeParse({ series: [{ type: 'graph', data: [1] }] }).success,
  ).toBe(false)
  expect(chartSpecSchema.safeParse({ series: [] }).success).toBe(false)
})

test('函数数据点被拒，{value} 简写被还原', () => {
  expect(
    chartSpecSchema.safeParse({ series: [{ type: 'bar', data: [() => 1] }] }).success,
  ).toBe(false)
  const parsed = chartSpecSchema.safeParse({ series: [{ type: 'bar', data: [{ value: 1 }] }] })
  expect(parsed.success).toBe(true)
  expect(parsed.success && parsed.data.series[0]?.data).toEqual([1])
})

test('series 未知字段被忽略', () => {
  const parsed = chartSpecSchema.safeParse({
    series: [{ type: 'bar', data: [1], encode: {}, markLine: {} }],
  })
  expect(parsed.success).toBe(true)
  expect(parsed.success && 'encode' in parsed.data.series[0]!).toBe(false)
})

test('数据点总数超限被拒', () => {
  const tooMany = Array.from({ length: CHART_POINTS_MAX + 1 }, (_, i) => i)
  expect(chartSpecSchema.safeParse({ series: [{ type: 'line', data: tooMany }] }).success).toBe(
    false,
  )
})

test('颜色只接受 #rgb/#rrggbb 或语义 token', () => {
  expect(chartSpecSchema.safeParse({ color: ['#0f0', 'series-1'], series: [{ type: 'bar', data: [1] }] }).success).toBe(true)
  expect(
    chartSpecSchema.safeParse({ color: ['red', 'url(javascript:1)'], series: [{ type: 'bar', data: [1] }] }).success,
  ).toBe(false)
  expect(
    chartSpecSchema.safeParse({
      series: [{ type: 'bar', data: [1], itemStyle: { color: 'brand' } }],
    }).success,
  ).toBe(true)
})

test('tooltip 对象写法降级为 true，其它非法值仍拒绝', () => {
  expect(
    chartSpecSchema.safeParse({ ...barSpec, tooltip: { trigger: 'axis' } }).success,
  ).toBe(true)
  expect(chartSpecSchema.safeParse({ ...barSpec, tooltip: 'yes' }).success).toBe(false)
})

test('真实输出回归：双轴柱线图与饼图的 legend.data 不再导致整块失败', () => {
  const dualAxis = {
    title: { text: '示例：一周提问量与满意度' },
    tooltip: true,
    legend: { data: ['提问数', '满意度'] },
    grid: { left: '12%', right: '12%' },
    xAxis: { type: 'category', data: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] },
    yAxis: [
      { type: 'value', name: '提问数' },
      { type: 'value', name: '满意度', min: 0, max: 100 },
    ],
    series: [
      { name: '提问数', type: 'bar', yAxisIndex: 0, data: [12, 18, 9, 24, 31, 14, 6] },
      { name: '满意度', type: 'line', yAxisIndex: 1, data: [72, 78, 70, 85, 91, 88, 80] },
    ],
    color: ['#5b8ff9', '#f6bd16'],
  }
  const pie = {
    title: { text: '示例：我的时间去哪了' },
    tooltip: true,
    legend: { data: ['写代码', '读文件', '查资料', '吹水'] },
    series: [
      {
        name: '时间占比',
        type: 'pie',
        data: [
          { name: '写代码', value: 40 },
          { name: '读文件', value: 25 },
          { name: '查资料', value: 20 },
          { name: '吹水', value: 15 },
        ],
        label: { show: true, position: 'inside' },
      },
    ],
    color: ['#5b8ff9', '#5ad8a6', '#f6bd16', '#e8684a'],
  }

  const dual = parseChartSpecJson(JSON.stringify(dualAxis))
  expect(dual.ok).toBe(true)
  if (dual.ok) {
    expect(dual.spec.legend).toEqual({})
    expect(dual.spec.series[1]?.yAxisIndex).toBe(1)
  }
  expect(parseChartSpecJson(JSON.stringify(pie)).ok).toBe(true)
})

test('常见 ECharts 习惯字段整体容错：未知键忽略、{value} 还原、单色转色板', () => {
  const messy = {
    tooltip: { trigger: 'axis', formatter: '{b}' },
    legend: { data: ['销量'], bottom: 0 },
    grid: { left: '3%', containLabel: true, show: true },
    xAxis: {
      type: 'category',
      data: [{ value: '一月' }, { value: '二月' }],
      axisLabel: { interval: 0 },
    },
    yAxis: { type: 'value', axisTick: { show: false } },
    color: '#5b8ff9',
    series: [{ name: '销量', type: 'bar', data: [{ value: 12 }, 20], encode: {}, markLine: {} }],
    toolbox: {},
    animation: true,
  }
  const parsed = parseChartSpecJson(JSON.stringify(messy))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) return
  expect(parsed.spec.tooltip).toBe(true)
  expect(parsed.spec.color).toEqual(['#5b8ff9'])
  expect(parsed.spec.series[0]?.data).toEqual([12, 20])
  expect('data' in (parsed.spec.legend ?? {})).toBe(false)
  const xAxis = Array.isArray(parsed.spec.xAxis) ? parsed.spec.xAxis[0] : parsed.spec.xAxis
  expect(xAxis?.data).toEqual(['一月', '二月'])
})

test('parseChartSpecJson 区分 JSON 语法错误与规格非法', () => {
  const broken = parseChartSpecJson('{oops')
  expect(broken.ok).toBe(false)
  if (!broken.ok) expect(broken.error).toBe('chart.jsonInvalid')

  const invalidType = parseChartSpecJson(JSON.stringify({ series: [{ type: 'graph', data: [] }] }))
  expect(invalidType.ok).toBe(false)

  const ok = parseChartSpecJson(JSON.stringify(barSpec))
  expect(ok.ok).toBe(true)
  if (ok.ok) expect(ok.spec.series[0]?.type).toBe('bar')
})
