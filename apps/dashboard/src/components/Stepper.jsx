export const stepNames = ['Choose data', 'Add widgets', 'Configure', 'Publish']

export function Stepper({ current, onChange }) {
  return (
    <nav aria-label="Builder steps">
      <ol className="steps">
        {stepNames.map((name, index) => (
          <li key={name}>
            <button type="button" aria-current={current === index + 1 ? 'step' : undefined}
              onClick={() => onChange(index + 1)}>
              <span className="step-index">{index + 1}</span>{name}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  )
}
