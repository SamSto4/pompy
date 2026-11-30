import type { Register } from 'claude-code'

import { notch } from './notch'

// Pompy in Claude Code: one small band above the prompt box. Everything else lives in the
// Pompy platform (the local web app), which the band's "◆ Pompy" button opens.
export const register: Register = on => {
  notch(on)
}
