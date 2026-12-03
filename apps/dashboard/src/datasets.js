const periods = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug']
const regions = ['West', 'East', 'North', 'West', 'South', 'East', 'West', 'North']

export const datasets = [
  { id: 'sales', name: 'Retail sales', detail: 'Revenue by month and region', metric: 'Revenue', unit: '$',
    values: [4200, 5700, 4700, 7600, 6500, 8600, 7300, 9400] },
  { id: 'traffic', name: 'Website traffic', detail: 'Visits by month and region', metric: 'Visits', unit: '',
    values: [2600, 5600, 4100, 6200, 5900, 8100, 7800, 9300] },
  { id: 'operations', name: 'Operations', detail: 'Fulfilled orders by month and region', metric: 'Orders', unit: '',
    values: [310, 430, 290, 380, 560, 490, 530, 670] },
]

export const datasetName = id => datasets.find(dataset => dataset.id === id)?.name ?? 'No dataset selected'

export function sampleData(id, filter) {
  const dataset = datasets.find(item => item.id === id) ?? datasets[0]
  const rows = dataset.values.map((value, index) => ({ value, month: periods[index], region: regions[index] }))
  const query = filter.trim().toLowerCase()
  const match = /^(region|month)\s*=\s*(.+)$/.exec(query)
  const filtered = query ? rows.filter(row => match
    ? row[match[1]].toLowerCase() === match[2]
    : [row.month, row.region, String(row.value)].some(value => value.toLowerCase().includes(query))) : rows
  return { rows: filtered, metric: dataset.metric, format: value => dataset.unit + value.toLocaleString('en-US') }
}
