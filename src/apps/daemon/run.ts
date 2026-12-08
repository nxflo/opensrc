// Daemon entry point — spawned as a detached background process
import { main } from './index.js'

main().catch((err) => {
  console.error('[nxflo daemon]', err)
  process.exit(1)
})
