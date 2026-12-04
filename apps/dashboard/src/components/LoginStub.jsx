import { useState } from 'react'

export function LoginStub({ userId, identity, role, onChange, onRoleChange }) {
  const [error, setError] = useState(null)
  const displayRole = identity?.role || role
  const isVerifiedAdmin = Boolean(
    identity?.verified && identity?.userId === 'carol' && identity?.role === 'admin'
  )
  const managedUsers = (identity?.users || []).filter(user => user.userId !== userId)

  async function handleRoleChange(targetUserId, nextRole) {
    setError(null)
    try {
      await onRoleChange(targetUserId, nextRole)
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <div className="identity-block">
      <div className="identity">
        <span className="avatar" aria-hidden="true">{userId[0].toUpperCase()}</span>
        <label htmlFor="user-selector">
          <span className="sr-only">Demo user</span>
          <select id="user-selector" value={userId} onChange={event => onChange(event.target.value)}>
            <option value="alice">Alice</option>
            <option value="bob">Bob</option>
            <option value="carol">Carol</option>
          </select>
          {displayRole && <span className="role">{displayRole}</span>}
        </label>
      </div>
      {isVerifiedAdmin && managedUsers.length > 0 && (
        <div className="admin-panel" aria-label="Admin role controls">
          <strong className="admin-title">Admin · Roles</strong>
          {managedUsers.map(user => (
            <div className="admin-row" key={user.userId}>
              <label htmlFor={`admin-role-${user.userId}`}>{user.name}</label>
              <select
                id={`admin-role-${user.userId}`}
                value={user.role}
                onChange={event => handleRoleChange(user.userId, event.target.value)}
              >
                <option value="editor">editor</option>
                <option value="viewer">viewer</option>
                <option value="admin">admin</option>
              </select>
            </div>
          ))}
          {error && <p className="admin-error" role="alert">{error}</p>}
        </div>
      )}
    </div>
  )
}
