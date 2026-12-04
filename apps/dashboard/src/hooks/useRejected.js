import { useEffect, useState } from 'react'

export function useRejected(engine) {
  const [rejected, setRejected] = useState(engine.getRejectedActions)
  useEffect(() => engine.onRejectedChange(setRejected), [engine])
  return rejected
}
