# Chirp

Chirp is a browser app for sending short text messages between nearby devices using high-frequency sound.

## Status

Messages are turned into sound and back by [ggwave](https://github.com/ggerganov/ggwave) (npm `ggwave`, MIT). The top bar says **Decoder: ggwave**. Chirp sends the UTF-8 text plus a CRC-16 as the ggwave payload, using ggwave's audible normal protocol (about 1.9–6.2 kHz). The receiver decodes while it listens and shows a message only when its checksum passes. See [the protocol](docs/protocol.md).

While listening, the receiver shows when it's picking up sound in the band, how strong it is, and whether it sounds like Chirp. If a sound ends without a message, it says why, with measurements and a specific fix: too faint, a missed start or end, not Chirp at all, damaged, or strong but undecoded.

A **Frequency band** control moves the tones anywhere from 1.9 kHz up to 21.8 kHz, with **Audible** and **Ultrasound** (15–19.3 kHz) presets. Step two laptops up together to find where they stop hearing each other.

On MacBook Air speaker-to-microphone recordings:
- **Clean conditions:** ggwave decoded every message, sending 71 bytes in about 7 s.
- **Stress tests:** strong added noise, echo, and clipping cause some messages to fail; see [the measurements](docs/protocol.md#measurements).

Chirp isn't claimed to work between two particular laptops until that pair has been tested.

## Run locally

Requirements: Node.js 22.12 or newer and npm.

```sh
npm install
npm run dev
```

Open the local URL printed by Vite. The audio receive flow requests microphone access only when started. Browser microphone access requires a secure context; `localhost` is suitable for local development. For a second device, use an HTTPS test host rather than opening the dev server over plain HTTP by LAN address.

## Check the app

```sh
npm test
npm run build
```

Use the simulator to exercise the message path without speakers or a microphone. Then follow [the testing guide](docs/TESTING.md) for the two-laptop test. If a message fails, the guide shows how to save the receiver's recording (`?save-captures`) and analyze it. Development scripts are in `scripts/`; a speaker-to-microphone loopback page is at `/loopback.html` on the dev server. The simulator can validate framing and decoding, but it doesn't prove that a particular speaker and microphone pair works.

See [AGENTS.md](AGENTS.md) for project and collaboration guidance.
