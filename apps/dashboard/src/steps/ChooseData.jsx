import { datasets } from '../datasets.js'

export function ChooseData({ selected, onChoose, onNext }) {
  return (
    <section className="panel-content">
      <h2>Choose a dataset</h2>
      <div className="choice-list">
        {datasets.map(dataset => (
          <button className="choice" type="button" key={dataset.id} aria-pressed={dataset.id === selected}
            onClick={() => onChoose(dataset.id)}>
            <strong>{dataset.name}</strong><small>{dataset.detail}</small>
          </button>
        ))}
      </div>
      <button className="primary" type="button" onClick={onNext}>Add widgets</button>
    </section>
  )
}
