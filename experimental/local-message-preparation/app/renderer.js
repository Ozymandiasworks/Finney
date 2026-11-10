const text = document.getElementById('message')
const button = document.getElementById('prepare')
const status = document.getElementById('status')
let calls = 0

button.addEventListener('click', async () => {
  if (button.disabled || calls >= 20) return
  calls++
  button.disabled = true
  text.disabled = true
  status.textContent = 'Preparing locally…'
  try {
    const result = await window.localPreparation.prepare(text.value)
    status.textContent = result.ok
      ? 'Prepared locally. Artifact ' + result.artifactId + ' · ' + result.ciphertextBytes + ' encrypted bytes · local comparison verified.'
      : 'Preparation failed: ' + result.code
    if (result.code === 'LIMIT' || result.code === 'CLOSED') calls = 20
  } catch { status.textContent = 'Preparation failed.' }
  finally {
    text.value = ''
    text.disabled = calls >= 20
    button.disabled = calls >= 20
    if (calls >= 20) status.textContent += ' This run has reached its call limit. Close the window.'
  }
})
