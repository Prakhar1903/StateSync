import { useEffect, useMemo, useState } from 'react'
import { createDocumentState } from '@statesync/core'

export function useDocument(engine) {
  const document = useMemo(() => createDocumentState(engine.doc, engine.logEvent), [engine])
  const [state, setState] = useState(document.read)

  useEffect(() => {
    const read = () => setState(document.read())
    engine.doc.on('update', read)
    read()
    return () => engine.doc.off('update', read)
  }, [engine, document])

  return [state, document]
}
