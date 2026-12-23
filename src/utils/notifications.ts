import { Notify } from 'quasar'

// Error notifications

function negativeNotify(text: string) {
  Notify.create({
    message: text,
    classes: 'text-center',
    color: 'negative',
  })
}

export function errorNotify(err: { response?: unknown; message: string }) {
  console.error('Finney operation failed')
  negativeNotify(err.message)
}

// Info notifications

export function infoNotify(text: string) {
  Notify.create({
    message: text,
    classes: 'text-center',
    color: 'accent',
  })
}

export function addressCopiedNotify() {
  infoNotify('Address copied to clipboard.')
}

export function insufficientStampNotify() {
  infoNotify('Stamp is too small, receiver will not be notified.')
}

export function seedCopiedNotify() {
  infoNotify('Your secret name has been saved to your clipboard.')
}

export function sentTransactionNotify(txId?: string) {
  const action = {
    label: 'View',
    color: 'secondary',
    handler: () => {
      if (txId) {
        window.url.open(`https://explorer.e.cash/tx/${txId}`)
      }
    },
  }
  const actions = txId ? [action] : []

  Notify.create({
    message: 'Sent transaction',
    classes: 'text-center',
    color: 'accent',
    actions,
  })
}
export function desktopNotify(
  title: string,
  body: string,
  icon: string,
  callback: () => void,
) {
  const notify = new Notification(title, {
    body,
    icon,
  })

  notify.onclick = () => {
    callback()
  }
}
