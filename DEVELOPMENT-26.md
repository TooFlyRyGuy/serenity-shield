# Development 26 — Shared Protection
- Host keeps protection authority. Invite each current co-host using an individual private, single-use, two-minute code. Up to 32 co-hosts; no second RTMS session is started.
- One room-wide action lane; atomic automatic chat-alert reservations and recent shared outcomes prevent a second monitor retrying that incident. The live roster/waiting-room state is rechecked after obtaining the lane. A separate later alert after readmission may be handled.
- Host controls shared sensitivity, chat/rename automation, and audio/evidence opt-in. Each monitor controls local sound and reviews local alert copies. Recent automatic chat containment results identify host/co-host; full incident exports and manual/rename history remain local.
- Co-host heartbeats renew receiver authorization if the host app closes. This is conditional on Zoom continuing the existing RTMS stream and the private pilot's 15-minute authorization. Explicit host stop ends the room-wide pilot. Closing while a native action is unresolved remains fail-safe; verify in Zoom rather than blindly releasing or retrying a native action.
- AudioGuard remains level-only, on by default for authorized private testing; explicit pilot activation after participant notice/consent. Room-wide current RMS, peak, threshold, duration above threshold and sample count are transient; no audio recording/transcription/auto-mute. Conservative byte-order handling remains pending live validation.
- Punctuation/Unicode variation signals are review-only; normalized matching posts continue to drive verified containment. Alternating posts are review-only as before.
- Existing Joins/Leaves, separate app window, native Host Tools suspension instructions, queue verification and readmission behavior retained.

## Live tests deferred to the next session
1. Host and two co-hosts simultaneously monitoring; one actual waiting-room request per incident; separate offender while the lane is busy.
2. Co-host disconnect, host app close, native RTMS behavior and role demotion.
3. Audio level/peak/threshold calibration with consented normal speech and sustained loud audio.
4. Message variations and normal conversation; repeated legitimate posts and coordinated distinct guests.
5. Emergency lockdown by co-host; use native Host Tools as room-wide fallback.
6. Validate incident log, readmission handling, shared settings and shared outcome attribution.

Mock tests are not proof of live Zoom behavior. Do not use unvalidated beta as the sole protection for a real meeting.
