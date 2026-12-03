export function LoginStub({ userId, role, onChange }) {
  return (
    <div className="identity">
      <span className="avatar" aria-hidden="true">{userId[0].toUpperCase()}</span>
      <label>
        <span className="sr-only">Demo user</span>
        <select value={userId} onChange={event => onChange(event.target.value)}>
          <option value="alice">Alice</option>
          <option value="bob">Bob</option>
        </select>
        {role && <span className="role">{role}</span>}
      </label>
    </div>
  )
}
