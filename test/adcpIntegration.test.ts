import { describe, expect, test } from 'bun:test'
import { saveAdcpConnection } from '../src/core/integrations/adcp.js'

describe('ADCP integration safety', () => {
  test('rejects workspace-provided localhost buyer URLs before storage work', async () => {
    await expect(saveAdcpConnection('Client-A', {
      buyerUrl: 'http://localhost:8000',
      label: 'Local buyer',
    })).rejects.toThrow('Webhook URLs cannot target localhost or loopback addresses.')
  })

  test('rejects workspace-provided private buyer IPs before storage work', async () => {
    await expect(saveAdcpConnection('Client-A', {
      buyerUrl: 'http://10.0.0.12:8000',
      label: 'Private buyer',
    })).rejects.toThrow('Webhook URLs cannot target private or internal IP addresses.')
  })
})
