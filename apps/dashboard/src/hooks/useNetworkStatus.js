import { useEffect, useState } from 'react'

export function useNetworkStatus(engine) {
  const [status, setStatus] = useState({
    online: navigator.onLine,
    synced: false,
    pendingChanges: 0,
    pendingActionsCount: 0,
    pendingBatchesCount: 0,
    pendingActions: [],
  })
  useEffect(() => engine.onNetworkChange(setStatus), [engine])
  return status
}
