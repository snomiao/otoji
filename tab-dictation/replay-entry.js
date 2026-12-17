// The private gateway only serves the existing screen.js and screen.css assets.
import './public/benchmark-audio.js'
import './public/replay-benchmark.js'
import './public/replay-codec.js'
import './public/replay-store.js'
import './public/replay-queue.js'
import './public/review.js'
import './public/replay-ui.js'
import './public/replay.js'
import './radio.js'
import './public/browser-polish.js'
import './public/translation.js'

import './public/second-pass.js'
import './public/voice-rules.js'
import './public/voice-private.js'
import './public/voice-router.js'
import './public/vad-compare.js'

import './public/chain-ui.js'
import {mountTurn} from './public/smart-turn.js'
import './browser/qwen-live.js'
import './public/live-panel.js'
window.otojiMountTurn=mountTurn

import './public/audio-inputs.js'
import './public/personal-samples.js'
import './public/wake-replay.js'
import {mountOptimizer} from './public/chain-optimizer.js'
window.otojiMountOptimizer=mountOptimizer
