import { useEffect, useState } from 'react'
import { healthResponseSchema, type HealthResponse } from '@zebby/shared'

type HealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; data: HealthResponse }
  | { kind: 'error'; message: string }

export function App() {
  const [state, setState] = useState<HealthState>({ kind: 'loading' })

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      // 前后端共用同一份 zod schema：协议漂移在运行时直接暴露
      .then((json) => setState({ kind: 'ok', data: healthResponseSchema.parse(json) }))
      .catch((e: unknown) => setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) }))
  }, [])

  return (
    <main className="card">
      <h1>Zebby</h1>
      <p className="muted">多模型评审室</p>
      {state.kind === 'loading' && <p className="muted">正在连接核心服务…</p>}
      {state.kind === 'ok' && (
        <p>
          <span className="ok">● 服务在线</span>
          <span className="muted">
            {' '}
            — {state.data.service}，协议 v{state.data.protocolVersion}
          </span>
        </p>
      )}
      {state.kind === 'error' && (
        <p>
          <span className="bad">● 服务不可达</span>
          <span className="muted"> — {state.message}</span>
        </p>
      )}
    </main>
  )
}
