import { useEffect, useState } from 'react'

export function useMetrics(engine) {
  const [metrics, setMetrics] = useState(engine.getMetrics)
  useEffect(() => engine.onMetricsChange(setMetrics), [engine])
  return metrics
}
