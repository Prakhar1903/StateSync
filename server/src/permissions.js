export const roles = Object.freeze({ alice: 'editor', bob: 'viewer' })

export function roleFor(userId) {
  return Object.hasOwn(roles, userId) ? roles[userId] : 'viewer'
}
