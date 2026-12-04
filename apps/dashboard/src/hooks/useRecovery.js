import { useEffect, useState } from 'react'

export function useRecovery(engine) {
  const [recovery, setRecovery] = useState(engine.getRecovery)
  useEffect(() => engine.onRecoveryChange(setRecovery), [engine])
  return recovery
}
