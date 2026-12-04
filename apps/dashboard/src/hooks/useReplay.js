import { useEffect, useRef, useState } from 'react'

export function useReplay(engine) {
  const [selectedDeviceId, setSelectedDeviceId] = useState(engine.deviceId)
  const deviceRef = useRef(selectedDeviceId)
  deviceRef.current = selectedDeviceId

  const [timeline, setTimeline] = useState(() => engine.getReplayTimeline(selectedDeviceId))

  useEffect(() => {
    return engine.onReplayChange(setTimeline, () => deviceRef.current)
  }, [engine])

  function changeDevice(nextDeviceId) {
    deviceRef.current = nextDeviceId
    setSelectedDeviceId(nextDeviceId)
    setTimeline(engine.getReplayTimeline(nextDeviceId))
  }

  return {
    timeline,
    selectedDeviceId: timeline.selectedDeviceId || selectedDeviceId,
    setSelectedDeviceId: changeDevice,
  }
}
