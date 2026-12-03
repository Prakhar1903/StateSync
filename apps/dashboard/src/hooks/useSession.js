import { useEffect, useState } from 'react'

export function useSession(engine) {
  const [state, setState] = useState(engine.getSession)

  useEffect(() => {
    const read = () => setState(engine.getSession())
    engine.session.on('update', read)
    read()
    return () => engine.session.off('update', read)
  }, [engine])

  return state
}
