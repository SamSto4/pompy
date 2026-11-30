import type { Register } from 'claude-code'

import { notch } from './notch'
import { pane } from './pane'

// Pompy in Claude Code: the notch above the prompt box and the panel beside the chat, in one
// mod, so clicking the notch can open the panel.
export const register: Register = on => {
  notch(on)
  pane(on)
}
