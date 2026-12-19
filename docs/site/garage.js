const seed = [['Fuel', 318050], ['Wash', 95000], ['Parking', 20000], ['Service', 670000]]
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'RUB', currencyDisplay: 'narrowSymbol' })
const money = cents => currency.format(cents / 100)
const form = document.querySelector('#log')
const amount = document.querySelector('#amount')
const category = document.querySelector('#category')
let total, recent, timeout, deadline

function render(message) {
  document.querySelector('#total').textContent = money(total)
  document.querySelector('#expenses').replaceChildren(...recent.map(([label, cents]) => {
    const row = document.createElement('li')
    const value = document.createElement('span')
    value.textContent = money(cents)
    row.append(label, value)
    return row
  }))
  document.querySelector('#status').textContent = message
}

function reset(message) {
  form.reset()
  recent = seed
  total = seed.reduce((sum, [, cents]) => sum + cents, 0)
  render(message)
  refresh()
}

function refresh() {
  clearTimeout(timeout)
  deadline = Date.now() + 600000
  timeout = setTimeout(() => reset('Sample reset after inactivity.'), 600000)
}

form.addEventListener('submit', event => {
  event.preventDefault()
  const cents = Math.round(amount.valueAsNumber * 100)
  total += cents
  recent = [[category.value, cents], ...recent.slice(0, 3)]
  render(`Added ${money(cents)} for ${category.value.toLowerCase()}. Total ${money(total)}.`)
})
document.querySelector('#reset').addEventListener('click', () => reset('Original sample restored.'))
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() >= deadline) reset('Sample reset after inactivity.')
})
for (const event of ['pointerdown', 'keydown', 'input']) document.addEventListener(event, refresh)
form.hidden = false
reset('')

const motion = matchMedia('(prefers-reduced-motion: reduce)')
const arrival = document.querySelector('#arrival')
if (!motion.matches) {
  arrival.src = matchMedia('(max-width: 640px)').matches ? 'checkin-enter-sm.mp4' : 'checkin-enter.mp4'
  arrival.addEventListener('playing', () => { arrival.hidden = false })
  arrival.addEventListener('ended', () => { arrival.hidden = true })
  motion.addEventListener('change', () => {
    if (motion.matches) {
      arrival.pause()
      arrival.hidden = true
    }
  })
  arrival.play().catch(() => { arrival.hidden = true })
}
