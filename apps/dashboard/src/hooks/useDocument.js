import { useEffect, useMemo, useState } from 'react'
import { createDocumentState } from '@statesync/core'

export function useDocument(engine) {
  const [doc, setDoc] = useState(engine.getDoc)

  useEffect(() => engine.onDocChange(nextDoc => setDoc(nextDoc)), [engine])

  const document = useMemo(
    () => createDocumentState(doc, engine.logEvent, engine.canEdit, engine.deviceId),
    [doc, engine],
  )
  const [state, setState] = useState(document.read)

  useEffect(() => {
    const read = () => setState(document.read())
    doc.on('update', read)
    read()
    return () => doc.off('update', read)
  }, [doc, document])

  return [state, document]
}
