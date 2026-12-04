import { useEffect, useState } from 'react'

export function useNetworkSim(engine) {
  const [simState, setSimState] = useState(engine.getNetworkSimState)
  useEffect(() => engine.onNetworkSimChange(setSimState), [engine])
  return [simState, engine.setNetworkSimulation]
}
