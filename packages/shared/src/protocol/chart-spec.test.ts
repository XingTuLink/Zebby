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

test('未知顶层键被拒（白名单）', () => {
  expect(chartSpecSchema.safeParse({ ...barSpec, dataset: {} }).success).toBe(false)
  expect(chartSpecSchema.safeParse({ ...barSpec, animation: true }).success).toBe(false)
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

test('函数与对象数据点被拒', () => {
  expect(
    chartSpecSchema.safeParse({ series: [{ type: 'bar', data: [() => 1] }] }).success,
  ).toBe(false)
  expect(
    chartSpecSchema.safeParse({ series: [{ type: 'bar', data: [{ value: 1 }] }] }).success,
  ).toBe(false)
})

test('未知顶层 series 字段被拒', () => {
  expect(
    chartSpecSchema.safeParse({ series: [{ type: 'bar', data: [1], encode: {} }] }).success,
  ).toBe(false)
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

test('tooltip 只接受布尔值', () => {
  expect(
    chartSpecSchema.safeParse({ ...barSpec, tooltip: { trigger: 'axis' } }).success,
  ).toBe(false)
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
