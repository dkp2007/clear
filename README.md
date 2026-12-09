# Clear

Clear is a Gemini-powered societal-benefit app that turns messy human input into clear, structured next steps.

## Chosen vertical

**Societal benefit: a universal bridge between human intent and complex systems.**

Clear’s product focus is personal and family information triage: helping people make sense of fragmented messages, notes, emails, and photos when details, urgency, and responsibilities are unclear.

The repository does not define a more specific official challenge vertical, so this framing is a product interpretation of the hackathon brief rather than an invented official label.

## The problem

Real-world information is often scattered across chat messages, forwarded emails, handwritten notes, and photos. Important facts can be mixed with assumptions, conflicting accounts, missing details, and urgent concerns.

Clear helps a user understand:

- What the source material directly says
- What is unknown, ambiguous, or contradictory
- What may require attention soon
- Which follow-up steps are worth considering

## Approach and logic

Clear accepts unstructured text, voice dictation, and file attachments, then sends the relevant content to Gemini with grounding, evidence, and safety instructions.

Gemini is asked to return:

- A concise summary
- Extracted facts with supporting source quotes
- Inferences and suggestions separate from facts
- Unknowns, ambiguities, and contradictions
- Inferred urgency with a rationale
- A prioritized checklist of suggested actions
- Medical, legal, or emergency safety guidance when relevant

The server parses and validates the Gemini response against shared Zod schemas before returning it. The client validates the response again before displaying it. Malformed, incomplete, ungrounded, or unsafe responses are rejected.

## How the solution works

1. The user pastes messy notes, messages, or emails, or attaches a file.
2. The user can dictate into the composer when the browser supports speech recognition and microphone permission is granted.
3. If the input includes `From <origin> to <destination>` or `near/in/at <place>`, Clear looks up bounded live context from free public services before calling Gemini.
4. Gemini structures the material into a clarity brief.
5. Clear checks required fields, evidence boundaries, safety constraints, invented emergency numbers, and the live-source boundary.
6. The interface presents the summary, urgency, facts, unknowns, suggestions, prioritized actions, and any live-source checks.
7. The user can review supporting evidence, mark suggested actions complete, continue the conversation, or copy the brief.

## Bounded live verification

Clear detects locations only from explicit phrases in the input:

- `From Maple Street to Central Station` checks an origin/destination pair.
- `Near Riverside Park` or `In New Delhi` checks one place.

The live context uses:

- [Open-Meteo](https://open-meteo.com/) for geocoding and current weather.
- [OpenStreetMap Overpass](https://overpass-api.de/) for mapped road restrictions/construction and mapped public-transport stops.
- [OSRM](https://project-osrm.org/) for a mapped driving route when both origin and destination resolve.

The result displays each source, observation time, and status. A mapped road restriction is not proof of a current closure; mapped transit stops are not live arrivals or disruption status; OSRM does not provide traffic or safety assessment. Route safety is therefore explicitly shown as **not verified**. Failed or missing sources are shown as unavailable rather than guessed.

In this project, “verification” has two layers: strict model-output validation before display, and source-labelled live lookups for the location phrases above. It is not a guarantee of real-world safety or current conditions.

## Safety boundaries

Clear does not diagnose, prescribe, provide definitive legal advice, invent emergency contacts, contact people, or act on the user’s behalf. Actions are suggestions for the user to review, not autonomous actions.

## Screenshots

### Home

![Clear home screen](docs/home.png)

### Workspace and chat history

![Clear workspace with chat history](docs/workspace.png)

### Settings and accessibility controls

![Clear settings](docs/settings.png)

### Structured result

![Clear structured result](docs/result.png)

## Assumptions and limitations

- The hackathon brief establishes a societal-benefit theme, but the repository does not document a narrower official vertical.
- The target user is assumed to be an individual or family member handling fragmented, potentially urgent information.
- Clear depends on Gemini to interpret submitted material; its suggestions are not authoritative.
- Live lookups are best-effort, rate-limited public services and may be stale, incomplete, unavailable, or geographically uneven.
- Road, transit, and route results are evidence only; they must not replace official emergency, transport, or weather advisories.
- Non-image files are represented through metadata and available text previews rather than a full local document parser.
- Browser chat history is optional and stored locally when enabled.
- Safety checks reduce risk but do not replace qualified professional advice or local emergency services.

