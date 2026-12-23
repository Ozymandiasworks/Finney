function documentUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return undefined
  try {
    const url = new URL(rawUrl)
    url.hash = ''
    return url.href
  } catch {
    return undefined
  }
}

function createAppDocumentAdmission({ getWebContents, appUrl }) {
  const expectedDocument = documentUrl(appUrl)
  return event => {
    const target = getWebContents()
    const frame = event.senderFrame
    return Boolean(
      target && frame &&
      event.sender === target &&
      frame === target.mainFrame &&
      expectedDocument &&
      documentUrl(frame.url) === expectedDocument,
    )
  }
}

module.exports = { createAppDocumentAdmission }
