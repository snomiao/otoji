# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
## [0.3.0] - 2026-12-30

### Bug Fixes
- Resolve saved rules before consuming fast send receipts *(dictation)*
- Guard TTS overlap without stopping mic or disabling barge-in *(dictation)*
- Expand two confirmed messages into a scoped reply rule *(dictation)*
- Acknowledge queued controls before input EOF *(dictation)*
- Scope controls and gate explicit test capture *(tray)*
- Show cancellation when PTT is released before startup *(tray)*
- Preserve and disclose the polishing charge basis *(mic)*
- Align polishing limits and refusals with account API *(mic)*
- Route polishing through account-billed Workers AI *(mic)*
- Restore locked tool executable metadata *(web)*

### CI
- Pin native Linux build to Ubuntu 24.04
- Pin native Linux build to Ubuntu 24.04
- Quote the offline tray test filter

### Documentation
- Describe automatic reply rules and playback limits *(dictation)*

### Features
- Retain independent guarded mic and system streams *(tray)*
- Wire guarded PID-targeted mic dictation attempts *(tray)*
- Correlate PTT finals and consume target commits once *(dictation)*
- Add standalone dictation userscript and setup pages *(mic)*
- Native macOS `say` provider *(tts)*
- External control socket and opt-in wake word *(tray)*

### Style
- Format Rust sources for CI

## [0.2.7] - 2026-12-29

### Performance
- Send the text before the recording is saved *(ptt)*
- Keep up with a long held recording *(ptt)*

## [0.2.6] - 2026-12-17

### Documentation
- Close streaming step 04 after app.js wiring *(todo)*
- Log streaming steps 01-04 evidence *(todo)*

## [0.2.5] - 2026-12-15

### Bug Fixes
- Send named voice commands in the Dot chat composer *(dictation)*
- Read quick replies after send confirmation *(dictation)*
- Preserve live named route through previews and disposal *(dictation)*
- Switch dictation revisions only at safe boundaries *(dev)*
- Resolve ChatGPT's text-only send control *(dictation)*
- Recover named drafts from unique Han homophones *(dictation)*

### CI
- Install wrangler with bun as a web devDependency
- Install wrangler via npm in wrangler-action (bun tarball extraction flake)

### Testing
- Isolate named routing check from badge lifecycle *(dictation)*

## [0.2.4] - 2026-12-14

## [0.2.3] - 2026-12-13

### Features
- Offer page-specific DeepSeek proofreading via Workers AI (phase 3) ([#183](https://github.com/snomiao/otoji/pull/183)) *(dictation)*
- Add browser tab dictation and a local ASR service (phase 1) ([#180](https://github.com/snomiao/otoji/pull/180)) *(dictation)*

## [0.2.2] - 2026-12-12

### CI
- Commit Cargo.lock so each release records its dependency versions ([#178](https://github.com/snomiao/otoji/pull/178))

## [0.2.1] - 2026-12-11

### Features
- Otoji is native on Windows arm64 (win32-arm64 build and platform package) ([#176](https://github.com/snomiao/otoji/pull/176)) *(cli)*

## [0.2.0] - 2026-12-10

### Bug Fixes
- Preserve speech offsets and stitch CJK transcript overlaps
- A bare scale name on a melodic line is its scale; glide= slides the leaps and only some of the steps *(demos)*
- Double reeds (zurna, suona, shawm, chirimía) sound as reeds, not noise *(demos)*
- Quit stays quit; the LaunchAgent restarts only after a crash *(tray)*
- 琵琶行 sounds again; live reload, a speaker meter, help in a fixed corner *(demos)*
- One catalog entry per instrument and per node name *(demos)*
- A local name shadowed the culture matcher, breaking every gather piece *(demos)*
- Learn tune tracks pitch instead of loudness, snaps to the line's scale *(demos)*
- Inline empty favicon so the patchbay console is clean *(demos)*
- Refresh the menu after Start/Stop otoji listen *(tray)*
- Quit unloads the LaunchAgent instead of being relaunched *(tray)*
- Restart listen if it dies; accept Alt+F18 as Alt+CapsLock *(tray)*
- Scale samples to i16 range for RNNoise — cpal capture was all zeros *(mic)*
- Overlay crash, tray-side mic capture, precise listen match *(tray)*
- Never self-rebuild inside an .app bundle *(listen)*

### CI
- Match browser SDK lockfile with pinned Bun version
- Redeploy when the Patchbay changes (it is served at otoji.org/editor/) *(web)*

### Chores
- Drop toggle-key diagnostics now that the hotkey is verified *(tray)*

### Documentation
- Track humming and MIDI notation backlog ([#170](https://github.com/snomiao/otoji/pull/170))
- Homepage as an editor landing page (proposal)
- Finish the kind@name wording *(pipeline)*

### Features
- The npm otoji is the native CLI, behind a small front that keeps otoji node on node alone ([#174](https://github.com/snomiao/otoji/pull/174)) *(cli)*
- Reconcile meeting and private audio browser SDKs
- Validate private word audio bindings and bounded archive output ([#168](https://github.com/snomiao/otoji/pull/168))
- Add bounded dynamic transcript glossary ([#167](https://github.com/snomiao/otoji/pull/167))
- Add continuous meeting transcript and speaker turn SDK
- Add consent-gated browser voiceprint SDK spike
- Chant engine=tract sings on CHIMERA's simulated vocal tract; the dust-bowl singer's words now come through *(demos)*
- The Thracian catch, the hafız's and psaltis's runs, andolan and kampitam, longer lament slides in their scores *(demos)*
- Latin chant stressed and scooped as Solesmes sings it; brass bands blow forte; the mobed back on his pitch *(demos)*
- Runs inside a syllable, gamak and andolan, the sob and the Thracian trembling, longer laments' glides *(demos)*
- Balkan, Caucasian, West and South Asian singers glide, press, turn and shade as on their recordings *(demos)*
- Korean court reeds shade their held notes (piri and daegeum shake=, measured on the Jongmyo and Cheoyongmu recordings) *(demos)*
- Winds shade their held notes too (shake= on reed and flute: the piri's nonghyeon, the hichiriki's swells) *(demos)*
- Scores sing and blow with the new voice and brass; scoops start at the vowel, swell=, brass vib= *(demos)*
- Brass that buzzes and bites, a voice that scoops, glides, breaks and shakes *(demos)*
- Hand-written scores breathe too (a gentle sway unless the score sets its own) *(demos)*
- Music that breathes: free openings, each tradition's own tempo shape, an ensemble sway; 24 more scenes *(demos)*
- Drum kits the scores asked for: janggu, thavil, khol, davul, noh, mande, orthodox *(demos)*
- The sung voice is open and full like the recordings (wider formants, a stronger second formant) *(demos)*
- 14 West Asian and African scenes from their own music; winds speak on the first note, double reeds hold their register *(demos)*
- 69 more scenes rebuilt from their peoples' own music; engine fixes they asked for *(demos)*
- Bulgarian and Byzantine scenes from village and psaltic recordings; the chant voice ornaments *(demos)*
- Scenes rebuilt from their people's own recordings; drag to play an area of the player *(demos)*
- Fire sounds like fire; the Fire scene burns, spreads and is fought *(demos)*
- 琵琶行 is heard on the river (space river) instead of a generic reverb *(demos)*
- Instruments ring through their own soundbox; a space node for where they're heard *(demos)*
- Serve the Patchbay at otoji.org/editor/ *(web)*
- Play all, by group, or by keyword in the player and the instrument page *(demos)*
- Fixed-length renders and −14 LUFS loudness for ● Rec *(demos)*
- ● Rec saves lossless WAV, and the captions as an .lrc *(demos)*
- Chant — a voice sung from IPA (吟唱), and 吟诵 · 静夜思 *(demos)*
- 琵琶行: the guests hush at the pipa; 大弦 roars, 小弦 whispers *(demos)*
- 银瓶乍破 at 138 bpm with rapid 扫拂 sweeps; upstroke strums *(demos)*
- 琵琶行 on the night river, with the poem as subtitles *(demos)*
- A screen node: shared tab, window or screen audio as a source *(demos)*
- ● Rec saves what the patch plays *(demos)*
- 秦王破阵乐 breathes too, and its gagaku section is heard again *(demos)*
- 琵琶行 breathes: section tempos, dynamics and a player's touch *(demos)*
- ↺ Reset puts an edited example back (and can undo that) *(demos)*
- The instrument page in 简体中文 *(demos)*
- An edited example's link carries only the edits *(demos)*
- Tunes in three keep their meter *(demos)*
- Every example has its own link *(demos)*
- 97 reconstructions analysed offline (median pulse 75 bpm; Tang ensembles ~71 bpm, mostly on F# or B): each reference shows its measured pulse and pitch centre; the Sui–Tang–Song Han row moves to F# *(demos)*
- References list 97 recordings of reconstructed ancient music (古樂尋蹤's Dunhuang, Gogen-fu and Tang ensemble series; 伶楽舎, 唐代礼乐复原组, 上元燕楽舍 …), links only *(demos)*
- 秦王破阵乐 demo follows the 古樂尋蹤 reconstruction's tempo and key (about 70 bpm, F#), credits it and the HCYCO concerto by URL; recordings listed in the references *(demos)*
- ?ex=<example> opens an example directly *(demos)*
- 琵琶行 — 白居易's description of Tang pipa playing, passage by passage: 江州's 山歌与村笛, 拢捻抹挑, 大弦嘈嘈, 小弦切切, 大珠小珠, 无声胜有声, 银瓶乍破, 四弦一声如裂帛, 江心秋月 *(demos)*
- 秦王破阵乐 at two tempos — as gagaku plays Tang music today, and at a Tang tempo (Picken) with five-string pipa, bili, hengdi, jiegu, fangxiang and paiban; its survival in the 五絃琵琶譜 and gagaku noted *(demos)*
- Enriched fields for the 73 instruments of Northern, Central and Eastern Europe and Byzantium — every instrument now has sound, construction, playing, context and history *(demos)*
- Enriched fields for the 67 instruments of Western Europe *(demos)*
- Enriched fields for the 97 instruments of the Middle East, the steppe and Africa *(demos)*
- Enriched fields for the 119 instruments of the ancient world and the Americas *(demos)*
- Sound, range, tuning, acoustics, making, role, players, repertoire, notation, meaning, earliest finds, variants, today, relatives and Hornbostel–Sachs numbers for the 183 instruments of Asia *(demos)*
- ✎ demo on every instrument opens an editable patch written from its data: its people's tune, the tune with each of its techniques, then with a partner's drone *(demos)*
- The instrument search box looks through every field and technique *(demos)*
- Instrument cards lead with sound and range; construction, playing, context and history fold away; new fields (sound, range, tuning, acoustics, making, role, players, repertoire, notation, meaning, finds, variants, today, relatives, Hornbostel–Sachs, uncertain ⓘ) *(demos)*
- Physical models for flutes (air jet against the edge) and reeds (a reed valve on a cylindrical or conical bore: suona, zurna, shehnai, hichiriki…), tuned to within a few cents; playing techniques for all 539 instruments *(demos)*
- One melody through each piece (起承转合): motif, answer, the motif a step up, a new phrase, the answer turned back, a half cadence, a climb to the peak, the opening slowed home; a long bass line arching to bar 9 underneath *(demos)*
- Throat singing sounds like a voice: a glottal pulse with jitter through gliding vowel formants (u-o-a), breath, the kargyraa sub-octave and the sygyt whistle; 183 instruments of Asia; Kâtibim and Lammā badā as well-known music *(demos)*
- Playing techniques in 简谱 phrases — (3)5 grace, 5~6 slide, 5x body tap, 5h harmonic, 5m mute, 5p pizzicato, 5s spiccato, 5c col legno, 5r tremolo, 5o overblow, 5f flutter, 1+3+5/ strum, tech= per line; spiccato and col legno on bowed strings; references at the end of the instrument page; instruments of N/E Europe, the ancient world and the Americas *(pipeline-demo)*
- Playing techniques: body tap (golpe, col legno), harmonics, palm mute, slides and bends, pizzicato, tremolo, glissando, strums, flutter-tongue, overblowing, rolls — in the string models and on the instrument page; 67 Western European instruments *(demos)*
- Well-known music for European scenes (Nos Galan, Scarborough Fair, Londonderry Air, Dies irae, Frère Jacques, Ein feste Burg, Chopin's Funeral March, Korobeiniki, Vltava…); 97 instruments of the Middle East, the steppe and Africa in the catalog *(demos)*
- Well-known music re-arranged for scenes: Sakura Sakura, Kōjō no tsuki (Taki 1901), Arirang, 茉莉花, When the Saints Go Marching In, Amazing Grace, Jingle Bells *(demos)*
- Instrument page grouped by type (Hornbostel–Sachs class → family) or by region → people, in folding sections; search opens matching sections *(demos)*
- Named pieces in the Northern and Eastern European stories (Bogurodzica, Hejnał, Ordo Virtutum, the Akathist…; Nun danket alle Gott with its melody) *(demos)*
- Named pieces in the ancient and Americas stories (Lament for Ur, Rabinal Achí, Seikilos epitaph…; Auld Lang Syne with its melody) *(demos)*
- Named pieces in the East Asian and Western European stories (大风歌, 秦王破阵乐, 霓裳羽衣曲, 高砂, Sumer is icumen in, Te Deum…; Greensleeves with its melody); a table of well-known public-domain music per scene, re-arranged by the composer *(demos)*
- Named pieces in the Middle Eastern, steppe and African stories (Chakrulo, Lazare, Kochari, Barbad's Khosrovani, the Sunjata epic…) *(demos)*
- Named pieces in the South & Southeast Asian stories (Megh Malhar, Gita Govinda, Tevaram, Mahagita…; their melodies are lost, chanted or not reliably known) *(demos)*
- Instrument page (?instruments): shapes, origin, history, materials, playing, techniques, occasions and partners; play by clicking, keys A–K or its people's tune; Esc / ■ stop; named pieces in stories lead with their surviving melody and are marked ♫ *(demos)*
- 简体中文 stories for East Asia and the steppe — every story now readable in Chinese *(demos)*
- Physical models for plucked strings (extended Karplus-Strong: pluck position, ring time, body formants, sitar buzz) and bowed strings (waveguide with bow friction, vibrato, legato glides), in an AudioWorklet; ?pm=0 compares with the old voices *(demos)*
- 简体中文 stories for South & Southeast Asia, Western Europe, the Middle East, the steppe and Africa *(demos)*
- Uncertain endonyms carry an ⓘ that explains why on hover *(demos)*
- 简体中文 stories for the ancient world and the Americas *(demos)*
- 简体中文 stories for Northern, Central and Eastern Europe and Byzantium *(demos)*
- Endonyms for the ancient world, the Americas and Northern & Eastern Europe (Ἕλληνες, Mēxihcah, Lakȟóta, 𐌲𐌿𐍄𐌸𐌹𐌿𐌳𐌰, Ῥωμαῖοι…) *(demos)*
- Endonyms for the Middle East, the steppe and Africa (Ērān, Hayk‘, Kartvelni, Imaziɣen, Ḥabäša, Mandenka…) *(demos)*
- Endonyms for the peoples of Asia (華夏, 漢人 · ᠮᠠᠨᠵᡠ, 大和, ខ្មែរ…); attested-only names marked *(demos)*
- Endonyms for Western European peoples (Cymry, Goídil, Castellanos, Maltin…) *(demos)*
- 简体中文 for the player's short texts (intros, eras, regions, scene descriptions, featured reasons) *(demos)*
- Stories for Zhou–Han and Sui–Tang–Song Han, Heian Japan and Silla–Goryeo Korea; Ming–Qing, Edo and Joseon re-sorted by era; endonyms shown under names *(demos)*
- Stories for late Egypt (Cairo tarab), the living Maya and Andean Quechua; early-era stories re-sorted *(demos)*
- Choose the display language (English / 简体中文) in the player; translations in cultures/i18n/<lang>/ fall back to English; story blocks carry a language tag ("""zh-CN) *(demos)*
- Stories for Sasanian Persia, and the later Persian row re-sorted by era *(demos)*
- 楽 music histories for the ancient world and the Americas *(demos)*
- 楽 music histories for the Middle East, the steppe and Africa *(demos)*
- Han in two eras (Zhou–Han 雅乐 with bianzhong and qin; Sui–Tang–Song 燕乐 with pipa and bili), Ming–Qing 明清 as its own row, Heian gagaku and Edo, Silla–Goryeo court and Joseon folk *(demos)*
- Egypt, Maya and Quechua in two eras (Cairo tarab with oud and qanun; the living Maya marimba; Andean huayno with charango); 楽 music histories for Northern and Eastern Europe *(demos)*
- Persians in two eras: Sasanian (barbat, chang, Barbad's court; a reconstruction) and the later dastgah tradition *(demos)*
- 楽 music histories for Western Europe *(demos)*
- 楽 music histories for Asia (early, middle, late; reconstructions say so); 楽 patches open with the history; era labels and parent matching for peoples with several rows *(demos)*
- Native scripts for names in the Middle East, steppe and African stories (Persian, Old Persian, Arabic, Old Turkic, Armenian, Georgian, Ge'ez, Tifinagh, N'Ko…) *(demos)*
- Native scripts for names in the Northern, Central and Eastern European stories (Greek, Old East Slavic, Cyrillic, Old Norse, native Latin spellings) *(demos)*
- Fact-checked ancient and American instruments: Egypt leads with the memet double reed in a kemet scale (honestly a reconstruction), Greek modes named the Greek way, double pipes as reeds, Muisca clay flutes, Jalisco arpa grande; signatures and intros *(demos)*
- Fact-checked Asian instruments (gayageum and rudra veena lead, ancient ruan, Ba-Shu guqin, Gojoseon harp and horn, Khmer khyang…), signatures and intros; reconstructions say so *(demos)*
- Native scripts for names in the ancient and Americas stories (cuneiform, hieroglyphs, Phoenician, Greek, Nahuatl, Quechua, Lakota…); 楽 shows the people's intro *(demos)*
- Battles by people (horse archers, war elephants, chariots, sea battles, gunpowder, ambush, single combat, phalanx) with horses, elephants and guns kits; 楽 instrument showcase; full-width player with an intro column; fact-checked instruments, signature and intro for Europe, the Middle East, the steppe and Africa *(demos)*
- Stories for the 11 new scenes: Middle East & Africa, the ancient world & the Americas, Northern & Eastern Europe *(demos)*
- Easy hunts and pageants still meet a predator: bars 7–8 turn dark (stalking line, tremolo, heartbeat), then relief; East Asian and steppe stories for the 11 new scenes *(demos)*
- Hunts differ by people (tense by default; a pageant with falcons and hounds; easy where game is plenty); stories for the 11 new scenes in South & Southeast Asia and Western Europe, names in native scripts *(demos)*
- Hunt is tense: stalking in silence over tremolo and a heartbeat, a sudden 16th-note chase, the strike *(demos)*
- The player crossfades: the playing piece fades out before the next fades in; stop fades out *(demos)*
- Pieces drawn from recorded history are marked teal (imagined scenes stay plain); the player says which a story is *(demos)*
- Featured pieces highlighted (special voices, instruments, modes, moods); a player view (?player) with every piece as a play button and its story, no code *(demos)*
- Every culture plays its own instruments; cultural names; reed, bagpipe, jaw harp, hurdy-gurdy, daf *(demos)*
- Stories for the Middle East, the steppe and Africa *(demos)*
- Stories for Northern, Central and Eastern Europe and Byzantium *(demos)*
- Throat singing (khöömii) — a drone with a whistled overtone melody; Mongols lead with it; stories for East Asia, the ancient world, the Americas and Western Europe *(demos)*
- 22 activities in the matrix, culture moods, gathering re-themed per people *(demos)*
- """ story blocks (free text, kept verbatim, ignored by the graph); matrix pieces open with their story *(pipeline)*
- Crowd voices (formant synthesis: shouts, chants, ululation, murmur), war cries and chatter in the matrix; fire, thunder and birth activities *(demos)*
- 99 civilizations in the matrix; own melodies per activity, funeral styles, battle clashes and shields, war drums, storm weather *(demos)*
- Civilization × activity matrix composer, scale@name definitions with Fork, brass, timpani, orch kit, wind *(demos)*
- Name nodes kind@name *(pipeline)*
- Kind@name, bare 简谱 phrases, tighter song form, laments; 唐 in the five modes *(demos)*
- Pick mic and MIDI devices by number, name, wildcard or alias *(demos)*
- World music as five-section songs; 7 more cultures; arrange and rain nodes *(demos)*
- Side panels stay at the sides as drawers; Alt shortcuts *(demos)*
- Midi-in and midi-out nodes in the patchbay *(demos)*
- Learn shows its result live while recording *(demos)*
- Learn shows what it learnt in the status *(demos)*
- Explain the word under the cursor, flatter layout, resizable panels *(demos)*
- App layout with a left examples nav and a right help panel *(demos)*
- Use the full page width; editor height follows the window *(demos)*
- Examples as a collapsible tree (Basics, Voice, Instruments, World music, Effects) *(demos)*
- Instruments, world scales, drum kits, effects and envelopes *(demos)*
- *> takes every fitting, unused output of its group *(pipeline)*
- Learn node records your voice and rewrites a drums/piano line *(demos)*
- Control refs ^x ?x !x (on/while/unless) and CSS-style shorthand *(pipeline)*
- Speech-triggered drums, autocomplete; bare > skips broken lines *(demos)*
- Otoji Patchbay, a live pipeline-language editor with music nodes *(demos)*
- Vad node *(pipeline)*
- Llm environment nodes with openai/ollama providers *(pipeline)*
- Polish/translate take a model name *(tray)*
- Optional names, auto-numbered duplicates, partial graphs *(pipeline)*
- Drive the menu and runtime from pipeline.otoji *(tray)*
- Emit {"type":"decode","ms":N} after each SenseVoice pass *(listen)*
- Line-based pipeline language with formatter and status *(pipeline)*
- Click the mic row to toggle it; checkmark shows state *(tray)*
- Live per-stage status in the pipeline menu *(tray)*
- Mark pipeline stages ~ streaming or - chunked *(tray)*
- Index parallel audio sources as 1a/1b in the pipeline menu *(tray)*
- Show the live pipeline in the menu, linked to Settings *(tray)*
- Fn+/ or Alt+CapsLock toggles otoji on/off *(tray)*
- PermissionFlow guide for granting Accessibility *(tray)*
- Events.log + silent-mic warning; keep TCC grants across rebuilds *(tray)*
- Ask for microphone/Accessibility with native UI *(tray)*
- OTOJI_STT_ONLY=1 kill-switch for TTS playback *(listen)*
- Caption overlay fed by a tray-owned otoji listen child *(tray)*

### Testing
- Track synthetic native voiceprint reference

### Build
- Install otoji.app as a KeepAlive LaunchAgent *(macos)*
- Local self-signed identity so TCC grants survive rebuilds *(macos)*

### Style
- Rustfmt *(tray)*

## [0.1.62] - 2026-07-28

### Features
- Google-doc-live node — realtime Google Docs source ([#161](https://github.com/snomiao/otoji/pull/161)) *(web,cli)*

## [0.1.61] - 2026-07-23

### Features
- Wire native otoji kws into a wake-word template ([#160](https://github.com/snomiao/otoji/pull/160)) *(web)*
- Otoji kws — native always-on wake word (小克小克) ([#159](https://github.com/snomiao/otoji/pull/159)) *(cli)*
- Real KWS wake-word node (openWakeWord) + wire the assistant to it ([#157](https://github.com/snomiao/otoji/pull/157)) *(web)*

## [0.1.60] - 2026-07-21

### Bug Fixes
- Drop the service worker's huggingface route (redirect replay broke fetches) ([#154](https://github.com/snomiao/otoji/pull/154)) *(web)*
- Codex review batch — revision identity, buffer bounds, flush loss, bench realism ([#135](https://github.com/snomiao/otoji/pull/135)) *(web)*

### CI
- Redeploy the web app on lib/rgui submodule bumps ([#139](https://github.com/snomiao/otoji/pull/139))
- Build with the local vite entry, not bun x vite ([#137](https://github.com/snomiao/otoji/pull/137))
- Fix web deploy — bun install/build (pnpm rejected the bun packageManager spec) ([#136](https://github.com/snomiao/otoji/pull/136))

### Documentation
- Record 2-device (2-tab rech) end-to-end verification ([#155](https://github.com/snomiao/otoji/pull/155))
- Check off voice→graph editing ([#150](https://github.com/snomiao/otoji/pull/150)) and group v1 ([#151](https://github.com/snomiao/otoji/pull/151)) ([#152](https://github.com/snomiao/otoji/pull/152))
- Check off two-finger touch navigation (rgui#6 / #133) ([#134](https://github.com/snomiao/otoji/pull/134))
- Touch gesture edge-case matrix — two-finger nav vs one-finger select ([#132](https://github.com/snomiao/otoji/pull/132))
- Research note — otoji interconnect over Bluetooth / offline mesh ([#131](https://github.com/snomiao/otoji/pull/131))
- Spec mobile multi-select + shared long-press menu (bulk remove) ([#130](https://github.com/snomiao/otoji/pull/130))
- CLI pipe recipes (otoji node patterns) ([#128](https://github.com/snomiao/otoji/pull/128))

### Features
- Featured demo templates + wake-word gate (hey otoji assistant) ([#156](https://github.com/snomiao/otoji/pull/156)) *(web)*
- Cloudflare TURN — /signal/turn mints short-lived ICE servers ([#153](https://github.com/snomiao/otoji/pull/153)) *(signal+web)*
- Group — snap the selection into one stack (subgraph v1) ([#151](https://github.com/snomiao/otoji/pull/151)) *(web)*
- Voice→graph editing — graph-edit node applies LLM commands ([#150](https://github.com/snomiao/otoji/pull/150)) *(web)*
- Serverless direct pairing — SDP over copy-paste, links, and QR ([#149](https://github.com/snomiao/otoji/pull/149)) *(web)*
- Feat(web)+docs: goal-sweep close — tap-tap bump, iOS input-zoom guard, TODO reconciliation ([#148](https://github.com/snomiao/otoji/pull/148))
- Never auto-assign mic nodes to devices without a microphone ([#147](https://github.com/snomiao/otoji/pull/147)) *(web)*
- PCM16 wire encoding for cross-device audio (half the bytes) ([#146](https://github.com/snomiao/otoji/pull/146)) *(web)*
- Otoji signal --offline — native LAN signaling relay ([#145](https://github.com/snomiao/otoji/pull/145)) *(cli)*
- Adopt rgui signal-algebra predicates (unblocked) ([#144](https://github.com/snomiao/otoji/pull/144)) *(web)*
- Shared context menu for multi-selections (touch long-press + right-click) ([#143](https://github.com/snomiao/otoji/pull/143)) *(web)*
- Mobile install nudge — small bottom sheet suggesting the PWA ([#142](https://github.com/snomiao/otoji/pull/142)) *(web)*
- Proper PWA logo — waveform→captions mark, full icon set ([#141](https://github.com/snomiao/otoji/pull/141)) *(web)*
- Rgui bump — double-tap/double-click a node maximizes the viewport ([#138](https://github.com/snomiao/otoji/pull/138)) *(web)*
- Rgui bump — two-finger touch pan/pinch on the graph canvas ([#133](https://github.com/snomiao/otoji/pull/133)) *(web)*
- Feat(web)+docs: M6.5 interpreter-booth template + TODO sweep (all items shipped or triaged) ([#129](https://github.com/snomiao/otoji/pull/129))
- Per-edge throughput labels on cross-device edges ([#127](https://github.com/snomiao/otoji/pull/127)) *(web)*
- M6.2 stt buffers continuous input into VAD utterances ([#126](https://github.com/snomiao/otoji/pull/126)) *(web)*
- M6.3 explicit two-pass ASR via utterance port (provisional → final replace) ([#125](https://github.com/snomiao/otoji/pull/125)) *(web)*
- M6.1 in-browser streaming ASR (zipformer transducer, stream-asr node) ([#123](https://github.com/snomiao/otoji/pull/123)) *(web)*

## [0.1.59] - 2026-07-20

### Features
- Installable PWA with offline app shell ([#122](https://github.com/snomiao/otoji/pull/122)) *(web)*
- Categorized template palette (accordion, emoji groups, native badge) ([#120](https://github.com/snomiao/otoji/pull/120)) *(web)*

## [0.1.58] - 2026-07-19

### Bug Fixes
- Cap the vibevoice-asr pending buffer under continuous input ([#113](https://github.com/snomiao/otoji/pull/113)) *(web)*

### Documentation
- M6.-1 gate PASSED — zipformer RTF 0.23 on wasm; concretize dynamic cache dims ([#119](https://github.com/snomiao/otoji/pull/119)) *(web)*
- Check off M6.0 + vibevoice cap, note M6.-1 spike progress ([#117](https://github.com/snomiao/otoji/pull/117))

### Features
- M6.0 transcript revision protocol (partial/provisional/final) ([#112](https://github.com/snomiao/otoji/pull/112)) *(web)*
- ORT-web streaming-zipformer benchmark harness (M6.-1 spike) ([#116](https://github.com/snomiao/otoji/pull/116)) *(web)*
- Streaming incremental fbank frontend (createStreamingFbank) ([#115](https://github.com/snomiao/otoji/pull/115)) *(web)*
- AudioWorklet mic capture for mic-raw (steady sub-250ms frames) ([#114](https://github.com/snomiao/otoji/pull/114)) *(web)*

## [0.1.57] - 2026-07-18

### Bug Fixes
- Node config card fills the node width instead of fixed 190px *(web)*

### Documentation
- M6 realtime streaming pipeline roadmap (partial/final, streaming ASR, two-pass) ([#111](https://github.com/snomiao/otoji/pull/111))
- Check off vision narrator in backlog

### Features
- OCR node accepts a Model provider override (PaddleOCR stays default) ([#110](https://github.com/snomiao/otoji/pull/110)) *(web)*
- Vision narrator template, omnibox template search, lang-code fixes *(web)*
- AR sticky notes node + per-node profiler debug panel *(web)*
- Graph share links, slash node search, faster depth, node metrics *(web)*

## [0.1.56] - 2026-07-13

### Features
- Spatial pipeline, image-match node, single-palette UX, WebGPU depth *(web)*

## [0.1.55] - 2026-07-10

### Chores
- Bump lib/rgui pin to federation rgui (99133d0)

### Features
- Cross-app federation with agent-yes — live codex node, feeds both ways *(web)*
- Serve the room's federation envelope at GET /signal/{room}/graph *(signal)*

## [0.1.54] - 2026-07-09

### Bug Fixes
- Screen-share survives runtime restarts — no re-prompt on graph edits ([#99](https://github.com/snomiao/otoji/pull/99)) *(web)*

### Chores
- Bump rgui — overlay options survive re-map; live drag survives setGraph *(web)*

### Documentation
- Signal-algebra agreement with rgui — ownership 4-valued, adoption backlog *(todo)*

### Features
- Full-bleed textarea/screen-share nodes; previews survive merged blocks ([#98](https://github.com/snomiao/otoji/pull/98)) *(web)*
- Textarea node — Monaco-backed text source ([#97](https://github.com/snomiao/otoji/pull/97)) *(web)*
- Signal-algebra edit-time validation — flag share-signal edges that cross devices ([#96](https://github.com/snomiao/otoji/pull/96)) *(web)*
- Adopt rgui resize ⇄ rescale — persist node w/h/scale, typed overlay ([#94](https://github.com/snomiao/otoji/pull/94)) *(web)*

## [0.1.53] - 2026-07-08

### Bug Fixes
- Bump rgui — overlay clip window no longer double-scales (node×k²) *(web)*

### Chores
- Preview:fresh script — build-first strict-port preview *(web)*
- Bump rgui — keyboard navigation (WASD pan, R/F zoom, N/P focus, ? help) *(web)*
- Bump rgui — container nodes (declared containment scopes the RG hierarchy) *(web)*
- Bump rgui — RG monotonicity (zoom-out never releases merged children) *(web)*
- Bump rgui d350591->98095ae + declare device field merge rule *(web)*

### Features
- Text-diff node gains inline word-diff style *(web)*
- The toolbar is an rgui canvas panel — last floating card gone *(web)*
- Draggable palettes with persisted positions (rgui bc0e496) *(web)*
- Move sink output into the sink node, drop the floating card *(web)*
- Show node controls whenever the node is readable-scaled *(web)*
- Contracted blocks preview their children's live values *(web)*
- Merged blocks with mics show the superposed level wave *(web)*

### Performance
- Camera preview via compositor <video>, canvas repaints per frame *(web)*

## [0.1.52] - 2026-07-07

### Bug Fixes
- Show live transcript preview on STT (and other text) nodes *(web)*
- No "no compatible GPU" error on WebGPU-less machines *(web)*
- Force rgui canvas2d renderer (WebGPU "no compatible GPU" + lag) *(web)*
- Stop touchpad pan from triggering browser back/forward *(web)*
- Keep nodes draggable under their config overlay *(web)*

### Chores
- Bump rgui submodule to v1.7 (chevron ports, snap unify, overlay UX) *(web)*
- DEV-only window.__otoji QA hook (add/select/inspect nodes from e2e) ([#92](https://github.com/snomiao/otoji/pull/92)) *(web)*
- Bump rgui submodule to 9727607 (solder joints + grid field) ([#91](https://github.com/snomiao/otoji/pull/91)) *(web)*
- Bump rgui submodule to dd242b7 (no-overlap flush snap + border dissolution) ([#84](https://github.com/snomiao/otoji/pull/84)) *(web)*

### Documentation
- Mark React Flow -> rgui migration complete (18/18)

### Features
- Snap generated graphs to rgui's main grid (viewer.snapGraph) *(web)*
- Draw run-status (mic level / counts / state) natively on the canvas *(web)*
- Draw the otoji title wordmark natively on the rgui canvas *(web)*
- 3-D billboard tilt gizmo — drag the mic handle to rotate the plane *(web)*
- Rgui overlay clips to node + native click-through; bump submodule *(web)*
- Host summarize rule — compact node/group summaries on rgui *(web)*
- Config overlay scales with zoom (scale:"zoom") *(web)*
- Persist the local-mode graph across refreshes *(web)*
- Render only the config controls over the node (no HTML card) *(web)*
- Per-node config overlays glued by rgui (every readable node) *(web)*
- Snap dropped nodes/workflows to the rgui grid *(web)*
- Rgui-native palettes — node + template panels on the canvas ([#90](https://github.com/snomiao/otoji/pull/90)) *(web)*
- Remove React Flow — rgui is the only graph renderer ([#89](https://github.com/snomiao/otoji/pull/89)) *(web)*
- Live node body on the rgui canvas + save-template via rgui selection ([#88](https://github.com/snomiao/otoji/pull/88)) *(web)*
- Rgui-native node inspector (device + per-type config) ([#87](https://github.com/snomiao/otoji/pull/87)) *(web)*
- Rgui edges, viewport controls, full-screen, visible panels ([#86](https://github.com/snomiao/otoji/pull/86)) *(web)*
- Rgui node selection — click/box select, Ctrl+A, Delete ([#85](https://github.com/snomiao/otoji/pull/85)) *(web)*
- Make @snomiao/rgui the default graph renderer (editable, source-linked) ([#83](https://github.com/snomiao/otoji/pull/83)) *(web)*
- Opt-in @snomiao/rgui graph renderer (?renderer=rgui) ([#81](https://github.com/snomiao/otoji/pull/81)) *(web)*
- Toggle pinning of floating panels (screen ↔ graph) ([#80](https://github.com/snomiao/otoji/pull/80)) *(web)*
- Auto-join shareable room links; dedupe join gate ([#78](https://github.com/snomiao/otoji/pull/78)) *(web)*

## [0.1.51] - 2026-07-02

### Testing
- Self-contained multi-device e2e for cross-device preview ([#76](https://github.com/snomiao/otoji/pull/76)) *(web)*

## [0.1.50] - 2026-07-01

### Bug Fixes
- Approve workerd build script so deploy-web can install wrangler *(ci)*

### CI
- Skip napi build matrix on release-plz version-bump PRs
- Batch releases daily instead of per-commit *(release)*

### Documentation
- Add release/publish ops playbook (CLAUDE.md) + TODO ops section
- Note live two-mic Mix-audio verification (no 2nd device on hand) ([#70](https://github.com/snomiao/otoji/pull/70)) *(todo)*

### Features
- Cross-device live preview (opt-in, streamed over the mesh) ([#75](https://github.com/snomiao/otoji/pull/75)) *(graph)*
- Native sherpa-onnx STT node (bridge to `otoji server`) ([#74](https://github.com/snomiao/otoji/pull/74)) *(web)*
- Connection-type badge ([wan]/[lan]/[browser]) + toolbar toggle *(peers)*
- "Screen depth" — depth map of the shared screen ([#73](https://github.com/snomiao/otoji/pull/73)) *(templates)*
- "Screen YOLO" — detect objects on the shared screen ([#72](https://github.com/snomiao/otoji/pull/72)) *(templates)*
- "Screen audio → STT" — transcribe tab/system audio ([#71](https://github.com/snomiao/otoji/pull/71)) *(templates)*
- "Mix two mics" — two mics → time-aligned mix → STT ([#69](https://github.com/snomiao/otoji/pull/69)) *(templates)*
- Explicit echo-cancellation / denoise toggle on the Mic nodes ([#68](https://github.com/snomiao/otoji/pull/68)) *(mic)*
- Mix audio node — wall-clock-aligned additive mixing ([#67](https://github.com/snomiao/otoji/pull/67)) *(graph)*
- Screen share node (getDisplayMedia → frames + system audio) ([#66](https://github.com/snomiao/otoji/pull/66)) *(graph)*

## [0.1.49] - 2026-06-30

### Performance
- Prewarm MediaPipe shaders at the camera's actual resolution ([#63](https://github.com/snomiao/otoji/pull/63)) *(vision)*

## [0.1.48] - 2026-06-30

### Bug Fixes
- Make auto-layout converge to a fixpoint (stop sparsening) *(graph)*

## [0.1.47] - 2026-06-30

### Features
- Spring auto-layout + reverse omnibox on input handles *(graph)*

## [0.1.46] - 2026-06-30

### Bug Fixes
- Publish the @otoji/core umbrella (unfreeze from 0.1.1) *(release)*

## [0.1.45] - 2026-06-30

### Bug Fixes
- List linux-arm64-gnu among SUPPORTED native targets *(napi)*

## [0.1.44] - 2026-06-30

### Bug Fixes
- Skip empty/too-short audio before ONNX runs (avoids ORT shape crash) *(graph)*

### Features
- Standalone zero-dep `otoji` CLI launcher + resilient npm publish *(cli)*

## [0.1.43] - 2026-06-30

### Features
- Depth, pose & hand on the Vision-model node + templates ([#52](https://github.com/snomiao/otoji/pull/52)) *(graph)*

## [0.1.42] - 2026-06-30

### Features
- Camera, PaddleOCR & text-diff nodes with feedback control ([#49](https://github.com/snomiao/otoji/pull/49)) *(graph)*

## [0.1.41] - 2026-06-30

### Features
- Federated multi-tracker signaling (magnet-style) + security hardening ([#46](https://github.com/snomiao/otoji/pull/46)) *(signal)*

## [0.1.40] - 2026-06-30

### Features
- Adding a Vosk node auto-pairs a mic-raw source *(graph)*

## [0.1.39] - 2026-06-30

### Features
- Streaming Vosk node + CLI pipe node shows copyable `otoji node` command *(stt)*

## [0.1.38] - 2026-06-30

### Features
- CLI pipe node (otoji-node stdio bridge) + categorized palette + draggable toolbar *(graph)*

## [0.1.37] - 2026-06-30

### Features
- Homepage hello-graph lobby (create/join a room) *(web)*

## [0.1.36] - 2026-06-30

### Features
- P2P model sharing within a room + otoji-vs blog post *(graph)*

## [0.1.35] - 2026-06-29

### Features
- Generic "Custom model" node — import any transformers.js model by repo/URL *(graph)*

## [0.1.34] - 2026-06-29

### Features
- Auto-select neural TTS model from the transcript's language *(tts)*

## [0.1.33] - 2026-06-29

### Features
- Local Text-to-Speech node (browser SpeechSynthesis) *(graph)*

## [0.1.32] - 2026-06-29

### Features
- Surface SenseVoice emotion (SER) + audio-event (AED) tags *(stt)*

## [0.1.31] - 2026-06-29

### Features
- Connect-to-empty-canvas omnibox (cmd-K style downstream picker) *(web)*

## [0.1.30] - 2026-06-29

### Features
- File-source nodes + split outputs (audio-file / .srt) *(web)*

## [0.1.29] - 2026-06-29

### Bug Fixes
- Chunk cross-device edge frames over the data channel *(web)*

## [0.1.28] - 2026-06-29

### Features
- Per-node ✕ remove button *(web)*

## [0.1.27] - 2026-06-28

### Features
- Translate target defaults to browser language (auto source) *(web)*

## [0.1.26] - 2026-06-27

### Features
- Memorable, editable random device names + word-based room codes *(web)*

## [0.1.25] - 2026-06-27

### Features
- Live per-node previews (mic waveform, STT/sink recent text) *(web)*

## [0.1.24] - 2026-06-27

### Features
- One-click pipeline, live activity meters, per-node STT model *(web)*

## [0.1.23] - 2026-06-27

### Features
- Graph editor network/status panel (debug cross-device) *(web)*

## [0.1.22] - 2026-06-27

### Features
- M3 — single-device graph runtime (mic→stt→sink) *(web)*

## [0.1.21] - 2026-06-27

### Features
- M1 — WebRTC mesh transport (signaling client + peer mesh) *(web)*

## [0.1.20] - 2026-06-27

### Features
- M0 — WebRTC signaling Worker + RoomDurableObject *(signal)*

## [0.1.19] - 2026-06-27

### Features
- Drop VAD segments with no readable transcript *(web)*

## [0.1.18] - 2026-06-27

### Features
- VAD voice segments with waveform UI and custom replay *(web)*

## [0.1.17] - 2026-06-15

### Bug Fixes
- Make `exec` Unix-only so the Windows napi build compiles *(build)*

## [0.1.16] - 2026-06-15

### Bug Fixes
- Tolerate self-referential optional-dep install failure *(release)*

## [0.1.15] - 2026-06-15

### Bug Fixes
- Rustfmt the whisper upgrade block + --no-optional bun installs *(ci)*

## [0.1.14] - 2026-06-15

### Features
- Save the spoken audio of each PTT segment as a .wav *(ptt)*

## [0.1.13] - 2026-05-14

### Features
- Default stt_polish_chain to length-gated chain *(config)*

## [0.1.12] - 2026-05-13

### Features
- Expose kws and slug modules *(lib)*

## [0.1.11] - 2026-05-11

### Features
- Add ls and read subcommands *(notes)*

## [0.1.10] - 2026-04-19

### Features
- Stop/Start otoji listen toggle + today count *(tray)*

## [0.1.9] - 2026-04-19

### Features
- Use SF Symbol mic icon instead of '音' text title *(tray)*

## [0.1.8] - 2026-04-19

### Features
- Auto-mux .wav+.srt → .webm after each final segment *(notes)*

## [0.1.7] - 2026-04-17

### Features
- Add 'Reveal latest .wav' / 'Open latest .md' shortcuts *(tray)*
- Clickable items — copy note text, open data folder *(tray)*
- Add --dump-menu diagnostic flag *(tray)*
- Populate menu with recent notes + 3s auto-refresh *(tray)*
- Add otoji-tray macOS bin (milestone 1: empty menu + Quit) *(tray)*
- JSONL store + per-segment wav/srt/md sidecars *(notes)*

## [0.1.6] - 2026-04-15

### Features
- Per-request nonce in XML tags to block prompt injection *(polish)*

## [0.1.5] - 2026-04-15

### Bug Fixes
- Prevent chat-assistant drift on short inputs *(polish)*

## [0.1.4] - 2026-04-14

### Features
- PTT control socket, polish prewarm, WebSocket server mode

## [0.1.3] - 2026-04-14

### Features
- 2-stage PTT commit with context-aware polish + TTS

## [0.1.2] - 2026-04-14

### Bug Fixes
- Install signal handlers at startup, not in drive_plain
- Flush stdout after each JSON line in plain mode
- Preserve PTT state across model lazy-load
- Overflow panic in samples_since_commit + cleanup *(listen)*
- Resolve TODO items — warnings, device selection, API improvements
- Always emit ptt_final event, lower PTT minimum to 250ms
- Ignore SIGUSR1/SIGUSR2 at startup to prevent early termination
- Remove pre-flight silence check, let OS handle permission dialog *(mic)*
- Better permission instructions — show detected terminal, explain + button *(mic)*
- Tell user exactly which app to enable in Microphone settings *(mic)*
- Auto-open System Settings microphone pane on permission error *(mic)*
- Replace Terminal.app relaunch with in-place permission error *(mic)*
- Smarter anti-premature commit (silence + buf-pressure + 2-cycle stability) *(listen)*
- Hold last sentence to prevent premature 。 commits *(listen)*
- Per-sentence dedup at EOF + lower min_commit_chars *(listen)*
- Emit Partial as full decoded text, not just trailing tail *(listen)*
- Sentence-level dedup tracking instead of char-offset *(listen)*
- Add English period to sentence-enders + auto-plain non-TTY *(listen)*
- Adaptive decode interval + commit cooldown + pre-commit anchor *(listen)*
- Rate-limit slow-track decode + realtime-paced QA *(listen)*
- Use char-offset tracking to prevent Final spam *(listen)*

### Chores
- Ignore test/sample audio files

### Documentation
- Add noise robustness test results *(qa)*

### Features
- --ptt-polish and --ptt-tts flags for PTT post-processing
- Replace signal_hook with raw signal() + atomic polling *(PTT)*
- Paced mode + Gemini GT priority + regression baseline *(qa)*
- Add PTT (push-to-talk) support via SIGUSR1/SIGUSR2
- Add ListenSession — push-based Rust crate API *(api)*
- Implement transcribe() + listen() high-level TS API *(api)*
- Design high-level TS API — transcribe() + listen() *(api)*
- Add `otoji mic` subcommand — stream mic to stdout as WAV *(mic)*
- RNNoise denoising + faster partial decode interval *(listen)*
- Noise gate + speech activity check *(listen)*
- Rewrite QA workflow + 3s VAD silence default *(qa)*
- Single-track sliding-window decode with fuzzy stability *(listen)*
- Sliding-window streaming architecture for SenseVoice *(listen)*
- Add otoji listen QA harness + matrix benchmark docs *(qa)*
- Gemini multimodal polish + sensevoice QA-driven fixes *(listen)*

## [0.1.1] - 2026-04-08

### Bug Fixes
- Publish placeholder under --tag placeholder *(bootstrap)*

### CI
- Extract reusable _build.yml + simplify ci/release; rename to @otoji/core
- Bump setup-node to latest *(release)*
- Drop NPM_TOKEN — npm OIDC trusted publishing handles auth *(release)*
- Review pass — split lint/bin/napi jobs, dedupe with release.yml
- Chain build/publish via job needs instead of tag triggers *(release)*

### Chores
- Add bootstrap-npm-packages.sh

### Features
- BYOK speech<->text web app, chrome extension, userscript *(web)*
- Add JS fallback wrapper so install works on every platform *(npm)*
- Piper / openai / elevenlabs / iflytek-pcm + auto provider *(tts)*
- Pipe-friendly TTS via `otoji say -` with Gemini provider *(say)*
- Accept WAV on stdin via `otoji listen -` *(listen)*

### Build
- Switch back to per-platform sub-packages *(npm)*
- Collapse to a single multi-arch otoji package *(npm)*
