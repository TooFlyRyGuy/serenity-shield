# Development 27 — Privacy-first protection modes
December 23, 2026 · Private beta · Live disclosure observations pending.

## Implementation
- Room Only: roster/joins/leaves, observed renames/reentry, coordination alerts,
  incident summaries, native host controls and host-confirmed manual roster containment.
  No RTMS authorization or start call; no content session or shared content claim.
- Privacy (default each app open): Room Only plus optional public ChatGuard.
  Explicit participant-notice/consent acknowledgement before starting. The existing
  authenticated bridge arms the receiver with audio=false; worker requests only chat.
- Enhanced: Privacy plus existing AudioGuard sustained-level beta. Explicit
  selection and acknowledgement; bridge arms the same session with audio=true.
  No speech recognition, automatic audio containment, video, transcript or screen-share.
- Full (future): disabled until VideoGuard is implemented and tested; no video read
  even if a Zoom permission is already present.
- Flagged public chat text retention is OFF by default. A host can opt in in Settings
  before starting the consented content session; previous incident logs remain in memory.
- Changing mode requires stopping the content session and confirmed Zoom stream stop;
  room monitoring and counters continue. Reacknowledge notice/consent for every start.
  Failed stop prevents mode change; use Zoom native controls or end the private meeting.
- Shared Protection co-hosts inherit the active host session, never launch another
  RTMS stream. Room Only prevents joining shared content. Existing action lane,
  verified sender checks, alert review, emergency controls and sensitivity retained.
- Auto rename containment still requires verified connected ChatGuard coverage; in
  Room Only, rename detection and manual host review remain. ChatGuard is repeat,
  alternating and variation-pattern detection, not a general profanity classifier.
- No Worker or bridge production logic/scopes changed: Dev26 already has explicit audio
  arm flag and chat-only default. Release requires matching Dev26 bridge and worker.

## Zoom configuration and important limitation
Turn off RTMS auto-start in the Zoom admin portal and for the development app's user.
Verify no other content-accessing apps are active during isolated tests.
Zoom Apps SDK startRTMS() takes no media-selection argument. Zoom may display the
granted RTMS media scopes independently of the individual receiver connections.
Do not suppress, falsify, or ignore Zoom disclosures. A chat-only receiver is not a
guarantee of a chat-only notification when the Marketplace app also has audio/video
scopes. RTMS scopes cannot be optional. If the Privacy mode test lists audio or
video, repeat with a separately authorized private chat-only app configuration
(no meeting_audio, meeting_video, transcript or screen-share scopes). Do not change
permissions on the existing development app without approval; preserve the current
Enhanced configuration. Never request video access just to test a future feature.

Official references:
- https://developers.zoom.us/docs/rtms/meetings/add-features/
- https://developers.zoom.us/docs/rtms/meetings/ux-participant/
- https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0063928
- https://appssdk.zoom.us/classes/ZoomSdk.ZoomSdk.html

## Participant-side disclosure test
Use NEW consenting private Zoom meetings, not an actual recovery meeting.
Host: desktop Zoom Workplace + Development 27. Observer: ordinary attendee on
second device, preferably native desktop; repeat on mobile and web separately.
No real participant names or meeting content in screenshots. Test harmless messages.

Record for every case: meeting/client versions and app scopes (names only), mode,
whether app open or monitoring started, exact banner/modal text, Active Apps Notifier
presence and listed content types, what the late joiner sees, whether it disappears
after stop, and host/receiver observed state. Record actual observations, not assumptions.

| Case | Host action | Receiver expectation | Participant observation |
|---|---|---|---|
| Baseline | Join private meeting; app closed | No Serenity Shield session | Pending |
| App open only | Open dashboard, do not start | No receiver session | Pending |
| Room Only | Select Room Only, Start monitoring; rename consenting guest, test join/leave | No RTMS start; roster counters update | Pending |
| Privacy, pre-start | Select Privacy, Start monitoring, leave consent unchecked | No RTMS start; roster updates | Pending |
| Privacy, active | Acknowledge consent, Start public chat protection; harmless repeat Everyone chat | One chat stream, audio Off; no new flagged text retained by default | Pending; note any audio/video labels |
| Privacy, stop | Stop content protection; leave roster active | Zoom stop verified and receiver lease closed; roster updates | Pending |
| Enhanced, active | Choose Enhanced, inform observers and obtain consent, start chat + audio protection | Chat plus level-only audio; no video/transcript | Pending; note precise media labels |
| Late join | Consented second observer joins active Privacy/Enhanced test | Existing session unchanged | Pending |
| Enhanced → Room Only | Stop content protection; verify stopped, select Room Only | No new content session, roster remains | Pending |
| Private chat-only app | Repeat Privacy using a separately configured chat-only authorization if broader media are disclosed | Same chat-only receiver; no audio/video scopes | Pending |
| Full | Disabled | No video request | Not testable until VideoGuard |

Pass criteria: Room Only never starts RTMS and no Serenity Shield content indicator
in the isolated test. Privacy requests only chat; if Zoom labels other media,
document and evaluate chat-only app configuration rather than claim privacy notice
success. Enhanced requests only chat+audio. Participant notices always remain native
and visible. Stop must be verified by Zoom before switching. Failures are documented,
not suppressed. If any media is unexpected, stop and verify in Zoom.

## Regression status
- Mock UI suite, bridge suite, Smoke suite and Cloudflare Worker suite pass locally.
- Layout suite updated to acknowledge content consent; Chromium executable is missing
  in local runtime, so actual layout and live Zoom notices remain unverified.
- No public Marketplace release or new permissions. Test only in consenting private meetings.
