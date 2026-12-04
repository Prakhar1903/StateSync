import { useEffect, useState } from 'react'

export function useConflicts(engine) {
  const [conflicts, setConflicts] = useState(engine.getConflicts)
  useEffect(() => engine.onConflictsChange(setConflicts), [engine])
  return conflicts
}
