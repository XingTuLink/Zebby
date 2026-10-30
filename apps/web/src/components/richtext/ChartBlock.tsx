import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { EChartsCoreOption, EChartsType } from 'echarts/core'
import { parseChartSpecJson, type ChartColor, type ChartSpec } from '@zebby/shared'
import { useIsDarkMode } from '../../lib/theme.js'
import { CodeBlock } from './CodeBlock.js'

/** 图表高度：气泡内固定视口，避免与相邻文本抢空间 */
const CHART_HEIGHT = 260

/** 系列调色板：与品牌色同族，明暗各一套 */
const SERIES_LIGHT = ['#0071e3', '#34c759', '#ff9500', '#af52de']
const SERIES_DARK = ['#2997ff', '#30d158', '#ffb340', '#bf5af2']

/** 语义颜色 token → CSS 变量 */
const TOKEN_VAR: Record<string, string> = {
  brand: '--color-accent',
  accent: '--color-accent',
  text: '--color-text-primary',
  muted: '--color-text-tertiary',
  grid: '--color-border',
}

function readVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function resolveColor(color: ChartColor, dark: boolean): string {
  if (color.startsWith('#')) return color
  const seriesIndex = /^series-([1-4])$/.exec(color)
  const palette = dark ? SERIES_DARK : SERIES_LIGHT
  if (seriesIndex) return palette[Number(seriesIndex[1]) - 1] ?? palette[0] ?? '#0071e3'
  const varName = TOKEN_VAR[color]
  return varName ? readVar(varName, '#0071e3') : '#0071e3'
}

/** 单轴规格：schema 允许对象或长度 ≤2 的数组（双轴） */
type AxisSpec = NonNullable<ChartSpec['xAxis']>
type ArrayElement<T> = T extends readonly (infer U)[] ? U : T
type SingleAxis = ArrayElement<AxisSpec>
type AxisConfig = Record<string, unknown> | Record<string, unknown>[]

/** 给轴补上跟随主题的文字与网格线颜色；模型只写数据，不写配色 */
function styleAxis(
  axis: SingleAxis,
  labelColor: string,
  lineColor: string,
  dark: boolean,
): Record<string, unknown> {
  const label = axis.axisLabel ?? {}
  return {
    ...axis,
    axisLabel: { ...label, color: label.color ? resolveColor(label.color, dark) : labelColor },
    axisLine: { lineStyle: { color: lineColor } },
    splitLine: { ...(axis.splitLine ?? {}), lineStyle: { color: lineColor } },
  }
}

/** 把白名单规格翻译成 ECharts option：只注入主题配色，不改动模型给的数据 */
function buildOption(spec: ChartSpec, dark: boolean): EChartsCoreOption {
  const text = readVar('--color-text-primary', dark ? '#e8e8ea' : '#1d1d1f')
  const secondary = readVar('--color-text-secondary', dark ? '#9a9aa0' : '#6e6e73')
  const line = readVar('--color-border', dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)')
  const surface = readVar('--color-surface', dark ? '#1d1d22' : '#ffffff')

  const axes = (raw: ChartSpec['xAxis']): AxisConfig | undefined => {
    if (!raw) return undefined
    return Array.isArray(raw)
      ? raw.map((axis) => styleAxis(axis, secondary, line, dark))
      : styleAxis(raw, secondary, line, dark)
  }

  const hasPie = spec.series.some((series) => series.type === 'pie')
  const xAxis = axes(spec.xAxis)
  const yAxis = axes(spec.yAxis)

  const option: EChartsCoreOption = {
    textStyle: { color: text, fontFamily: 'inherit' },
    color: spec.color ? spec.color.map((color) => resolveColor(color, dark)) : [...(dark ? SERIES_DARK : SERIES_LIGHT)],
    ...(spec.title
      ? {
          title: {
            ...spec.title,
            textStyle: { color: text, fontWeight: 600 },
            subtextStyle: { color: secondary },
          },
        }
      : {}),
    ...(xAxis ? { xAxis } : {}),
    ...(yAxis ? { yAxis } : {}),
    grid: spec.grid ?? {
      left: 8,
      right: 12,
      top: spec.title ? 44 : 20,
      bottom: 8,
      containLabel: true,
    },
    ...(spec.legend ? { legend: { ...spec.legend, textStyle: { color: secondary } } } : {}),
    ...(spec.tooltip
      ? {
          tooltip: {
            trigger: hasPie ? 'item' : 'axis',
            backgroundColor: surface,
            borderColor: line,
            textStyle: { color: text },
          },
        }
      : {}),
    series: spec.series.map((series) => ({
      ...series,
      ...(series.itemStyle?.color
        ? { itemStyle: { ...series.itemStyle, color: resolveColor(series.itemStyle.color, dark) } }
        : {}),
      ...(series.label?.color
        ? { label: { ...series.label, color: resolveColor(series.label.color, dark) } }
        : {}),
    })),
  }
  return option
}

/** echarts 只加载一次：四类图表 + 组件 + canvas 渲染器，其余模块不注册 */
let echartsLoader: Promise<typeof import('echarts/core')> | null = null
function loadEcharts(): Promise<typeof import('echarts/core')> {
  if (!echartsLoader) {
    echartsLoader = (async () => {
      const [core, charts, components, renderers] = await Promise.all([
        import('echarts/core'),
        import('echarts/charts'),
        import('echarts/components'),
        import('echarts/renderers'),
      ])
      core.use([
        charts.BarChart,
        charts.LineChart,
        charts.PieChart,
        charts.ScatterChart,
        components.GridComponent,
        components.TooltipComponent,
        components.LegendComponent,
        components.TitleComponent,
        renderers.CanvasRenderer,
      ])
      return core
    })().catch((error: unknown) => {
      echartsLoader = null
      throw error
    })
  }
  return echartsLoader
}

/**
 * ```chart 围栏：正文是 ECharts option 的 JSON 子集。
 * 先过 shared 的白名单校验，非法或渲染失败一律回退代码块，绝不执行模型脚本。
 */
export function ChartBlock({ code }: { code: string }) {
  const { t } = useTranslation()
  const isDark = useIsDarkMode()
  const parsed = useMemo(() => parseChartSpecJson(code), [code])
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible || !parsed.ok) return
    const host = hostRef.current
    if (!host) return
    let cancelled = false
    let chart: EChartsType | null = null
    setFailed(false)
    void loadEcharts()
      .then((echarts) => {
        if (cancelled) return
        chart = echarts.init(host, undefined, { renderer: 'canvas' })
        chart.setOption(buildOption(parsed.spec, isDark))
        setReady(true)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => chart?.resize())
    observer?.observe(host)
    return () => {
      cancelled = true
      observer?.disconnect()
      chart?.dispose()
      setReady(false)
    }
  }, [visible, parsed, isDark])

  const fallback = (
    reason: string,
  ) => (
    <div className="my-2">
      <CodeBlock code={code} language="chart" />
      <div className="text-[11px] text-danger">{reason}</div>
    </div>
  )

  if (!parsed.ok) return fallback(t('richText.chartInvalid'))
  if (failed) return fallback(t('richText.chartInvalid'))

  return (
    <div className="relative my-2 rounded-card border border-line bg-surface p-2">
      <div ref={hostRef} className="w-full" style={{ height: CHART_HEIGHT }} />
      {!ready ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-tertiary">
          {t('common.loading')}
        </div>
      ) : null}
    </div>
  )
}
