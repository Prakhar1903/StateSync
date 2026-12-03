import { useEffect, useState } from 'react'

export function useNetworkStatus(engine) {
  const [status, setStatus] = useState({ online: navigator.onLine, synced: false, pendingChanges: 0 })
  useEffect(() => engine.onNetworkChange(setStatus), [engine])
  return status
}
