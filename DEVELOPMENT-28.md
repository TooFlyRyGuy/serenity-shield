# Build 28 · DoorGuard and personal layouts

Private beta. Test in an isolated Zoom desktop meeting before use. No new media scopes, bridge or Worker deployment required. Check the Zoom app configuration allows admitParticipantFromWaitingRoom, getWaitingRoomParticipants and getWaitingRoomState.

## Credits

DoorGuard adapts the waiting queue, delayed admissions, and protection against readmitting held guests from [Safety Helper by Katy and the Safety Helper project contributors](https://github.com/SafetyHelperProject/safety-helper/blob/53d46a31a071b2e197135fd1c1e369f4fcf07f33/safetybot/engine.py). Copyright (c) 2026 Safety Helper project contributors. Keep [the original MIT notice](Safety-Helper-LICENSE.txt) in distributions. The deployed app includes this file and links it in Settings.

## Behavior and limits

* Start monitoring to see DoorGuard. The original host can enable spaced admissions for new guests. Only enable one instance. Co-hosts review the queue and use Zoom for manual admissions. Local holds do not synchronize between windows. Confirm the pause with the primary host before manual intervention.
* The first armed snapshot stays on hold. New guests wait at least 10 seconds, then enter in first-observed order with 10/15/30/60 second gaps. Zoom determines order within one snapshot. Already seen IDs, earlier room names, ambiguous names, changes, and held guests need manual review. Names are hints, never proof of identity. New IDs and changed names can evade correlation. Three-second polling can miss brief transitions.
* Five current waiting guests observed within 30 seconds or a rapid room arrival alert pause automation. Check DoorGuard and restart explicitly. Lockdown stops further requests. Already submitted calls cannot be withdrawn. Verify any uncertain outcome in Zoom. Stopping clears the in-memory queue and holds.
* Rapid arrivals > Who arrived? opens DoorGuard with the latest qualifying 30-second snapshot of room entries. Observed display names, time, return and presence stay local until two minutes after the last qualifying sample or monitoring stops. No new names enter exports or persistent storage.
* Settings > Arrange dashboard cards supports drag, arrow buttons and reset. Six selectable slots per device, with separate orders for sidebar, two-column and three-column views. Local preferences do not follow a Zoom account across devices. Only card IDs and a slot number are saved for layouts.

## Verification

Run node door-test.cjs, node smoke.cjs, node room-ui-test.cjs, node bridge-test.cjs and node cloudflare/test.mjs. Run node layout-test.cjs with Playwright and CHROMIUM_PATH. Automated tests mock Zoom.

Live checks pending: use synthetic names. Verify disabled waiting room, host and co-host permissions, preserved holds after a host sends someone back, pre-existing queue, staggered entry, Hold, Pause, burst and lockdown interruption, role transfer, uncertain response and stop. Confirm names remain out of exported reports. Repeat layout checks in the Zoom sidebar and pop-out.
