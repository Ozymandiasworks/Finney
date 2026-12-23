import { defaultRelayUrl, networkName } from './constants'
import {
  isLocalDevelopmentUrl,
  LOCAL_DEVELOPMENT_TOKEN,
} from './local-development'

export async function pairedWalletRecord(
  kind: 'contact' | 'funding' | 'balance',
  owner: string,
) {
  if (
    networkName !== 'testnet' ||
    !owner.startsWith('ectest:') ||
    !isLocalDevelopmentUrl(defaultRelayUrl) ||
    !LOCAL_DEVELOPMENT_TOKEN
  )
    return null
  let response: Response
  try {
    response = await fetch(
      defaultRelayUrl + '/paired-' + kind + '/' + encodeURIComponent(owner),
      {
        headers: { Authorization: LOCAL_DEVELOPMENT_TOKEN },
        redirect: 'error',
        cache: 'no-store',
      },
    )
  } catch {
    return null
  }
  if (response.status === 404) return null
  if (!response.ok) throw Error('Unable to read the paired wallet record')
  return response.text()
}
