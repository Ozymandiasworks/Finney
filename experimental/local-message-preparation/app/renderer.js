const text = document.getElementById('message')
const button = document.getElementById('prepare')
const status = document.getElementById('status')
const attempts = document.getElementById('attempts')
const history = document.getElementById('history')
let calls = 0
let exhausted = false

button.addEventListener('click', async () => {
  if (button.disabled || calls >= 20 || exhausted) return
  calls++
  attempts.textContent = "This window's submission attempts: " + calls + '/20.'
  button.disabled = true
  text.disabled = true
  status.textContent = 'Preparing locally…'
  try {
    const result = await window.localPreparation.prepare(text.value)
    status.textContent = result.ok
      ? 'Prepared locally. Artifact ' + result.artifactId + ' · ' + result.ciphertextBytes + ' encrypted bytes · local comparison verified.'
      : 'Preparation failed: ' + result.code
    if (result.ok && history.children.length < 20) {
      const row = document.createElement('li')
      row.textContent = (history.children.length + 1) + ' · Artifact ' + result.artifactId +
        ' · ' + result.ciphertextBytes + ' encrypted bytes · Verified locally at preparation.'
      history.appendChild(row)
    }
    if (result.code === 'LIMIT' || result.code === 'CLOSED') exhausted = true
  } catch { status.textContent = 'Preparation failed.' }
  finally {
    text.value = ''
    text.disabled = calls >= 20 || exhausted
    button.disabled = calls >= 20 || exhausted
    if (calls >= 20) status.textContent += ' This window has used its 20 submission attempts. Close the window.'
    else if (exhausted) status.textContent += ' Further preparations are unavailable. Close the window.'
  }
})
