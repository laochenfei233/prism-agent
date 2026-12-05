import { clientBundle } from '../../client/tsdown.client.ts'

export default clientBundle(import.meta.dirname, ['lib/types/index.js', 'lib/types/admission.js', 'lib/types/web.js'], { hostPhase: true })
