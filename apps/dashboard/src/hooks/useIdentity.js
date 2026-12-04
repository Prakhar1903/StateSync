import { useEffect, useState } from 'react'

export function useIdentity(engine) {
  const [identity, setIdentity] = useState(engine.getIdentity)
  useEffect(() => engine.onIdentityChange(setIdentity), [engine])
  return identity
}
