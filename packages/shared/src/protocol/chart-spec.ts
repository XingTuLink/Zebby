import { z } from 'zod'

/**
 * 图表规格：模型在 ```chart 围栏里输出的 ECharts option JSON 子集。
 * 只做白名单校验——未知顶层键、函数、超量数据、非法颜色一律拒绝，
 * 前端校验失败时回退为代码块（绝不执行模型产出的脚本）。
 */

/** 单个字符串字段上限（标题、轴名、图例等） */
export const CHART_STRING_MAX = 200
/** 全部系列的数据点总数上限 */
export const CHART_POINTS_MAX = 5000
/** 系列数量上限 */
export const CHART_SERIES_MAX = 20
/** 色板长度上限 */
export const CHART_COLORS_MAX = 10

/** 支持的图表类型；其余类型一律拒绝，避免引入未注册的 ECharts 模块 */
export const chartSeriesTypeSchema = z.enum(['bar', 'line', 'pie', 'scatter'])
export type ChartSeriesType = z.infer<typeof chartSeriesTypeSchema>

/** 语义色 token：前端按明暗主题解析为具体色值 */
export const chartColorTokenSchema = z.enum([
  'brand',
  'accent',
  'text',
  'muted',
  'grid',
  'series-1',
  'series-2',
  'series-3',
  'series-4',
])

/** 颜色：只接受 #rgb / #rrggbb 或语义 token，杜绝任意 CSS 注入 */
export const chartColorSchema = z.union([
  z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, 'chart.colorInvalid'),
  chartColorTokenSchema,
])
export type ChartColor = z.infer<typeof chartColorSchema>

const chartString = z.string().max(CHART_STRING_MAX)
const chartNumber = z.number().finite()
/** 位置类字段：ECharts 允许数字或百分比/关键字字符串 */
const chartPosition = z.union([chartNumber, chartString])

/** 只认普通对象，数组/null 等原样交给 schema 判断 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 数据点归一化：{value} 这类简写还原为值本身；{name,value} 交给 schema 保留 */
function normalizeDatum(datum: unknown): unknown {
  if (!isPlainObject(datum) || !('value' in datum)) return datum
  if ('name' in datum) return datum
  return datum.value
}

/** 轴归一化：轴数据里的 {value} 简写统一还原，其余字段交给 schema（未知键会被丢弃） */
function normalizeAxis(axis: unknown): unknown {
  if (!isPlainObject(axis) || !Array.isArray(axis.data)) return axis
  return { ...axis, data: axis.data.map(normalizeDatum) }
}

/**
 * 宽松归一化：模型输出常带 ECharts 的"习惯写法"（legend.data、tooltip 对象等）。
 * 前端是从解析结果重建 option 的，这些字段本来就不会透传给 ECharts，
 * 因此丢弃/降级比整块报错更划算；颜色、位置关键字、类型与数据量仍由 schema 严格把关。
 */
export function normalizeChartSpec(input: unknown): unknown {
  if (!isPlainObject(input)) return input
  const next: Record<string, unknown> = { ...input }

  // legend.data：图例项自动取自 series.name，模型多写一份反而可能对不上
  if (isPlainObject(next.legend) && 'data' in next.legend) {
    const legend = { ...next.legend }
    delete legend.data
    next.legend = legend
  }
  // tooltip：只支持开关；对象写法降级为 true，trigger 由前端按图表类型决定
  if (isPlainObject(next.tooltip)) next.tooltip = true
  // color：单个颜色字符串按一元色板处理
  if (typeof next.color === 'string') next.color = [next.color]

  for (const key of ['xAxis', 'yAxis'] as const) {
    const axis = next[key]
    if (isPlainObject(axis)) next[key] = normalizeAxis(axis)
    else if (Array.isArray(axis)) next[key] = axis.map(normalizeAxis)
  }

  if (Array.isArray(next.series)) {
    next.series = next.series.map((series) =>
      isPlainObject(series) && Array.isArray(series.data)
        ? { ...series, data: series.data.map(normalizeDatum) }
        : series,
    )
  }
  return next
}

const chartTitleSchema = z.object({
  text: chartString.optional(),
  subtext: chartString.optional(),
  left: chartPosition.optional(),
  top: chartPosition.optional(),
})

const chartDatumSchema = z.union([
  chartNumber,
  chartString,
  z.null(),
  z.object({ name: chartString, value: chartNumber }),
])

const chartAxisSchema = z
  .object({
    type: z.enum(['category', 'value']).optional(),
    name: chartString.optional(),
    data: z.array(chartDatumSchema).max(CHART_POINTS_MAX).optional(),
    boundaryGap: z.boolean().optional(),
    /** 轴的取值范围与步长：模型常用 max 表示“满分 100”这类刻度 */
    max: chartNumber.optional(),
    min: chartNumber.optional(),
    axisLabel: z
      .object({
        show: z.boolean().optional(),
        rotate: chartNumber.optional(),
        color: chartColorSchema.optional(),
      })
      .optional(),
    splitLine: z.object({ show: z.boolean().optional() }).optional(),
  })

const chartSeriesSchema = z
  .object({
    name: chartString.optional(),
    type: chartSeriesTypeSchema,
    data: z.array(chartDatumSchema).max(CHART_POINTS_MAX),
    /** 双轴图里系列绑定到第几条坐标轴（0/1）；缺省 0 */
    xAxisIndex: z.number().int().min(0).max(1).optional(),
    yAxisIndex: z.number().int().min(0).max(1).optional(),
    /** 堆叠组名：同一组名的系列叠放 */
    stack: chartString.optional(),
    smooth: z.boolean().optional(),
    barWidth: chartNumber.optional(),
    /** 饼图半径与圆心，ECharts 允许字符串或数字数组 */
    radius: z.union([chartPosition, z.array(chartPosition).max(2)]).optional(),
    center: z.array(chartPosition).max(2).optional(),
    itemStyle: z
      .object({ color: chartColorSchema.optional(), borderRadius: chartNumber.optional() })
      .optional(),
    label: z
      .object({
        show: z.boolean().optional(),
        formatter: chartString.optional(),
        /** 位置只接受纯字母关键字（top/right/inside 等），杜绝任意 CSS */
        position: z.string().regex(/^[a-zA-Z]{1,20}$/, 'chart.labelPositionInvalid').optional(),
        color: chartColorSchema.optional(),
        fontSize: chartNumber.optional(),
      })
      .optional(),
    lineStyle: z.object({ width: chartNumber.optional() }).optional(),
  })

const chartLegendSchema = z
  .object({
    show: z.boolean().optional(),
    orient: z.enum(['horizontal', 'vertical']).optional(),
    left: chartPosition.optional(),
    right: chartPosition.optional(),
    top: chartPosition.optional(),
    bottom: chartPosition.optional(),
  })

const chartGridSchema = z.object({
  left: chartPosition.optional(),
  right: chartPosition.optional(),
  top: chartPosition.optional(),
  bottom: chartPosition.optional(),
  containLabel: z.boolean().optional(),
})

/**
 * 只校验已知字段；未知键在归一化/解析时被丢弃，不会透传给 ECharts。
 * 轴既可直接给对象，也可给长度 ≤2 的数组（双轴）。
 */
const chartSpecObjectSchema = z
  .object({
    title: chartTitleSchema.optional(),
    xAxis: z.union([chartAxisSchema, z.array(chartAxisSchema).max(2)]).optional(),
    yAxis: z.union([chartAxisSchema, z.array(chartAxisSchema).max(2)]).optional(),
    series: z.array(chartSeriesSchema).min(1).max(CHART_SERIES_MAX),
    legend: chartLegendSchema.optional(),
    tooltip: z.boolean().optional(),
    grid: chartGridSchema.optional(),
    color: z.array(chartColorSchema).max(CHART_COLORS_MAX).optional(),
  })
  .superRefine((value, ctx) => {
    const points = value.series.reduce((sum, series) => sum + series.data.length, 0)
    if (points > CHART_POINTS_MAX) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'chart.pointsTooMany',
        path: ['series'],
      })
    }
  })

/** 入口先做宽松归一化，再按白名单校验；常见 ECharts 习惯字段不再导致整块回退 */
export const chartSpecSchema = z.preprocess(normalizeChartSpec, chartSpecObjectSchema)
export type ChartSpec = z.infer<typeof chartSpecSchema>

export type ChartSpecParseResult =
  | { ok: true; spec: ChartSpec }
  | { ok: false; error: string }

/** 解析 ```chart 围栏正文：JSON 语法错误与规格非法分别给不同错误键 */
export function parseChartSpecJson(raw: string): ChartSpecParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, error: 'chart.jsonInvalid' }
  }
  const result = chartSpecSchema.safeParse(parsed)
  if (!result.success) {
    return { ok: false, error: result.error.issues[0]?.message ?? 'chart.invalid' }
  }
  return { ok: true, spec: result.data }
}
