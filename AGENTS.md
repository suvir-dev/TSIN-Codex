# Chirp project instructions

## Goal

Build a small, browser-based application that sends short messages between nearby devices using sound, and use it to make informal loans between people clear and tamper-proof: the lender's phone chirps the loan terms, both phones sign, and each keeps a record anyone can check. Keep it easy to run and test.

## Product expectations

- Provide clear send and receive flows, with message status and useful error messages.
- Make acoustic transmission an explicit user action. Explain when microphone access is needed and handle denied permissions or unsupported audio hardware gracefully.
- Include a deterministic simulated audio/channel path so encoding and decoding can be exercised without microphones, speakers, or a second device.
- Document a real-device test using two browser sessions or devices. Browser and speaker frequency response varies, so don't assume every device can transmit or receive the same frequencies.
- Product scope:
  - short text messages, and the loan agreement flow: terms, a match code, two Ed25519 signatures, and a signed record that can be exported and checked (see `docs/agreement.md`)
  - one server endpoint, `POST /api/extract-terms`, which uses OpenAI's API to fill in the terms form from the lender's typed or spoken description
- The AI only fills in the form. The lender checks and confirms before anything is sent, and the form must always work by hand without the AI.
- The OpenAI API key stays on the server (`.env.local` or the host's environment variables). Never send it to the browser, log it, or commit it.
- Agreeing must work without a network connection. Don't add accounts, cloud relays, or unrelated features unless requested.

## Engineering guidance

- Prefer a small, maintainable web stack and keep the signal/protocol logic separate from the UI and browser audio I/O.
- Define framing, message length limits, error detection, and decode failure behavior. Keep protocol choices documented so another implementation can interoperate.
- Add automated checks for protocol encoding/decoding, including corrupted, incomplete, and boundary-size messages. The simulator must use the same protocol path as real audio.
- Make setup, run, simulator, and two-device test instructions available in `README.md` as implementation lands.
- Do not claim reliable transmission on a device until it has been manually checked there. Report limitations plainly.

## Collaboration through GitHub

- Before implementation starts, agree on the design in a GitHub issue. Do not begin code until both developers explicitly agree on the protocol, simulator, and acceptance criteria.
- Work on a focused branch and use a pull request for review; avoid committing directly to the shared default branch.
- Use GitHub issues for design discussion and PR comments for code review and implementation coordination. Keep branches for code changes rather than message-only updates.
- If there is no GitHub remote or PR available, record that blocker and continue with local, reviewable work rather than inventing a remote or claiming a PR exists.
