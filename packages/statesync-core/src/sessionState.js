export const draftOrigin = Symbol('draft edit')

export function createSessionState(session, dashboardId) {
  const state = session.getMap('state')

  return {
    getSession() {
      return {
        dashboardId,
        workflowStep: 1,
        selectedWidgetId: null,
        canvasScroll: { x: 0, y: 0 },
        draft: null,
        role: null,
        ...state.toJSON(),
      }
    },
    setSession(patch) {
      const origin = Object.hasOwn(patch, 'draft') ? draftOrigin : undefined
      session.transact(() => {
        for (const [key, value] of Object.entries(patch)) {
          if (JSON.stringify(state.get(key)) !== JSON.stringify(value)) state.set(key, value)
        }
      }, origin)
    },
  }
}
