# Chirp

Chirp is a mobile website that makes informal loans between people clear and tamper-proof. The lender's phone sends the loan terms to the borrower's phone **by sound**. Both people check a matching 6-digit code, both phones sign, and each keeps a signed record that anyone can check. Underneath, Chirp is a browser app for sending short messages between nearby devices with sound, and that part is still available as the **Sound test**.

## Loan agreements

The app opens in **Thai or English**. Each phone chooses once, and every screen then shows that language only; the ไทย / English switch on the home screen changes it. The two phones can use different languages: the signed agreement is the same either way.

1. **Lend money.** The lender types or says the deal in Thai or English, and the AI fills in the terms form: the amount, an interest rate (per month or per year), how long and how often to repay. The form works out the payments and shows the interest in baht and the real yearly cost. Only the resulting amounts are sent and signed, never the rate. The lender checks and edits every field. Red flags appear for unfair terms, such as interest above Thailand's 15% legal cap for loans between individuals. The lender holds **Send to borrower** for 1.5 s.
2. **Receive an agreement.** The borrower's phone listens, then shows the agreement in Thai and English, can read it aloud, and shows the match code. Both people check that their codes match.
3. **Sign.** The borrower holds **Sign** for 1.5 s. The lender's phone checks the signature, signs automatically, and sends its signature back.
4. **Agreed.** A phone shows Agreed only when it holds the terms and both valid signatures, with a chime and a full-screen green panel. Either phone can export the signed record as a QR code or a file, and **Check a record** verifies any record.

Two more tools:
- **Simulate agreement on this phone** runs the whole exchange through a simulated room, with noise and echo, without the speaker or microphone.
- **My agreements** keeps this phone's signed records.

The byte layout, signing rules, handshake, and what has been tested are in [docs/agreement.md](docs/agreement.md). Keys are kept in the browser's local storage, which is demo-grade: fine for showing the idea, not for real money.

**Privacy:** agreeing needs no network. The optional AI step sends **the lender's recording or typed description of the deal to OpenAI's API** to fill in the form. Nothing else leaves the phone, and nothing is chirped until the lender has checked the form and confirmed.

## Sound messaging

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

Open the local URL printed by Vite. The audio receive flow requests microphone access only when started. Browser microphone access requires a secure context; `localhost` is suitable for local development.

### On phones

Phones need HTTPS for the microphone. You have two options:
- **The deployed site.** The Vercel project for this repo serves `main` at https://tsin-codex.vercel.app.
- **Your own laptop.** Put the phones on the same Wi-Fi as the laptop, then:

  ```sh
  npm run dev:https
  ```

  Open the `Network:` address it prints (for example `https://192.168.1.20:5173/`) on both phones. The certificate is self-signed, so accept the browser's warning once on each phone.

Turn the volume up, and hold the phones about 30–50 cm apart.

### The AI step

The AI fills the form only when the server has an OpenAI API key:
- **Locally:** copy `.env.example` to `.env.local` and set `OPENAI_API_KEY`. `.env.local` is ignored by git. Never commit a key.
- **Model overrides (optional):** `OPENAI_TRANSCRIBE_MODEL` and `OPENAI_EXTRACT_MODEL`.

Without a key, the endpoint says so and the lender fills in the form by hand.

### Deploy to Vercel

The repo is Vercel-ready: Vite builds the site, and `api/extract-terms.ts` is the AI function (`vercel.json` gives it 60 s). Deploying with your own account takes four steps:
1. In Vercel, choose **Add New → Project** and import this GitHub repository. Vercel detects Vite: the build command is `npm run build`, and the output is `dist`.
2. In **Settings → Environment Variables**, add `OPENAI_API_KEY` for Production (and Preview if you want the AI on preview deployments).
3. Deploy, or redeploy after adding the key, since environment variables apply to new deployments.
4. Open the deployment's `https://…vercel.app` URL on both phones.

## Check the app

```sh
npm test
npm run build
```

Use the simulator to exercise the message path without speakers or a microphone. Then follow [the testing guide](docs/TESTING.md) for the two-phone agreement test and the two-laptop test. If a message fails, the guide shows how to save the receiver's recording (`?save-captures`) and analyze it. Development scripts are in `scripts/`; a speaker-to-microphone loopback page is at `/loopback.html` on the dev server. The simulator can validate framing and decoding, but it doesn't prove that a particular speaker and microphone pair works.

See [AGENTS.md](AGENTS.md) for project and collaboration guidance.
