# Verification record

What was checked against each milestone's completion evidence in [PLAN.md](../PLAN.md) and [PLAN-2.md](../PLAN-2.md), how, and with what result. Local checks used the production build under `wrangler pages dev` with local D1, in desktop Chrome on November 11, 2026. Production checks ran against https://routereplay-web.pages.dev on the same day.

## Automated tests (`npm test`, 129 tests)

| Area | File | Covers |
| --- | --- | --- |
| Scene contract | `tests/scene.test.ts` | Schema bounds, unknown fields, unsupported versions and presets, non-finite numbers, text limits, IATA/ICAO hints, unknown airports, DST offsets (summer/winter, spring-forward gap, fall-back repeat), `Z` handling, eastbound and westbound date-line crossings, connected/overlapping/duplicate legs, antipodal and same-airport legs, leg references, duration budget with a repair hint, repeated airports, key-order independence, and published JSON Schema ↔ validator agreement (Ajv) |
| Timeline | `tests/timeline.test.ts` | Monotonic flight profile, segment coverage, presentation→physical time mapping (start/end holds fixed, layover animates the real connection, zero hold is a cut), clamping, determinism under 200 shuffled out-of-order seeks on fresh and reused timelines, date-line path continuity, camera/heading over the pole for both presets, solstice subsolar point, separate label lifetimes for repeated airports, flown-trail reveal |
| API and persistence | `tests/api.test.ts` (Miniflare D1) | Create and read, credential hashing (no plaintext in any table), edit/owner capability separation, no credentials on reads, 401/404 non-enumeration, ETag/304, validation without saving, 413/415/400 bodies, creation rate limit with `Retry-After`, atomic `expectedRevision` replace, exactly one winner for concurrent writers, invalid updates preserve the scene, undo via revisions, idempotent create replay (encrypted at rest), key reuse with a different body, idempotent publish, edit cannot publish, immutable snapshot isolated from later edits, revalidating public cache, watch-page discovery hints and content negotiation, owner-only delete with 410 tombstones and no residual rows, cookie session exchange, CSRF header and Origin checks, agents cannot mint sessions, edit rotation revokes old tokens and sessions, sign-out, airport offset lookup, docs and schema rendering (no install step; `/skills/…` falls through), warnings and `next` on responses, storyboard routes, and (through a fake Durable Object) change notifications, viewer context with extrapolation and ETag changes, seek, activity with expiry, page reads that skip the object, and viewer/activity kept out of D1 and public data |
| Warnings | `tests/warnings.test.ts` | A 13-itinerary real-world corpus that must stay quiet, one realistic mistake per warning code, and the property that only the current leg's endpoints are ever labelled, with every visit (repeated airports included) introduced |
| Airport labels | `tests/labels.test.ts` | Slots, first and last frames matching the offline renderer's `labels.json` for its ORD→SFO→AKL demo at 9:16, the fixed slot until arrival, ground lock and recession, departed labels that never grow back (an Auckland–Wellington hop and the demo, in 16:9 and 9:16) |
| Aircraft shadow | `tests/planeShadow.test.ts` | The same symmetric silhouette every time, clear of the mask's edges; crisp on the ground and most diffuse at cruise, each softer level wider and fainter; gone at night, fading in with the Sun and with the dissolve weight; cast along a Sun at least 27° high from at most 0.3 lengths above the parked height |
| Storyboards | `tests/storyboard.test.ts` | Keyframe spacing and phases, local times, daylight, follow versus globe framing, screen time summing to the duration, cut connections, SVG content, escaping, antimeridian continuity |
| Live channel rules | `tests/live.test.ts` | Viewer report validation, latest report wins, activity expiry and events, activity message cleaning |
| Compatibility | `tests/compat.test.ts` | Saved published v1 fixture still plays, its connection animation, golden evaluated states at fixed frames, its pinned 12-keyframe storyboard, rejection of a different renderer major |
| Headers | `tests/headers.test.ts` | Static `_headers` CSP equals Function CSP |
| Hardware tiers | `tests/app/tier.test.ts`, `tests/toneMap.test.ts` | Phone exactly where the old rule gave low, software renderers and missing half floats at phone, overrides, the remembered step down, phone and laptop settings equal to the old constants, the jitter table, the export sample chooser, no app import under `src/shared`, and averaging tone-mapped samples ([below](#hardware-tiers-phase-1)) |

The API tests also cover weak ETag comparison, which Cloudflare compression requires.

`npm run smoke` against the running local server passed all 20 end-to-end HTTP checks: docs, schema, create, idempotent retry, read, anonymous rejection, conditional read, revise, conflict, invalid revision hint, edit cannot publish, publish, credential-free public read, no secrets or draft id in public data, isolation from later revisions, watch-page JSON link, edit cannot delete, owner delete, 410 afterwards.

## Milestone 1: contract and rendering spike

- **Same timestamps survive pause, seek, and export.** I exported a 20 s, 720×1280 clip in the browser, then compared decoded frames 0, 90, 200, 300, 420, and 599 with the live preview paused at the same frames (`scripts/browser/compare-frames.js`, preview at `?debug`). Mean absolute difference was 0.39–1.30 of 255 and PSNR 43.0–50.9 dB, consistent with H.264 loss. Repeating the comparison in reverse seek order gave identical numbers. A control that compared decoded frame 300 with preview frame 330 dropped to 32.9 dB, so the metric discriminates.
- **Invalid fixtures are rejected:** see `tests/scene.test.ts`.
- **No dependence on Python or Blender.** The renderer is TypeScript, three.js, and R3F. The `../routereplay` repository was read for concepts only: its trip format, presentation contract, sqrt-distance pacing, and the Dosis font. No code, data, outputs, or history was copied.

## Milestone 2: local agent workflow

- **A real HTTP-capable agent created and revised a journey without installation.** A fresh Claude subagent got only the Get Started prompt and a trip in prose. It was barred from reading the source. It read `/agent-docs`, built the spec, checked it with `/validate`, and created the draft with an idempotency key, with no validation errors. The trip included Lisbon's DST change on the night of the flight, and it chose the correct `+01:00` offset. In a follow-up turn it revised pacing, stop hold, and camera (revision 1 → 2) and published. A second fresh agent, told the creator declined the skill, created a Tokyo → Honolulu → Los Angeles date-line journey using the airport offset endpoint.
- **A compatible agent installed the skill and resumed in a later session.** The first agent installed `routereplay-web` from `/skills/routereplay-web.zip` into a project skills folder. A separate later `claude -p` session (Sonnet, MCP disabled) in a directory containing only that skill was given the draft id and credentials. It invoked the `routereplay-web` skill, fetched the current hosted `/agent-docs`, changed the scene to 1:1 (revision 3), and published a new watch link. The installed skill predated later doc edits, which shows that the hosted contract, not the installed copy, governs.
- **Get Started cases, all five exercised with live agents:**
  - Accepted: installed (above).
  - Declined: offered once, then created over HTTP.
  - Already installed: the later session used the skill without re-offering.
  - Unsupported: a Sonnet agent told it could not install skills made no offer and created an Anchorage → Frankfurt journey on production.
  - Failed: a Sonnet agent asked to install into a read-only folder got `Permission denied`, told the user, and created and published a Sydney → Singapore → London journey on production without choosing another location.

  The "unsupported" agent redacted its own create response and lost the owner credential. That led to a doc fix: capture the whole response first. The docs now also say that an identical retry with the same `Idempotency-Key` within 24 hours returns the credentials again.
- **Private preview and revision refresh:** the preview removed the `#k=` fragment from history before any request, exchanged it for an HttpOnly session, and picked up HTTP and WebMCP revisions while open.
- Agent feedback from these runs led to doc fixes: a dangling example reference in the skill, DST changes during a trip, optional fields, pacing arithmetic, `1:1`, phone support, owner-credential handover, and a public snapshot `revision` field. The airport offset endpoint was also added in response.

## Milestone 3: sharing

- **The public URL works in a fresh browser without credentials:** watch pages loaded in an isolated browser context with no cookies, at 1280 px and at 390 px phone width with no horizontal scroll. They registered no WebMCP tools.
- **Draft edits do not change it:** covered by the API tests and the smoke run.
- **Edit tokens cannot delete or publish:** covered by the API tests, the smoke run, and a manual `curl` call (`owner_required`).
- **Deletion:** after owner deletion the publication API answers 410 and the watch page shows "This journey was deleted". A browser-cache issue was found and fixed: snapshots were initially cacheable for 5 minutes, and they now revalidate with ETags on every view.

## Milestone 4: WebMCP

**Real WebMCP walkthrough on production.**

- **Setup:** Chrome 157 launched with `--enable-features=WebMCP`, which provides a native `document.modelContext`. An agent (Claude, driving `scripts/webmcp-cli.mjs`, which uses Puppeteer's WebMCP API over CDP) opened an owner preview link.
- **Discovery:** the browser listed `get_scene`, `seek_scene`, `set_scene`, and `publish_scene` with the declared input schemas and annotations: read-only for get and seek, consequential for publish.
- **Read and error:** the agent read revision 1. It then sent a change to 9:16 with a wrong offset (`-07:00` for SFO in January) and got `validation_failed` with the `/legs/1/departure` path and the hint `write 2031-01-05T21:30:00-08:00`. Nothing changed.
- **Fix and conflict:** it applied the hint and switched to the follow camera, getting revision 2 with `assetsReady: true`. The preview re-rendered. Resending the same change returned `revision_conflict`, `currentRevision 2`.
- **Seek:** `seek_scene` at 9.5 s reported phase `flight`, leg `sfo-akl`, the physical UTC time, the aircraft position, and the visible SFO label, and the page showed 0:09. A negative time returned `out_of_range`.
- **Publish:** `publish_scene` without `creatorRequested: true` was refused with `confirmation_required`. With it, a watch link was created that serves revision 2 publicly.

Earlier local checks with a stand-in for the same API showed that edit-only sessions do not register `publish_scene`. Public watch pages registered no tools then (they do since the change below). The HTTP path works without WebMCP (all agent runs above).

**Browser tools that share the page (November 13, 2026, local and production).** Chrome 157 with native WebMCP, driven through Puppeteer's WebMCP API against `wrangler dev` with the production build ([decisions.md](decisions.md#browser-tools-that-share-the-page-webmcp)), then on production after deploying.

- **Homepage:** offered `lookup_airport` and `create_scene`. The lookup gave HNL's zone and offset. `create_scene` made a two-flight draft (with a `compressed_connection` warning) and the page became `/s/{id}` with no fragment left, offering the seven draft tools; the result held no credential.
- **Draft:** `set_scene` fixed the warning and returned revision 2 with `assetsReady: true` in 34 ms. The chat said "Your agent changed your trip", showed "Your agent is working", and offered neither Publish nor Export meanwhile. A stale save returned `revision_conflict` with the current spec and no normalized record.
- **With the chat:** with the chat's request to read a message held open, `get_scene` reported `chat.changing`, and `set_scene` and `publish_scene` returned `creator_editing`; typing alone showed as `chat.typing`.
- **Looking and showing:** `get_storyboard` left the player as it was; `control_playback` paused at the SFO stop ("Connecting at SFO", local time, daylight), then played.
- **Publish and export:** publishing the same revision twice gave one link (`existing: true` the second time), both answered in the chat. `export_video` (square) ran in the chat, reported in `page.export`.
- **Watch page:** offered `get_scene` and `get_storyboard` (marked untrusted), `control_playback` and `export_video`, which opened the drawer with high and portrait chosen; a second export while one ran returned `export_running`.
- **HTTP alongside:** an HTTP `/viewer` seek paused the preview at 5 s, matching `viewer.at`; HTTP activity showed with its message and cleared on idle. An edit-credential session had no `publish_scene`.
- **Without WebMCP:** a browser without it (Chromium 152) fetched none of the tools' code, and the watch page's Export drawer chose, exported, cancelled and reset as before.
- **On production (the same day, after deploying `425f76e`):** `npm run smoke` passed. Headless Chrome 157 with native WebMCP on https://routereplay.video:
  - The homepage offered `lookup_airport` and `create_scene`. The lookup gave both of ORD's offsets for a time when clocks fall back.
  - `create_scene` made a synthetic two-flight draft. The result held no credential, and the page offered the seven draft tools.
  - `set_scene` returned revision 2 with `assetsReady: true` in about 1.1 s, including the network round trip. The chat said "Your agent changed your trip" and showed "Your agent is working". A stale save returned `revision_conflict` with the spec.
  - With the preview paused at 4 s, `get_storyboard` left it there. A preview plays on its own when it opens, so time moves between reads until something pauses it.
  - Publishing twice gave one link (`existing: true` the second time), and the chat answered both requests.
  - The watch page offered the four tools, with `get_scene` and `get_storyboard` marked untrusted, and its result didn't contain the draft's id.
  - Both synthetic drafts were deleted afterwards. The chat-gating and export checks were not repeated.

**Not covered:** ChatGPT desktop's built-in browser was not available in this environment, so compatibility is claimed only for Chrome's native WebMCP as exercised above.

## Milestone 5: export and device quality

- **Short decoded clip matches the timeline:** see milestone 1. Export is gated by a WebCodecs check, `canRenderMediaOnWeb`, and a real 15-frame probe export that must decode at the expected size. Full exports of 19–20 s clips took 9 s and also succeeded under the production CSP.
- **Cancellation:** cancelling at 11% showed "Export cancelled", left no file, and playback continued.
- **Weak or unsupported devices keep playback:**
  - With WebGL disabled, the page shows a clear note, the route summary, and Share.
  - Forcing WebGL context loss showed an explanatory overlay with the summary. "Restore 3D view" remounted the canvas at low quality with a fresh context.
  - The emulated phone started at low quality automatically.
- **A playback bug found and fixed:** the Remotion Player waited for an AudioContext to resume and never advanced on a machine whose audio device errored. The Player now starts muted, since journeys are silent.

## Milestone 6: limited public launch

**Deployed** on November 11, 2026 to Cloudflare Pages project `routereplay-web` (https://routereplay-web.pages.dev) with D1 database `routereplay` (`786bdf85-d8da-41c8-9efb-f2c4fd42bc1e`). The `RATE_LIMIT_SALT` secret is set.

- **End-to-end creation and public playback on deployed URLs:**
  - `npm run smoke` against production passed all 20 checks. The first run found that Cloudflare's Brotli compression weakens ETags, which broke conditional polling; the fix is weak `If-None-Match` comparison, now tested.
  - Real agents created, revised, and published on production: the unsupported, failed-install, and WebMCP runs above.
  - A fresh browser context with no cookies played a production watch link and exported a 20 s MP4 in 9 s. The export logged no license warning.
  - An emulated phone (Fast 4G, 4× CPU) loaded a watch page cold with 916 KiB transferred, and the globe appeared at 2.6 s.
- **Storage restore and deletion:**
  - D1 Time Travel is active.
  - `wrangler d1 export --remote` produced a 26-row dump containing no plaintext credentials. It was restored into a scratch database, `routereplay-restore-test`.
  - Row counts matched production (3 scenes, 4 revisions, 2 publications, 2 tombstones), and a known publication loaded from the restore. The scratch database was then deleted.
  - Owner deletion on production returned 410 for the deleted watch link (smoke run).
- **No secrets in public JSON or logs:**
  - The smoke checks confirm public snapshots contain no credentials or draft ids.
  - A production `wrangler pages deployment tail` covering 35 requests (agent creates, revisions, publications, session exchange, WebMCP) contained no token-like strings, no console output, and no exceptions.
  - Internet scanners were already probing (`GET /api/.env`) and received 404 JSON.
- **Independent external agent on the deployed URL:**
  - **Agent and setup:** a Codex agent (OpenAI GPT-6 Astra, a different provider from the Claude agents above) got only the Get Started prompt and a Toronto → Vancouver → Tokyo trip, and was barred from the source.
  - **Create:** it read `/agent-docs` and resolved every offset with the airport endpoint. Vancouver is `-07:00` on 7 March 2031: under current tz data (tzdata 2026c in Node, Python's system zoneinfo, and the Worker) British Columbia observes permanent UTC−07:00, so this is correct. It created the draft with no validation errors.
  - **Revise and publish:** it revised the same draft (revision 1 → 2: 9:16, Pacific leg exactly +2.0 s while the first leg stayed at 4.0 s, using the documented pacing arithmetic) and published. It then confirmed the watch data credential-free (`/w/r3ni8wf42kyl`). The skill offer was declined as scripted.
  - **Finding:** its first schema fetch used Python's `urllib` and got `403 error code: 1010`. Cloudflare's Browser Integrity Check on `*.pages.dev` blocks the `Python-urllib/*` User-Agent on every path, while curl, `requests`, and custom User-Agents pass. The zone setting cannot be changed on `pages.dev`. The agent docs now tell agents to send a descriptive User-Agent and explain error 1010, and the runbook covers the WAF exemption for a custom domain.
- **Export on real hardware:**
  - Exports ran in headed (not headless) Chrome 157 on this laptop's real GPU. WebGL reports `ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Max)` and `VideoEncoder` is available. This is the plan's "ordinary laptop".
  - All the DevTools-driven playback, export, frame-comparison, cancellation, and context-loss checks above ran in that browser.
  - `scripts/browser/export-check.mjs` also passed in headless Chrome against production: playback advanced, and the 20 s MP4 exported in 9 s and decoded at 720×1280, 20.0 s, with no console errors.
  - Firefox 147 is installed, but it never opened its automation endpoint in this environment (WebDriver BiDi did not start, with or without the command sandbox), so it was not tested.
  - Safari automation needs `safaridriver --enable`, which requires an administrator.
  - Both remain manual checks, along with a phone.
- **Usage visibility:** `npm run usage` (`scripts/usage-report.mjs`) reads Cloudflare GraphQL analytics and D1 metadata. It reports 24-hour Function requests for this project, unattributed requests, and the account-wide total. It also reports D1 rows read and written and storage, compares each against the free limits, and exits with status 1 at 70%. The first run showed about 6,600 requests per day already used account-wide by other projects. Dashboard notifications could not be created: the wrangler token gets "Authentication error" from the alerting API.
- **Licensed asset inventory, quotas, runbook, and compatibility notes:** [assets.md](assets.md) (Remotion Free License eligibility checked; `free-license` key set), [budgets.md](budgets.md), [runbook.md](runbook.md), [compatibility.md](compatibility.md).

## Move to a Worker with push updates (plan 2, milestone 7)

On November 11, 2026 the site moved from Cloudflare Pages to one Worker. The Worker serves the static assets and the API, and runs a `SceneLive` Durable Object per draft for live updates.

- **Tests:** 87 automated tests pass. New ones check that change notifications fire only after successful replace, publish, delete, and edit-key rotation, and never after a conflict. They also check that the live route accepts only authorized, same-origin WebSocket upgrades.
- **Local (`wrangler dev`, real Durable Object):**
  - All 24 smoke checks passed. A browser session opened the live socket and received `{"type":"changed"}` for a revision, a publication, and a deletion.
  - In Chrome, an open preview made 4 requests in 33 seconds, including one revision pushed after 20 idle seconds that appeared within about a second. Polling would have made about 11.
- **Production:**
  - The same 24 checks pass at https://routereplay-web.resonantconcepts.workers.dev, including both live pushes.
  - Static pages carry the CSP from `_headers`, and `/_headers` itself isn't served.
  - Existing data carried over through the shared D1 database: a watch link published before the move loads from the new address.
- **Old links:** `routereplay-web.pages.dev` now answers every path with a 308 to the Worker, preserving the path and query, including API POSTs that keep their method.
- **Known:** `*.workers.dev`, like `*.pages.dev`, rejects Python's default `Python-urllib` User-Agent with `error code: 1010`. The agent docs already tell agents to send a descriptive User-Agent.

## Plan 2 completion evidence

Each completion criterion in [PLAN-2.md](../PLAN-2.md#delivery-sequence), and where it was met. "Outside agent" means an agent not running in the developer's session: a Codex thread, or a separate `claude -p` process.

| Milestone | Required evidence | Met by |
| --- | --- | --- |
| 7 | Smoke test receives pushed events locally and in production | Milestone 7 section; still passing in the 40-check smoke |
| 7 | Revision appears within about a second, with no polling | Milestone 7 browser check |
| 7 | Old `pages.dev` links redirect with 308 | Milestone 7 section |
| 8 | A real agent completes a journey from the shortened prompt with no install step | Ten agents, each through create, revise, and publish: a fresh Claude agent (milestone 8); then in milestone 10, Codex Sol (scripted, then live), Codex Astra (twice), Codex Terra (twice), separate Claude Code sessions on Sonnet (twice), and Haiku |
| 8 | Unit tests for every warning code and for storyboard keyframes | `tests/warnings.test.ts`: each of the five codes has a triggering case and a quiet corpus. `tests/storyboard.test.ts` |
| 8 | Published fixture's storyboard pinned like its golden states | `tests/fixtures/publication-v1.storyboard.json` |
| 8 | A real agent mentions a warning to the creator | Three agents. The milestone 8 Claude agent asked about the year after `far_future_or_past`. Two live outside agents: the Sonnet session explained `compressed_connection` and offered a 2-second pause, and the Haiku session explained how it resolved `short_screen_time` |
| 8 | A real agent uses a storyboard to confirm a change | The milestone 8 agent (6.97 s → 13.97 s), the milestone 9 agent, scripted Codex (`?at=7`), and live Codex (`?at=8.2,10.4,12.6` after its save) |
| 9 | A real agent resolves "slow down this part" from viewer context without asking which leg | Ten of eleven sessions, without a clarifying question, across Claude (Opus subagent, Sonnet, Haiku) and Codex (Astra, Sol, Terra). The miss was a Terra agent dropped mid-conversation that never consulted the service. After the create-response hint shipped, four of four fresh agents resolved it |
| 9 | Activity banner appears and expires | Local browser check (appeared, then gone at 3 minutes with the API reporting idle). Production page recorders saw it appear and clear for two agents |
| 9 | Viewer state never reaches D1 or public data | API tests scan every D1 table and public JSON; the production smoke checks public JSON |
| 10 | Get Started walkthroughs by agents outside the developer's session | Nine, across two providers and five models: Codex GPT-6.1 Sol (scripted, then live), GPT-6 Astra (twice), and GPT-6.1 Terra (twice); and separate Claude Code sessions on Sonnet 5.5 (twice) and Haiku 5.5. Each completed create, revise, and publish, independently verified through the public storyboard |
| 10 | Written outcome for A6 | [decisions.md](decisions.md#notes-pinned-to-a-moment-plan-2-a6-not-adopted): not adopted |
| 10 | Agent docs, runbook, and budgets updated | `agent/workflow.md`, `agent/reference.md`, the runbook's live-channel section, and the budgets' new rows |
| Carried from plan 1 | Firefox export | Firefox 160 played and exported a 720×1280, 17.5 s MP4 that decodes |
| Decision to validate 4 | Custom domain | Stay on `workers.dev` for now ([decisions.md](decisions.md#hosting-address-workersdev-for-now)) |

The A6 and activity outcomes are judgments from eleven "this part" sessions and eleven agents that changed drafts. The owner reviewed and accepted the A6, activity, and hosting outcomes on November 11, 2026. [PLAN-2.md](../PLAN-2.md#outcomes-milestone-10) lists what would reopen each.

## Agent signals (plan 2, milestone 8)

Shipped to production on November 11, 2026: no installable skill, `next[]` on every successful response, advisory `warnings[]`, and storyboards (JSON and SVG).

- **Tests:**
  - `tests/warnings.test.ts` runs a corpus of 13 plausible real-world itineraries that must produce no warnings: ultra-long-haul SIN–JFK, date-line crossings both ways, a polar route, PER–LHR, a 40-minute island hop, a congested shuttle, multi-day stays, same-day returns, a connection across the Pacific, twelve island-hopping legs, a 9:16 follow-camera clip, and a recent past trip. It also has one realistic mistake per warning code: an arrival a day late, an a.m./p.m. slip, an impossible speed, a 21-hour block, legs too brief to follow, and a 5-day stay shown for 0 s.
  - `tests/storyboard.test.ts` covers keyframe spacing, phases, local times at both ends, daylight, follow versus globe framing, screen time adding up to the duration, cut connections, SVG content, escaping, and antimeridian continuity.
  - The published fixture's 12-keyframe storyboard is pinned in `tests/fixtures/publication-v1.storyboard.json` beside its golden states.
  - API tests cover warnings on validate, create, and replace; `next` on every agent-facing success; storyboard access rules, query validation, the public publication storyboard, 410 after deletion, and `validate?storyboard=n`. Other tests check that `/skills/…` now falls through to the app shell and that the docs contain no install step.
- **Dropped warning, `label_crowding`:** the renderer fades one airport label out (from 30% of the outgoing leg) before the next fades in (from 50% of the incoming leg). So two labels are never both more than half visible, even with legs squeezed to the 1-second minimum. A test pins that property instead, so a renderer change that breaks it brings the warning back into question.
- **Cost:** a 24-keyframe storyboard takes about 0.9 ms of CPU, and the warnings about 0.01 ms, well inside the Workers free-plan CPU limit.
- **Production:** all 32 smoke checks passed at https://routereplay-web.resonantconcepts.workers.dev, including create warnings and next steps, draft and public storyboards, the SVG, and the removed skill download.
- **Real agent, from the shortened prompt.** A fresh Claude agent got only the new Get Started prompt and a scripted creator, and was barred from reading files or source.
  - The trip, Boston → Lisbon → Madeira, contained a year typo: 2029 for 2027.
  - The agent ran a dry run first. Only the service's `far_future_or_past` warning caught the typo, and the agent asked: "you wrote June 14, 2029, which is more than two and a half years from now. Is 2029 the right year?" It rebuilt the spec with 2027 after the scripted correction.
  - It created the draft (no install step) and checked the storyboard, noting that the Atlantic crossing is in darkness until daylight near Portugal.
  - Asked to "slow down the Atlantic crossing" and make it vertical, it used the storyboard to confirm the crossing went from 6.97 s to 13.97 s with the other leg and the stop unchanged. It also viewed the SVG sketch.
  - It published (`/w/d2v6ro10jiv7`). An independent check of the public storyboard confirmed 9:16, 21.5 s, and BOS–LIS at 13.97 s.
- **Warning raised live by an outside agent:** in milestone 10's live walkthrough, a separate Claude Code session received a `compressed_connection` warning after the creator asked to cut a 3-day stop, and explained it to the creator, offering a 2-second pause instead. See the milestone 10 section.
- **Doc fixes from that run:**
  - The year warning's hint now says to ignore it only once the creator confirms the date.
  - Validate's `next` now covers revising (PUT) as well as creating.
  - The pacing instructions give an explicit weight formula with an example.
  - The reference documents that a publication's record is under `scene`.
  - The owner-credential instruction says to give it, not offer it.
  - The SVG now has a legend explaining markers and night shading.

## Live loop (plan 2, milestone 9)

Shipped to production on November 11, 2026:
- The preview reports where the creator paused, seeked, or resumed.
- Agent reads include `viewer` (evaluated with the shared timeline) and `activity`.
- `POST …/viewer` moves open previews to a moment, and `POST …/activity` shows "Your agent is working: …", which lapses after 3 minutes.

- **Tests:**
  - `tests/live.test.ts` covers viewer-report validation, the latest report winning, activity expiry, and message cleaning.
  - The API tests drive a fake Durable Object that uses the same rules. They check:
    - Viewer context against the current revision, including extrapolation while playing and an ETag change when the viewer moves.
    - That the page's own reads never ask the object.
    - Seek delivery and validation.
    - Activity set, expiry, and idle.
    - That neither the viewer nor the activity message appears in any D1 table or in public publication data.
- **Real Durable Object:** the smoke test opens a browser-style socket and checks each of these, locally and in production (all 40 checks):
  - A reported pause reaches an agent read as `at` with a summary.
  - A seek arrives on the socket.
  - Activity is pushed, and a second preview opening mid-activity receives it on connect.
  - Activity appears in reads, and idle clears it.
  - Public data contains neither.
- **Browser (local Worker, Chrome):**
  - The page reported its initial position ("At ORD before departure").
  - An API seek to 12 s moved the player to 0:12, and the page reported 12 s back.
  - Playing with the keyboard produced a playing report, extrapolated correctly across the loop. Pausing again reported 7.47 s ("Connecting at SFO").
  - The activity banner appeared at once. With no idle sent, it disappeared on its own at the 3-minute mark, and the API then reported `idle`.
  - After a save, `viewer.revision` showed the old revision for about one second, until the page re-reported.
- **Real agent, "slow down this part" (production).**
  - Setup: a Chicago → San Francisco → Honolulu → Sydney draft was open in Chrome. Acting as the creator, I pressed Play and then Pause partway through the second flight (8.63 s, SFO → HNL, 48%). A fresh Claude agent, told only that the creator said "Slow down this part a bit, it goes by too fast", re-read the docs.
  - It read `viewer.at` and did not ask which part. It told the creator: "I took 'this part' to mean the San Francisco → Honolulu flight, since your preview was paused about halfway through it."
  - It doubled that leg from 4.50 s to 9.00 s, with the other legs unchanged (3.95 s and 6.55 s), and confirmed the change with the storyboard.
  - Unprompted, it posted activity. A recorder in the creator's page logged "Your agent is working: Slowing down the San Francisco to Honolulu flight" at 16:54:28, revision 2 arriving at 16:54:44, and the banner clearing when the agent sent idle.
  - It moved the view once to the start of the slowed leg. When the creator asked, "Can you show me the layover in Honolulu?", it moved the view to 16.2 s ("Connecting at HNL"), which the screenshot confirmed.
- **Fixes from that run:**
  - The page now reports again after a new revision loads.
  - The docs explain `viewer.revision`, say that a paused position doesn't go stale, and explain what setting `durationSeconds` costs.
  - The activity guidance now says "more than about 10 seconds in all".
  - A storage alarm deletes expired activity text instead of leaving it in the object's storage.

## Review (plan 2, milestone 10)

- **Scripted walkthrough by an agent outside the developer's session.** A Codex agent (GPT-6.1 Sol, a different provider and harness, started through T3 Code's delegation) got the shortened Get Started prompt, a scripted creator, and no access to files.
  - It caught the creator's slip (landing in Anchorage "July 11" for a 2 h 40 min flight) and asked about it before creating.
  - It created the draft and checked the storyboard. When the creator said the stay "flashes by", it posted activity, lengthened the Anchorage stop from 1.5 s to 5 s, confirmed that with the storyboard, and cleared the activity.
  - It published (`/w/vcv0xcgvhd62`). An independent check of the public storyboard confirmed the 5 s stop and both flights unchanged (4.19 s and 5.81 s).
  - It reported no API errors or documentation contradictions.
- **Four live walkthroughs by agents outside this session.** In each, I acted as the creator turn by turn: I answered the agent's actual questions, opened its preview in Chrome, played it, paused, and pointed at the screen without naming the leg. A recorder in the page logged revisions, seeks, and banners.
  - **Codex (GPT-6 Astra, its own T3 thread), London → Singapore → Bali, vertical:**
    - Before creating anything, it asked for the arrival time and what "two days later" meant.
    - It created a 9:16 draft and checked the storyboard.
    - I paused on the Singapore stop and wrote only "Can this bit stay on screen longer though? It's over in a blink." It read the viewer context ("You've paused at the Singapore stop") and set the stop to 4.5 s from 1.5 s.
    - The page showed "Your agent is working: Giving your Singapore stop more time", then revision 2, then the banner cleared.
    - On request it published `/w/gueuppsz7ag5`, verified as 9:16 with the stop at 4.5 s and the creator's times.
  - **A separate Claude Code process (`claude -p`, Sonnet 5.5, no MCP servers, run from an empty folder), Boston → Reykjavik → Copenhagen:**
    - It asked for flight times rather than guessing them. When I corrected a date, it noticed unprompted that the 3½-day Reykjavik stay passed in 1.5 s.
    - I paused over the night-time city lights and wrote "I love this part with all the city lights. Can you slow it down a bit so it lingers?" It replied, "You were paused partway across the night-time Atlantic on the Boston to Reykjavik flight, so I took that to be the part you meant." It doubled that flight to 11.5 s, set the stop to 5 s, and moved the view to show the change.
    - It published `/w/wy64tsojodij`, verified as revision 2 with BOS–KEF at 11.5 s.
    - Asked for a 15-second Instagram version, it trimmed to 9:16 within the limits. Asked to remove the Reykjavik pause, it passed on the service's warning: "The service gave one warning, which is that the 3-day stay in Reykjavik now passes in 0 seconds. That's what you asked for, so I've left it. You said Reykjavik is your favourite part, so I can bring back a short 2-second pause if you change your mind."
    - The open preview followed revisions 2, 3, and 4 live.
    - Its own session log shows that it fetched the storyboard right after creating the draft. After later saves it relied on the timing in each save response, and it never posted activity.
  - **Codex (GPT-6.1 Terra, its own T3 thread), Toronto → Vancouver → Tokyo:**
    - It asked which Toronto airport (YYZ or YTZ) before creating.
    - I paused over the Pacific and wrote "Can you slow this bit down? I want to savour it." It replied "You're paused halfway across the Pacific, so I'll slow down the Vancouver-to-Tokyo flight" and doubled it to 12.0 s.
    - It published `/w/wz4ibrcthlsm`, verified as revision 2.
    - A later request (square format and a longer Vancouver stop) was applied and checked with the storyboard.
  - **A separate Claude Code process (Haiku 5.5), Madrid → Lima → Cusco:**
    - Its dry run returned `short_screen_time` for the 586 km Lima–Cusco hop. It lengthened that leg and told the creator: "The first validation flagged that the short Lima to Cusco hop would flash by in 2 seconds…"
    - It also checked a 24½-hour gap in Lima with the creator.
    - I paused mid-Atlantic and asked the opposite: "this part drags on a bit, can you speed it up?" It replied "your preview was paused about halfway through Madrid to Lima" and cut that flight from 8 s to 5 s.
    - It published `/w/98rp7c334d6u`, verified as revision 3 with MAD–LIM at 5 s.
  - **Nudge checks.** I created two Chicago → Sydney drafts, opened each preview, and paused mid-flight on SFO → HNL. Each fresh agent was told it had created the draft earlier and got only "Slow down this part a bit, it goes by too fast."
  - **Separate Claude Code session (Sonnet), from its session log:**
    - It re-read the docs and read the draft at 23:12:54. The response contained the nudge ("The creator has the preview open. Before work that will take more than about 10 seconds, POST …/activity…").
    - It saved at 23:13:04 without posting activity, and the page recorder saw no banner. It didn't say why; the read-to-save gap was 10 s.
    - It resolved "this part" from viewer context ("I slowed down the San Francisco → Honolulu flight, which is where you had paused") and doubled it.
  - **Codex Terra, dropped in mid-conversation:** it made no requests at all and asked "Which part would you like me to slow down?" When I answered "The bit I've got paused on my screen right now!", it replied "I can't see where your preview is paused from here."
    - Because it never read the docs or the draft, viewer context couldn't help it. This is the one session where "this part" wasn't resolved.
    - In response, the create response's `next` now tells every agent, at first contact: "Later, if the creator says 'this part' or 'here', GET the draft first: viewer.at says where their preview is paused." It's deployed, and a production create shows it.
  - **Codex Terra again, through the real flow after that fix (Dubai → Cape Town → Johannesburg):**
    - It asked which Johannesburg airport, then created the draft and so received the new hint.
    - I paused at 0:05 and wrote "Can this part go a bit slower? It rushes by." It replied "I'll check where you've paused the preview so I can slow down the right part", read the draft, and said "You've paused during the Dubai-to-Cape Town flight".
    - It slowed that flight from 7 s to 10.1 s, checked the storyboard, and the page received revision 2 live. Read-to-save took 7 s, and it posted no activity.
    - It published `/w/mb81a2ssj4a6`, verified as revision 2 with DXB–CPT at 10.1 s and the creator's times.
  - **The hint, checked on three more fresh agents in parallel.** Each started from the Get Started prompt, created a draft (so it saw the hint), was told "this part" or "this bit" against a paused preview, and published.
    - **Codex Astra (Paris → New York → Los Angeles):** "I'll check where you've paused the preview… You've paused on the New York–Los Angeles flight." The page showed "Your agent is working: Slowing down the New York to Los Angeles flight". Published `/w/bpw6gzz9c4nq`, verified revision 2.
    - **Codex Sol (Seoul → Bangkok → Phuket):** "You're paused near Phuket on the Bangkok–Phuket flight". It doubled that flight from 3 s to 6 s. The page showed "Your agent is working: Slowing the flight to Phuket". Published `/w/9uydihqb1cm6`, verified revision 2.
    - **Separate Claude Code session on Sonnet (Frankfurt → Singapore → Sydney):** "I took 'this part' to mean the Frankfurt to Singapore flight, because your preview was paused near the end of it". It slowed that flight to 10.9 s, and also slowed the second flight so it wouldn't feel rushed, and said so. No activity. Published `/w/16a4e2jiq8zf`, verified revision 2.
    - Since the hint shipped, all four fresh agents resolved "this part" without asking.
- **Activity nudge (earlier runs):** neither of the Terra and Haiku walkthrough agents posted activity. After their first changes, agent reads of a draft with an open preview gained a `next` line suggesting it. Both agents' next changes went straight to a save without reading first, so they never saw the nudge. Each of those turns took about 14 s, and the preview showed each saved change within about a second.
- **Live Codex run, from its thread log:** it read the draft (with viewer context), posted `working`, saved the change, confirmed it with `GET …/storyboard?at=8.2,10.4,12.6`, posted `idle`, and only then replied.
- **A6 notes:** not adopted. See [decisions.md](decisions.md#notes-pinned-to-a-moment-plan-2-a6-not-adopted) and the outcomes in [PLAN-2.md](../PLAN-2.md#outcomes-milestone-10).
- **Activity:**
  - Five of the eleven agents that changed a draft after milestone 9 posted `working` and `idle`: the milestone 9 Claude agent, scripted Codex Sol, and live Codex Astra, plus Codex Astra and Sol again after reading the nudge.
  - Of the five agents that read the nudge, the two Codex agents posted activity. Sonnet (twice) and Terra didn't; they went from read to save in 7–10 s, at or under the nudge's 10-second threshold.
  - Every other change took 7–30 s.
  - The preview showed every saved change within about a second.
  - Explicit activity stays, with the read nudge and no banner derived from traffic; see [PLAN-2.md](../PLAN-2.md#outcomes-milestone-10).
- **Docs, runbook, budgets:** the agent docs cover warnings, storyboards, viewer context, seek, and activity. The runbook has a live-channel section, and the budgets list the new per-request costs.
- **Usage after milestones 8–9:** Route Replay used 152 Worker requests (0.15%) and 56 Durable Object requests (0.06%) in 24 hours, including every smoke run and walkthrough, with no Worker errors.
- **Firefox export (carried over from plan 1), verified.**
  - Firefox wasn't installed, so `npx @puppeteer/browsers install firefox@stable` downloaded a test build (Firefox 160.0) into a scratch folder, with nothing installed system-wide.
  - `scripts/browser/export-check.mjs --browser firefox` ran it headless against the production watch page `/w/gueuppsz7ag5`. WebGL 2 was available and playback advanced from 0:00 to 0:02.
  - The full export finished in 11 s, giving `routereplay-lhr-sin-dps.mp4` at 6.3 MB, which decodes at 720×1280 and 17.5 s. There were no console errors.
  - Remotion browser rendering and export are now verified in all three major engines: Blink, WebKit, and Gecko.
- **Hosting address:** stays on `workers.dev` for now; see [decisions.md](decisions.md#hosting-address-workersdev-for-now).

## Creator-driven Get Started run (production)

On November 11, 2026 the owner pasted the landing page's Get Started prompt into their own agent session (Claude Code). The run went as follows:

1. **Skill and trip.** The agent read `/agent-docs` and offered the `routereplay-web` skill once; the creator declined. It asked for the trip, and the creator gave a two-flight journey with only one departure time.
2. **Clarification.** The agent didn't invent the missing times and asked for them. The creator added that the first flight had left two hours late, and asked the agent to look up the likely connection.
3. **Research.**
   - The agent identified the first flight and its scheduled times.
   - Recent block times gave the delayed flight's likely arrival.
   - It found the likely rebooking onto a later flight after the missed connection.
   - Every offset was resolved with `/api/v1/airports`, including two that had just changed from daylight time.
4. **Draft.** It checked the spec with `/validate`, then created the draft with an idempotency key and a descriptive User-Agent. It saved the full response privately before printing anything. The creator reviewed the preview ("It looks correct").
5. **Publish.** On "Publish", the agent re-read the draft (still revision 1), published that revision, and confirmed the watch link works without credentials.

## Representative phone (real device)

Measured on November 11, 2026 on the owner's iPhone, driven through macOS iPhone Mirroring, against production. The browser was Chrome for iOS 157 (WebKit 605.1.15, iOS 27.3) in a fresh Incognito tab, so the load was cold. Every iOS browser uses Apple's WebKit engine. The figures come from the watch page's `?measure` panel (`src/app/components/MeasurePanel.tsx`), which records them on the device and displays them; nothing is uploaded.

| Measurement | Result |
| --- | --- |
| Device | iPhone, 393×852 at 3×, 4 reported cores, WebGL 2 "Apple GPU", max texture 16384, `VideoEncoder` available |
| Quality chosen automatically | low (`earth-day-low`, `earth-night-low`); unchanged after playback |
| Transfer (cold) | 919 KiB |
| DOMContentLoaded | 326 ms |
| First rendered journey frame | 981 ms after navigation |
| Playback | 29.8 rendered frames/s for a 30 fps composition; playback speed 0.99× real time; main-thread frame interval 17 ms median, 17 ms p95 |
| Export capability | Supported: MP4/H.264; 15-frame probe decoded |
| Full export (20 s, 720×1280, follow camera) | 10.3 s render and encode, 11.1 s including check and probe; 3.1 MB; decodes at the expected size |
| Label legibility | 9:16 follow camera: the `SFO` label is clearly readable. 16:9 globe at phone width (the player is about 390 px wide): the `SYD` label is readable, about the size of the player's time display |

This closes the plan's "representative phone" budget and confirms Remotion's browser rendering and export on real phone hardware.

**One input mistake during setup:** before the mirroring window had focus, a synthetic click was delivered as a long press and put the home screen into edit mode. It was exited immediately with Done. No app or setting was changed.

## Desktop Safari (real browser)

Safari 27.3 (WebKit 605.1.15) on the same Apple M1 Max laptop, opened normally with the production watch page and `?measure`, then read from a screen capture:

| Measurement | Result |
| --- | --- |
| Quality chosen automatically | standard (`earth-day-standard`, `earth-night-standard`) |
| Transfer | 1,806 KiB |
| First journey frame | 943 ms |
| Playback | 29 rendered frames/s; playback speed 0.99× real time; frame interval 17 ms median, 18 ms p95 |
| Export | MP4/H.264, probe decoded; full 20 s 720×1280 export in 8.4 s (9.1 s with check and probe); 6.2 MB; decodes |

Together with Chrome on the laptop and Chrome/WebKit on the iPhone, Remotion browser rendering and export are verified on both target device classes and in both major engines (Blink and WebKit).

## Hardware tiers (phase 1)

November 15, 2026 ([decisions.md](decisions.md#hardware-tiers-and-cleaner-exports)). Headless Chrome 157 on the M1 Max's GPU (`--use-angle=metal`), against a local Worker from this branch, with the build before it (9357a8b) served beside it from a second worktree. The machine was shared with other agents' work.

- **Tests:** `tests/app/tier.test.ts` checks that the tier is phone exactly where the old `initialQuality` gave low (over 1,080 combinations of screen, memory and cores), that software renderers, a performance caveat, no half-float target or no WebGL 2 give phone, the overrides and the remembered step down (GPU, build, a week, never a promotion), that phone and laptop settings are the old constants (pixel ratio included, at ratios from 0 to 3), the jitter table (fixed, centred to under 1/N of a pixel, inside ±½, centre last), the sample chooser against its budget and margin, and that nothing under `src/shared` imports the app. `tests/toneMap.test.ts` checks the average of tone-mapped samples (one sample is the old value; a bright edge stays in proportion and inside the display range).
- **Playback unchanged, pixel for pixel.** The paused preview (`?debug`) at 2–9 s of the three test journeys, and four moments each of the London–Amsterdam close-up and New York–Boston at night, against the build before: 0 differing pixels in all 32 laptop frames. At phone tier (`?tier=phone`, against the old build with 4 cores, so low quality): 0 in all 24. Both fetched the same textures.
- **Same moment at every tier** (`scripts/browser/tier-compare.mjs`, at 1/8 resolution against laptop): phone 33.9 dB or more, mean luminance within 0.996–1.004; desktop 43.9 dB or more, within 0.975–1.000, over five journeys at 1 and 8 samples. Desktop with 16 atmosphere steps failed it once: 3.4 % darker at dusk over Johannesburg, hence 12.
- **Export against preview at the same tier and samples:** 34.5–48.2 dB over the five journeys, laptop and desktop, 1 and 8 samples. That is below milestone one's 41 dB in some frames, but for the three test journeys the build before gives the same figures at the same frames (36.0–47.8 dB at one sample): H.264 softening dense city lights and fine cloud, at the same moment. Eight-sample exports match eight-sample previews as closely as one matches one, so the preview and the export accumulate alike.
- **What samples change:** the preview at 8 samples against 1 differs at 44.6–55.5 dB, a mean of 0.10–0.43 levels, most at city lights, the airframe's edges and cloud edges. 16 against 8: 55.3–59.2 dB.
- **Labels and routes beside the aircraft** at the airport close-up, 1 against 16 samples: the route line stops at the fuselage in the same place, and nothing shows around the airframe's softened edges.
- **Export times, projections and GPU time:** [budgets.md](budgets.md#export-duration).
- **`?measure`:** shows the GPU string, the half-float check, the tier and why, and the export's probe timing, samples, projection and actual time. With 4 cores faked it chose phone ("4 cores"), the low textures, and one sample: the export took 4.7 s, 6.0 s with check and probe, as before.

**Not covered here:** the iPhone and Safari. On the iPhone, `?measure` should show `tier: phone`, the low textures, one export sample and a 20 s 9:16 export in about 10.3 s, as in [the phone record](#representative-phone-real-device). In desktop Safari, laptop, and an export that chooses its samples.

## Optional hardening beyond PLAN.md

- **Cloudflare dashboard usage notifications.** The plan asks for usage visibility, which `npm run usage` and Cloudflare analytics provide. Push alerts need dashboard access, because the wrangler token gets "Authentication error" from the alerting API.
- **ChatGPT desktop WebMCP.** The plan asks for one WebMCP walkthrough with a compatible agent; it passed in Chrome's native WebMCP. Supporting ChatGPT's built-in browser would need its own run in that client.
- **Firefox.** Not named in the plan. Its automation did not start in this environment, and Firefox was later no longer installed on this Mac. Open `/w/<id>?measure` in Firefox elsewhere to record it; Remotion lists Firefox 130+ as supported.

## Renderer 2.8.0 visual checks

The local production build passed `npm run build` and all 495 tests. A local copy of `scripts/browser/tier-compare.mjs` used shorter seek waits and saved the MP4s for review. Desktop Chrome ran both quality tiers. Physical phones remain untested.

For each journey, eight frames at seconds 2 through 9 passed the existing thresholds. The table gives the lowest PSNR across those frames. The phone comparison averages 8×8 blocks. The decoded export comparison uses the full laptop preview resolution. Mean luminance stayed within 0.61% across tiers.

| Journey | Phone vs laptop | H.264 vs preview | Download |
| --- | ---: | ---: | ---: |
| JFK to BOS at night | 30.3 dB | 41.8 dB | 18.3 MiB |
| LHR to FRA at low sun | 39.1 dB | 43.4 dB | 20.4 MiB |
| LHR to JNB with globe view | 39.1 dB | 43.1 dB | 20.2 MiB |

Each clip contains 309 frames at 1280×720 and 30 fps. The encoder targets 16.6 Mbps at this size and caps the requested bitrate at 24 Mbps for larger frames. Actual output varies by encoder and scene.

Matched views covered ocean glint, Himalayan relief, the Bahamas shelf and northeastern US city lights. A separate portrait check exercised the direct-to-canvas fallback and multisample rendering.

### Adaptive satellite imagery

The production build and 498 tests passed with all twelve monthly tile sets. Matched close views over the Alps, Himalayas, Nile delta and California showed more detail. The distant view at two Earth radii was pixel-identical with the layer on and off.

Chrome loaded 19 cells (1,159 KiB) on the laptop tier and 8 (501 KiB) on the phone tier for London to Amsterdam. Singapore to Hong Kong loaded 20 (628 KiB) and 8 (270 KiB) respectively. These are sums of the selected WebP files before HTTP caching. Minimum export PSNR across the eight sampled frames was 44.9 dB and 46.2 dB respectively. Forcing a 404 for November cell 485 in preview and capture left that cell on the global map and the London export still passed at 44.9 dB. These runs used desktop Chrome with tier overrides.

### Fine satellite layer

The build and all 499 tests passed. In desktop Chrome, Cairo to Luxor used 1,133 KiB of fine tiles at standard quality and 282 KiB on the phone tier. London to Amsterdam used 1,533 and 607 KiB respectively. These figures exclude monthly imagery. Both tier comparisons passed. Across eight decoded frames per 720p export, minimum PSNR against laptop playback was 46.4 dB for Cairo and 44.8 dB for London.

Controlled 3840×2160 renders with identical light and camera showed additional detail in the Alps, Himalayas, Nile delta and California. The distant globe at two Earth radii was pixel-identical with the fine layer enabled and disabled. The 4K check used still renders, and phone quality was tested via a tier override.

### Fine night lights

The production build and 501 tests passed. Matched 4K close views covered New York, Tokyo, Cairo and London. The distant New York globe remained pixel-identical when toggling fine lights. The New York to Boston flight selected 16 additional light tiles (1,744 KiB) at standard quality and five (822 KiB) at low quality. Across eight frames per 720p export, minimum PSNR was 43.5 dB for New York to Boston and 44.1 dB for London to Frankfurt at low sun. Phone and laptop preview tiers passed the comparison in desktop Chrome. Physical mobile hardware remains untested.

### Urban light contrast

All 502 tests and the production build passed. A pixel-by-pixel comparison of all 1,620 processed tiles against the preceding grayscale tiles found no changes in which pixels were lit. In a 90 × 80 texel sample around 40.73°N, 74°W, 81.2% of the source values were at 255. After processing, 3.0% were at 255. The added variation is inferred from settlement and daytime data.

Matched 4K stills covered New York, Tokyo, Cairo and London. The distant globe was unchanged. Minimum preview-to-export PSNR was 43.2 dB for New York to Boston and 43.6 dB for London to Frankfurt across eight frames each. The same New York flight selected 2,020 KiB of fine light tiles on standard and 977 KiB on low. Both quality tiers ran in desktop Chrome.

### Clear nights

The production build and 503 tests passed. Night frames over New York, London and Tokyo matched cloud-free controls pixel for pixel with wind retained. Daylight changed by at most one level per 8-bit channel. Twilight frames showed the gradual fade.

Across eight frames per 720p export, minimum preview-to-video PSNR was 41.6 dB for New York to Boston and 42.4 dB for London to Frankfurt. The initial phone tier exceeded the 3% brightness tolerance on one night frame. After reallocating unused daytime slots, the night rerun passed with a maximum 0.52% brightness difference and a minimum 43 dB PSNR at one-eighth scale. All eight laptop frames were byte-identical to the export run's previews. Fine light downloads on the phone tier grew from 977 to 1,996 KiB for this route. Both tiers ran in desktop Chrome.

### Ocean colour and coastal bathymetry

The production build and 504 tests passed. Matched frames covered the Bahamas, Mediterranean, North Sea, South China Sea, North Atlantic, Great Lakes, a night view and a distant globe. In desktop Chrome, laptop and simulated phone tiers passed the cross-tier checks. Across eight frames per 720p export, minimum preview-to-video PSNR was 48.9 dB on Miami–Nassau with clouds, 48.4 dB on the same route with weather omitted and 44.8 dB on London–Amsterdam with clouds.

### Seasonal water and shallow banks

All 505 tests and the production build passed. Both coastal textures preserved every input terrain code above sea level. Matched frames covered 13 views including the Bahamas, North Sea, Red Sea, Great Barrier Reef, Yangtze plume and Great Lakes. Across eight frames per 720p export, minimum preview-to-video PSNR was 46.2 dB on clear Miami–Nassau and 44.2 dB on cloudy London–Amsterdam. Both passed cross-tier checks in desktop Chrome with phone and laptop quality settings.

### Wind-driven ocean reflections

All 505 tests and the production build passed. On a clear equatorial Pacific frame, switching a uniform 18 m/s test wind from east to north rotated the reflected highlight. Returning to east reproduced the first PNG byte for byte. The renderer uses GFS wind aloft as a proxy when available and an isotropic reflection without weather. The sparkle pattern is tied to the globe and fades with pixel footprint.

Both desktop Chrome quality settings passed the cross-tier checks. Minimum preview-to-export PSNR over eight 720p frames was 46.3 dB on clear Miami–Nassau and 45.4 dB on cloudy Singapore–Hong Kong. Between seconds 2 and 9 on Miami–Nassau, the 99.9th percentile of grayscale values in a 480 × 320 reflection crop reduced to 120 × 80 rose from 165 to 200. The largest frame-to-frame change in that crop's mean rose from 0.19 to 0.21 on a 0–255 scale.

### Moving sun glitter and reflected clouds

The build and 505 tests passed. The equatorial Pacific wind rotation check reproduced the starting frame byte for byte after the wind returned east. The clear Miami–Nassau and cloudy Singapore–Hong Kong 720p exports passed the preview checks at 47.7 and 45.4 dB minimum respectively. Desktop Chrome simulated both quality tiers. The Miami–Nassau reflection measurement above rose from 200 to 216 at the 99.9th percentile. The largest change between consecutive crop means was 0.22 grayscale levels, up from 0.21. This measures broad brightness changes and does not rule out local shimmer.

### Adaptive elevation and ridge shadows

The build, type checks and 510 tests passed. The eight-pixel overlaps matched on all 751 neighbouring pairs among 454 elevation tiles. Forced elevation 404s left the global terrain visible on Zurich–Milan. London–Johannesburg covered the full pullback.

Desktop Chrome ran phone and laptop quality settings on clear Zurich–Milan and Kathmandu–Delhi journeys. Both passed the cross-tier checks. Across eight 720p frames per flight, minimum preview-to-export PSNR was 45.0 and 41.1 dB respectively. The previous Kathmandu export reached 39.3 dB. Higher bitrate and filtering subpixel terrain detail raised the minimum, with the two files growing from about 20 and 21 MiB to 27 and 29 MiB.

### Finer mountain elevation and valley shading

The build and 515 tests passed. All 37 neighbouring pairs in the 45-tile ridge layer had byte-identical overlaps. Forcing ridge requests to return 404 preserved the regular elevation layer. At standard quality the additional downloads were approximately 564 KiB on Zurich–Milan and 2.05 MiB on Kathmandu–Delhi.

Both routes passed the phone and laptop quality checks in desktop Chrome. Minimum preview-to-export PSNR across eight 720p frames per route was 45.1 dB on Zurich–Milan and 41.4 dB on Kathmandu–Delhi. These checks measure export fidelity, not physical phone performance.

### Elevation-aware atmosphere and valley haze

Compare matched centre crops at 4K with the same camera, exposure and weather. Look for clearer high ground on the Tibetan Plateau and a slight lift in sheltered Alpine valleys. Check the night side separately. Clear views centred at 46.2° N 8.9° E (23:00 UTC) and 28.3° N 85.2° E (14:00 UTC) on 2 October 2026 matched the previous shader pixel for pixel.

The build and 515 tests passed. Zurich–Milan and Kathmandu–Delhi passed both desktop Chrome quality settings. Minimum preview-to-export PSNR across eight 720p frames per flight was 45.1 and 41.3 dB respectively. The laptop setting measured 15.1 and 14.7 ms/frame in these exports, up from 13.6 and 13.9 in the previous run. These single runs include machine load and do not establish a device performance budget.

### Streamed atmospheric elevation and sunlit valley mist

Compare the same views with the regular elevation and ridge tiles enabled. At 06:48 UTC over the Alps, check for light in the valleys below lit summits and cool shade behind taller ridges. At 10:06 UTC over the Himalayas, check that the plateau retains surface texture. Disabling elevation coverage in the tile index left the global terrain visible. Both night crops above remained pixel-identical. The mist is inferred from surrounding terrain and light, independent of measured fog.

The build and 515 tests passed. Zurich–Milan and Kathmandu–Delhi passed the desktop Chrome phone and laptop settings, with minimum preview-to-export PSNR of 44.9 and 41.2 dB across eight 720p frames per route. Laptop exports measured 14.2 and 14.0 ms/frame respectively.

### Adaptive 60 FPS browser playback

Local production build on Apple M1 Max, headless Chrome with ANGLE Metal. Use a watch page with `?measure`, a 1280 × 720 viewport, and device scale factor 1 or 2. Each value is one six-second playback sample after loading, on the automatic laptop tier. The earlier counter tracked scene updates. The new counter tracks unique journey frames in the Three.js render loop. An independent check counted animation intervals containing WebGL draws to a connected canvas (358 intervals across each new 720p run). Neither measurement verifies physical display presentation.

| Route | Previous 720p FPS | New 720p FPS | New 1440p FPS |
| --- | ---: | ---: | ---: |
| Zurich–Milan | 29.8 | 59.6 | 59.6 |
| Kathmandu–Delhi | 29.8 | 59.7 | 59.7 |
| London–Johannesburg | 30.0 | 59.5 | — |
| New York–Boston | 29.8 | 59.7 | — |
| Singapore–Hong Kong with GFS clouds | — | 59.7 | 59.7 |

Only Singapore–Hong Kong used clouds. Playback speed ranged from 0.99× to 1.00×. Forcing the phone tier on this Mac gave 29.8 FPS. Limiting animation callbacks to alternate refreshes for the first 3.6 seconds on Zurich–Milan triggered a sustained 30 FPS target at laptop quality with 1.00× playback. The 60 FPS trial ends below 52 distinct frames/s over three uninterrupted seconds. A further window below 20 FPS can still lower automatic quality. Pauses, seeks and tab visibility changes reset the measurement. Debug and sample overrides stay on the authored clock.

Both mountain exports retained 309 frames at 30 FPS over 10.3 s. All 16 matched debug preview samples were pixel-identical to the preceding build. Ten decoded MP4 samples matched exactly and six differed by at most 0.65 mean absolute RGB levels out of 255 per sample. Minimum preview-to-export PSNR remained 44.9 and 41.2 dB.

### 60 fps video export

The export uses its own composition clock. The scene timeline, exposure profile, and tile plans retain their authored sampling rate. The actual output frame count drives sample selection. The 60 fps bitrate target is 1.5 times the previous target, capped at 36 Mbps. A failed 15-frame test encode or metadata check triggers a 30 fps probe at the original bitrate. Cancellation skips the retry.

Local Chrome on Apple M1 Max, 1280 × 720 landscape, one sample per frame, eight matched preview checks per route. Both 10.3 s MP4s had 618 frames at 60 fps. Zurich–Milan took 9.5 s and 42.8 MB with minimum PSNR 44.7 dB. Kathmandu–Delhi took 9.4 s and 45.9 MB with minimum PSNR 41.0 dB. Those times include the probe. File sizes grew by 51% and 48% respectively. Blocking the 60 fps encoder configuration on Zurich–Milan produced a 309-frame 30 fps MP4 of the same duration.

To check motion, track features in successive groups of three frames from 3–7 s. For features moving over one pixel between the outer frames, project the middle displacement onto the full displacement. Median progress at the middle frame was 50.2% in the Alps and 50.0% in the Himalayas.

### Filmic tone mapping and surface-aware exposure

The build and 525 tests passed. Eight matched 720p frames per route passed phone versus laptop checks in desktop Chrome. Minimum preview-to-export PSNR was 42.1 dB for Kathmandu–Delhi, 43.4 dB for London–Frankfurt, 44.7 dB for London–Johannesburg and 41.0 dB for New York–Boston. The night route sits at the threshold. Each single-sample MP4 contained 618 frames over 10.3 s at 60 fps. A six-second Kathmandu–Delhi playback check at 2560 × 1440 on the M1 Max recorded 59.5 fps in Chrome with the automatic laptop tier.

### Highlight roll-off and cloud-aware exposure

The production build and 528 tests passed. Five 720p routes passed the phone and laptop comparison in Chrome, with eight preview-to-export samples per route. Minimum PSNR was 41.3 dB on New York–Boston, 41.4 on Kathmandu–Delhi, 44.5 on London–Johannesburg, 42.8 on London–Frankfurt and 46.2 on Singapore–Hong Kong with GFS clouds. Each single-sample MP4 decoded as 618 frames at 60 fps over 10.3 seconds.

At 2560 × 1440, the final six-second laptop-tier Chrome runs on M1 Max measured 59.6 fps on Kathmandu–Delhi and 58.0 fps on Singapore–Hong Kong. Both retained the 60 fps target and real-time playback. The cloud run overlapped local comparison processing. These runs do not measure physical phone performance.
